'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, createPublicKey, verify } = require('node:crypto');

const APPLICATION = 'ai-collaboration-gpt';
const MANIFEST_ASSET = 'ai-bridge-update-manifest.json';
const BUNDLE_ASSET = 'ai-bridge-update-bundle.json';
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const MAX_NOTES_LENGTH = 2400;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const LEGACY_REPOSITORY = 'ghost89999-ui/sparrow';
const CURRENT_REPOSITORY = 'ghost89999-ui/AI-Collaboration';
const MIGRATION_KEY_SHA256 = 'd459993122847c42cf7776390db6a58cc438f4b00a30f3d57739d2a542011c06';
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const MESSAGES = {
  config: '업데이트 배포처 또는 공개 서명 키 설정을 확인해 주세요.',
  missing: '배포 파일을 찾을 수 없습니다. GitHub 공개 Releases의 최신 배포를 확인해 주세요.',
  network: 'GitHub 업데이트 서버에 연결하지 못했습니다. 잠시 후 다시 확인해 주세요.',
  redirect: '허용되지 않는 업데이트 파일 주소입니다.',
  manifest: '업데이트 안내 파일의 형식이 올바르지 않습니다.',
  signature: '업데이트 서명을 확인하지 못했습니다.',
  bundle: '업데이트 파일이 손상되었거나 배포 내용과 일치하지 않습니다.'
};

class UpdateFeedError extends Error {
  constructor(code) {
    super(MESSAGES[code]);
    this.name = 'UpdateFeedError';
    this.code = code;
  }
}

function validateVersion(value) {
  return typeof value === 'string' && /^[1-9]\d{3}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d{0,5})$/.test(value);
}

function compareVersions(a, b) {
  if (!validateVersion(a) || !validateVersion(b)) throw new UpdateFeedError('manifest');
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  }
  return 0;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(bytes, errorCode) {
  try {
    return JSON.parse(UTF8.decode(bytes));
  } catch {
    throw new UpdateFeedError(errorCode);
  }
}

function decodeBase64(value, errorCode) {
  if (typeof value !== 'string' || value.length === 0) throw new UpdateFeedError(errorCode);
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new UpdateFeedError(errorCode);
  return bytes;
}

function isRepository(value) {
  return typeof value === 'string' && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/[a-z\d_.-]{1,100}$/i.test(value)
    && !['.', '..'].includes(value.split('/')[1]);
}

function signingKey(publicKey) {
  if (typeof publicKey !== 'string' || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\s*$/.test(publicKey)) {
    throw new UpdateFeedError('config');
  }
  try {
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error();
    return key;
  } catch {
    throw new UpdateFeedError('config');
  }
}

async function readUpdateConfig(root) {
  let bytes;
  try {
    bytes = await fs.readFile(path.join(root, 'update-config.json'));
  } catch (error) {
    if (error.code === 'ENOENT') return { configured: false, repository: '', publicKey: '' };
    throw new UpdateFeedError('config');
  }
  if (bytes.length > MAX_MANIFEST_BYTES) throw new UpdateFeedError('config');
  const config = parseJson(bytes, 'config');
  if (!isRecord(config) || typeof config.repository !== 'string' || typeof config.publicKey !== 'string') {
    throw new UpdateFeedError('config');
  }
  const repository = config.repository.trim();
  const publicKey = config.publicKey.trim();
  if (!repository && !publicKey) return { configured: false, repository, publicKey };
  if (!isRepository(repository)) throw new UpdateFeedError('config');
  const key = signingKey(publicKey);
  // Only this known installation channel moves; the stored trust configuration stays intact.
  const fingerprint = createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
  const resolvedRepository = repository.toLowerCase() === LEGACY_REPOSITORY && fingerprint === MIGRATION_KEY_SHA256
    ? CURRENT_REPOSITORY : repository;
  return { configured: true, repository: resolvedRepository, publicKey };
}

function checkedAssetUrl(value, baseUrl, repository, asset) {
  let url;
  try {
    url = new URL(value, baseUrl);
  } catch {
    throw new UpdateFeedError('redirect');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    throw new UpdateFeedError('redirect');
  }
  if (ASSET_HOSTS.has(url.hostname)) return url;
  if (url.hostname === 'github.com') {
    const parts = url.pathname.split('/');
    const addressedRepository = parts.slice(1, 3).join('/').toLowerCase();
    const releasePath = parts.slice(3, 6);
    const expectedRoute = releasePath[0] === 'releases' && (
      (releasePath[1] === 'latest' && releasePath[2] === 'download') ||
      (releasePath[1] === 'download' && /^v/.test(releasePath[2]) && validateVersion(releasePath[2].slice(1)))
    );
    if (addressedRepository === repository.toLowerCase() && expectedRoute && parts.length === 7 && parts[6] === asset) {
      return url;
    }
  }
  throw new UpdateFeedError('redirect');
}

async function fetchAsset({ repository, asset, route, fetchImpl, maxBytes, timeoutMs, invalidCode }) {
  if (!isRepository(repository)) throw new UpdateFeedError('config');
  const initialUrl = `https://github.com/${repository}/releases/${route}/${asset}`;
  const signal = AbortSignal.timeout(timeoutMs);
  let url = checkedAssetUrl(initialUrl, undefined, repository, asset);
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await fetchImpl(url, {
        signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Accept: 'application/octet-stream' }
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location || redirects === 5) throw new UpdateFeedError('redirect');
        url = checkedAssetUrl(location, url, repository, asset);
        continue;
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new UpdateFeedError(response.status === 404 ? 'missing' : 'network');
      }
      if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel().catch(() => {});
        throw new UpdateFeedError(invalidCode);
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) throw new UpdateFeedError(invalidCode);
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, bytes);
    }
  } catch (error) {
    if (error instanceof UpdateFeedError) throw error;
    throw new UpdateFeedError('network');
  }
  throw new UpdateFeedError('redirect');
}

function validReleaseBytes(value) {
  return isRecord(value) && validateVersion(value.version)
    && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.sha256)
    && Number.isSafeInteger(value.size) && value.size > 0 && value.size <= MAX_BUNDLE_BYTES;
}

async function checkRelease(config, installedVersion, { fetchImpl = fetch } = {}) {
  if (!config?.configured) return null;
  if (!validateVersion(installedVersion)) throw new UpdateFeedError('config');
  const key = signingKey(config.publicKey);
  const bytes = await fetchAsset({
    repository: config.repository, asset: MANIFEST_ASSET, route: 'latest/download',
    fetchImpl, maxBytes: MAX_MANIFEST_BYTES, timeoutMs: 12000, invalidCode: 'manifest'
  });
  const envelope = parseJson(bytes, 'manifest');
  if (!isRecord(envelope)) throw new UpdateFeedError('manifest');
  const payloadBytes = decodeBase64(envelope.payload, 'manifest');
  const signature = decodeBase64(envelope.signature, 'signature');
  if (signature.length !== 64 || !verify(null, payloadBytes, key, signature)) {
    throw new UpdateFeedError('signature');
  }
  const release = parseJson(payloadBytes, 'manifest');
  if (!validReleaseBytes(release) || release.application !== APPLICATION
      || typeof release.notes !== 'string' || release.notes.length > MAX_NOTES_LENGTH) {
    throw new UpdateFeedError('manifest');
  }
  if (compareVersions(release.version, installedVersion) <= 0) return null;
  return {
    version: release.version,
    notes: release.notes.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '').trim(),
    sha256: release.sha256,
    size: release.size
  };
}

async function downloadRelease(config, release, { fetchImpl = fetch } = {}) {
  if (!config?.configured) throw new UpdateFeedError('config');
  if (!validReleaseBytes(release)) throw new UpdateFeedError('manifest');
  const bytes = await fetchAsset({
    repository: config.repository, asset: BUNDLE_ASSET, route: `download/v${release.version}`,
    fetchImpl, maxBytes: release.size, timeoutMs: 30000, invalidCode: 'bundle'
  });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== release.size || sha256 !== release.sha256) throw new UpdateFeedError('bundle');
  const bundle = parseJson(bytes, 'bundle');
  if (!isRecord(bundle) || bundle.application !== APPLICATION || bundle.version !== release.version
      || !isRecord(bundle.files) || Object.keys(bundle.files).length === 0
      || Object.values(bundle.files).some(value => typeof value !== 'string')) {
    throw new UpdateFeedError('bundle');
  }
  return { application: bundle.application, version: bundle.version, files: bundle.files };
}

module.exports = {
  APPLICATION, MANIFEST_ASSET, BUNDLE_ASSET, MAX_MANIFEST_BYTES, MAX_BUNDLE_BYTES, MAX_NOTES_LENGTH,
  UpdateFeedError, readUpdateConfig, isRepository, validateVersion, compareVersions, checkRelease, downloadRelease
};

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SKIP_DIRS = new Set(['.git', 'node_modules', '.runtime', '.cache', '__pycache__', '.venv', 'venv', '.next', '.turbo']);
const OFFICE_LOCK = /^~\$.*\.(?:xlsx?|xlsm|xlsb|xltx|xltm|docx?|docm|dotx|dotm|pptx?|pptm|potx|potm|ppsx|ppsm)$/i;
const METADATA_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);
const CHUNK_BYTES = 1024 * 1024;

function ignoredFile(name) {
  return OFFICE_LOCK.test(name) || METADATA_FILES.has(name.toLowerCase());
}

function normalizedPath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameStat(a, b) {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev;
}

// Hash every byte, including large Office files. Timestamp-only caches cannot
// distinguish a same-size edit followed by restoring the original timestamp.
function hashFile(file, expected, buffer) {
  const handle = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(handle);
    if (!opened.isFile() || !sameStat(expected, opened)) throw new Error('지문 확인 중 파일이 바뀌었습니다: ' + file);
    const hash = crypto.createHash('sha256');
    let size = 0, read;
    while ((read = fs.readSync(handle, buffer, 0, buffer.length, null)) > 0) {
      size += read;
      if (size > expected.size) throw new Error('지문 확인 중 파일이 바뀌었습니다: ' + file);
      hash.update(buffer.subarray(0, read));
    }
    const after = fs.fstatSync(handle), current = fs.lstatSync(file);
    if (size !== expected.size || !sameStat(opened, after) || !sameStat(after, current) || current.isSymbolicLink()) {
      throw new Error('지문 확인 중 파일이 바뀌었습니다: ' + file);
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(handle);
  }
}

function trackedSnapshot(dir, options = {}) {
  const root = path.resolve(dir);
  const excludes = new Set((options.excludePaths || []).map(normalizedPath));
  const skipped = options.skipDirs || DEFAULT_SKIP_DIRS;
  const maxFiles = options.maxFiles ?? 100000;
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024 * 1024;
  const maxDepth = options.maxDepth ?? 128;
  const result = Object.create(null), buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  let count = 0, totalBytes = 0;

  function walk(current, depth) {
    if (depth > maxDepth) throw new Error('작업 폴더의 하위 폴더가 너무 깊습니다. 필요한 작업 폴더를 선택해 주세요.');
    for (const item of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(current, item.name);
      if (excludes.has(normalizedPath(file))) continue;
      const stat = fs.lstatSync(file);
      // Record links as links and never follow a link out of the selected root.
      if (stat.isSymbolicLink()) {
        if (++count > maxFiles) throw new Error('작업 폴더의 파일이 ' + maxFiles.toLocaleString('en-US') + '개를 넘습니다. 실제 소스 폴더를 선택해 주세요.');
        result[path.relative(root, file)] = { link: fs.readlinkSync(file) };
      } else if (stat.isDirectory()) {
        if (!skipped.has(item.name)) walk(file, depth + 1);
      } else if (!ignoredFile(item.name)) {
        if (++count > maxFiles) throw new Error('작업 폴더의 파일이 ' + maxFiles.toLocaleString('en-US') + '개를 넘습니다. 실제 소스 폴더를 선택해 주세요.');
        if (!stat.isFile()) throw new Error('일반 파일이 아니어서 변경 여부를 확인할 수 없습니다: ' + file);
        totalBytes += stat.size;
        if (totalBytes > maxBytes) throw new Error('작업 폴더의 파일 용량이 지문 확인 한도를 넘습니다. 필요한 소스와 자료만 있는 폴더를 선택해 주세요.');
        result[path.relative(root, file)] = { size: stat.size, sha256: hashFile(file, stat, buffer) };
      }
    }
  }

  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('실제 작업 폴더 경로가 필요합니다: ' + root);
  walk(root, 0);
  return result;
}

function contentEqual(a, b) {
  if (!a || !b) return a === b;
  if (Object.hasOwn(a, 'link') || Object.hasOwn(b, 'link')) return a.link === b.link;
  if (typeof a.sha256 === 'string' && typeof b.sha256 === 'string') return a.size === b.size && a.sha256 === b.sha256;
  // Legacy metadata-only records cannot establish unchanged file contents.
  return false;
}

function changedFiles(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(file => !contentEqual(before[file], after[file]));
}

module.exports = { trackedSnapshot, changedFiles, contentEqual, ignoredFile };

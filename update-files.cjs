'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const UPDATE_FILES = Object.freeze([
  'server.cjs', 'model-settings.cjs', 'claude-model-catalog.cjs', 'run-results.cjs',
  'content-snapshot.cjs', 'browse-paths.cjs', 'project-store.cjs',
  'credential-metadata.cjs', 'cli-discovery.cjs', 'check-environment.cjs',
  'public/index.html', 'public/app.js', 'public/styles.css', 'setup-gpt.ps1',
  '협업툴-시작-gpt.cmd', '협업툴-종료-gpt.cmd', '환경확인-gpt.cmd', '도구로그인-gpt.cmd',
  '처음시작하기-gpt.txt', '사용방법-gpt.txt', 'AGENTS.md', '.gitignore',
  'app-version.json', 'update-feed.cjs',
]);

// Keep the launch and recovery code available during an interrupted update.
const INSTALL_ONLY_FILES = Object.freeze([
  'start-gpt.ps1', 'stop-gpt.ps1', 'update-files.cjs', 'update-worker.cjs', 'update-config.json',
  '조박사-시작.cmd', '조박사-종료.cmd',
]);

function updatePaths(root, runtime) {
  const directory = path.join(runtime, 'app-update');
  return {root, runtime, directory, transaction: path.join(directory, 'transaction.json'),
    result: path.join(directory, 'result.json')};
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function regularDirectory(directory) {
  const item = fs.lstatSync(directory);
  if (!item.isDirectory() || item.isSymbolicLink()) throw new Error('업데이트 폴더를 확인할 수 없습니다.');
}

function regularFile(file) {
  const item = fs.lstatSync(file);
  if (!item.isFile() || item.isSymbolicLink()) throw new Error('업데이트 파일을 확인할 수 없습니다.');
}

function atomicWrite(file, bytes, {exclusive = false} = {}) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, bytes, {flag:'wx', flush:true});
    if (exclusive) fs.linkSync(temporary, file);
    else fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function readTransaction(paths) {
  if (!fs.existsSync(paths.transaction)) return null;
  regularDirectory(paths.runtime);
  regularDirectory(paths.directory);
  regularFile(paths.transaction);
  const transaction = readJson(paths.transaction);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(transaction.id)) {
    throw new Error('업데이트 복구 정보를 읽을 수 없습니다.');
  }
  return transaction;
}

function stagePath(paths, transaction) {
  return path.join(paths.directory, transaction.id);
}

function removeStage(paths, transaction) {
  const directory = stagePath(paths, transaction);
  if (path.dirname(directory) !== paths.directory || !fs.existsSync(directory)) return;
  regularDirectory(paths.directory);
  regularDirectory(directory);
  fs.rmSync(directory, {recursive:true});
}

function decodeFiles(bundle, version) {
  const {files} = bundle;
  if (!files || typeof files !== 'object' || Array.isArray(files) ||
      Object.keys(files).length !== UPDATE_FILES.length) {
    throw new Error('이 앱에 맞는 업데이트 파일 목록이 아닙니다.');
  }
  const decoded = new Map();
  for (const name of UPDATE_FILES) {
    if (!Object.hasOwn(files, name) || typeof files[name] !== 'string') {
      throw new Error('업데이트에 필요한 프로그램 파일이 없습니다.');
    }
    const bytes = Buffer.from(files[name], 'base64');
    if (bytes.toString('base64') !== files[name]) throw new Error('업데이트 파일 형식이 올바르지 않습니다.');
    decoded.set(name, bytes);
  }
  if (JSON.parse(decoded.get('app-version.json').toString('utf8')).version !== version) {
    throw new Error('업데이트 버전 정보가 일치하지 않습니다.');
  }
  return decoded;
}

function prepareUpdate(paths, bundle, version, port) {
  const decoded = decodeFiles(bundle, bundle.version);
  regularDirectory(paths.root);
  regularDirectory(path.join(paths.root, 'public'));
  regularDirectory(paths.runtime);
  fs.mkdirSync(paths.directory, {recursive:true});
  regularDirectory(paths.directory);
  const transaction = {id:randomUUID(), phase:'prepared', parentPid:process.pid,
    workerPid:null, childPid:null, port, version, targetVersion:bundle.version};
  const directory = stagePath(paths, transaction);
  fs.mkdirSync(directory);
  try {
    for (const side of ['previous', 'next']) fs.mkdirSync(path.join(directory, side, 'public'), {recursive:true});
    for (const [name, bytes] of decoded) {
      const source = path.join(paths.root, name);
      regularFile(source);
      fs.writeFileSync(path.join(directory, 'previous', name), fs.readFileSync(source), {flag:'wx', flush:true});
      fs.writeFileSync(path.join(directory, 'next', name), bytes, {flag:'wx', flush:true});
    }
    atomicWrite(paths.transaction, JSON.stringify(transaction), {exclusive:true});
    return transaction;
  } catch (error) {
    try { removeStage(paths, transaction); } catch {}
    throw error;
  }
}

function saveTransaction(paths, transaction) {
  atomicWrite(paths.transaction, JSON.stringify(transaction));
}

function replaceProgram(paths, transaction, side) {
  regularDirectory(paths.root);
  regularDirectory(path.join(paths.root, 'public'));
  const directory = stagePath(paths, transaction);
  regularDirectory(directory);
  const source = path.join(directory, side);
  regularDirectory(source);
  regularDirectory(path.join(source, 'public'));
  const files = UPDATE_FILES.map(name => {
    const staged = path.join(source, name);
    regularFile(staged);
    const target = path.join(paths.root, name);
    regularFile(target);
    return [target, fs.readFileSync(staged)];
  });
  for (const [target, bytes] of files) {
    if (!fs.readFileSync(target).equals(bytes)) atomicWrite(target, bytes);
  }
}

function finishUpdate(paths, transaction, result) {
  atomicWrite(paths.result, JSON.stringify(result));
  fs.unlinkSync(paths.transaction);
  try { removeStage(paths, transaction); } catch {}
}

module.exports = {UPDATE_FILES, INSTALL_ONLY_FILES, updatePaths, readJson, readTransaction,
  prepareUpdate, saveTransaction, replaceProgram, finishUpdate};

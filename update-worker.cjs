'use strict';

const {spawn} = require('node:child_process');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {updatePaths, readJson, readTransaction, saveTransaction,
  replaceProgram, finishUpdate} = require('./update-files.cjs');

const root = __dirname;
const testRuntime = process.env.AI_BRIDGE_TEST_CLI_CONFIG && process.env.AI_BRIDGE_TEST_RUNTIME_DIR;
const paths = updatePaths(root, path.join(testRuntime ? path.resolve(testRuntime) : root, '.runtime'));

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

function validateTransaction(transaction) {
  if (!Number.isInteger(transaction.port) || transaction.port < 1 || transaction.port > 65535 ||
      !['prepared','switching','restoring'].includes(transaction.phase) ||
      !Number.isSafeInteger(transaction.parentPid) || transaction.parentPid < 1 ||
      ![transaction.version, transaction.targetVersion].every(value => /^\d{4}\.\d{1,2}\.\d{1,6}$/.test(value))) {
    throw new Error('업데이트 복구 정보를 확인할 수 없습니다.');
  }
}

async function appReady(transaction, version, pid) {
  try {
    const info = readJson(path.join(paths.runtime, 'server.json'));
    const url = 'http://127.0.0.1:' + transaction.port;
    if (info.bridgeRoot !== root || info.url !== url || (pid && info.pid !== pid) || !alive(info.pid)) return false;
    const response = await fetch(url + '/api/status', {signal:AbortSignal.timeout(1000)});
    if (!response.ok) return false;
    const status = await response.json();
    return status.application === 'ai-collaboration-gpt' && status.bridgeRoot === root &&
      status.appVersion === version && status.updating === true;
  } catch {
    return false;
  }
}

async function waitUntil(check, milliseconds) {
  const deadline = Date.now() + milliseconds;
  do {
    if (await check()) return true;
    await delay(175);
  } while (Date.now() < deadline);
  return false;
}

function startApp(transaction) {
  const child = spawn(process.execPath, [path.join(root, 'server.cjs')], {
    cwd:root, windowsHide:true, detached:true, stdio:'ignore',
    env:{...process.env, AI_BRIDGE_PORT:String(transaction.port), AI_BRIDGE_UPDATE_BOOT_ID:transaction.id},
  });
  child.on('error', () => {});
  child.unref();
  return child;
}

async function startAndVerify(transaction, version) {
  const child = startApp(transaction);
  try {
    if (!child.pid) throw new Error('조박사를 다시 시작할 수 없습니다.');
    transaction.childPid = child.pid;
    saveTransaction(paths, transaction);
    const ready = await waitUntil(async () => {
      if (!alive(child.pid)) throw new Error('조박사가 시작되지 않았습니다.');
      return appReady(transaction, version, child.pid);
    }, 12000);
    if (!ready) throw new Error('새 버전이 정상적으로 시작되지 않았습니다.');
  } catch (error) {
    if (alive(child.pid)) {
      child.kill();
      if (!await waitUntil(() => !alive(child.pid), 5000)) throw new Error('프로그램이 종료된 뒤 다시 시작해 주세요.');
    }
    throw error;
  }
}

function recordResult(transaction, status, version) {
  const message = status === 'failed' ? '업데이트에 실패해 이전 버전을 복구했습니다.' : '';
  finishUpdate(paths, transaction, {status, version, message});
}

async function apply(id) {
  let transaction = readTransaction(paths);
  if (!transaction || transaction.id !== id) throw new Error('시작할 업데이트가 없습니다.');
  validateTransaction(transaction);
  if (!await waitUntil(() => !alive(transaction.parentPid), 12000)) {
    throw new Error('조박사가 아직 종료 중입니다.');
  }
  transaction = readTransaction(paths);
  if (!transaction || transaction.id !== id || transaction.workerPid !== process.pid ||
      transaction.phase !== 'prepared') throw new Error('업데이트 실행 정보를 확인할 수 없습니다.');
  transaction.phase = 'switching';
  saveTransaction(paths, transaction);
  try {
    replaceProgram(paths, transaction, 'next');
    await startAndVerify(transaction, transaction.targetVersion);
    recordResult(transaction, 'current', transaction.targetVersion);
  } catch (error) {
    if (alive(transaction.childPid)) throw error;
    transaction.phase = 'restoring';
    transaction.childPid = null;
    saveTransaction(paths, transaction);
    replaceProgram(paths, transaction, 'previous');
    await startAndVerify(transaction, transaction.version);
    recordResult(transaction, 'failed', transaction.version);
  }
}

async function recover() {
  const transaction = readTransaction(paths);
  if (!transaction) return;
  validateTransaction(transaction);
  if (alive(transaction.workerPid) || alive(transaction.parentPid)) {
    throw new Error('업데이트가 진행 중입니다. 완료되면 다시 열어 주세요.');
  }
  if (transaction.phase !== 'prepared') {
    const expected = transaction.phase === 'switching' ? transaction.targetVersion : transaction.version;
    if (await appReady(transaction, expected, transaction.childPid)) {
      recordResult(transaction, transaction.phase === 'switching' ? 'current' : 'failed', expected);
      return;
    }
    if (alive(transaction.childPid)) throw new Error('조박사가 시작 중입니다. 잠시 뒤 다시 열어 주세요.');
    replaceProgram(paths, transaction, 'previous');
  }
  recordResult(transaction, 'failed', transaction.version);
}

const [command, id] = process.argv.slice(2);
const job = command === '--apply' ? apply(id) : command === '--recover' ? recover() :
  Promise.reject(new Error('업데이트 실행 방식을 확인할 수 없습니다.'));
job.catch(() => {
  console.error('업데이트를 완료하지 못했습니다. 잠시 뒤 조박사 시작 파일을 다시 실행해 주세요.');
  process.exitCode = 1;
});

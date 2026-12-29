'use strict';
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {StringDecoder} = require('node:string_decoder');

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,199}$/;
const EFFORTS = new Set(['low','medium','high','xhigh','max']);
const SCRATCH_PREFIX = 'ai-bridge-claude-models-';
const GENERATION_EVENTS = new Set(['assistant','result','stream_event','usage']);
const METADATA_ARGS = ['-p','--input-format','stream-json','--output-format','stream-json','--verbose',
  '--restricted','--strict-mcp-config','--tools','', '--disable-slash-commands',
  '--no-session-persistence','--permission-mode','dontAsk','--permission-prompts','none','--no-chrome'];

function safeText(value, maxLength) {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
  return text ? text.slice(0,maxLength) : undefined;
}
function modelInfo(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      typeof raw.value !== 'string' || !MODEL_ID.test(raw.value)) return null;
  if (raw.resolvedModel !== undefined &&
      (typeof raw.resolvedModel !== 'string' || !MODEL_ID.test(raw.resolvedModel))) return null;
  const displayName = safeText(raw.displayName,160);
  if (!displayName) return null;
  const model = {value:raw.value,displayName};
  if (typeof raw.resolvedModel === 'string' && MODEL_ID.test(raw.resolvedModel)) model.resolvedModel = raw.resolvedModel;
  const description = safeText(raw.description,400);
  if (description) model.description = description;
  for (const key of ['supportsEffort','supportsAdaptiveThinking']) {
    if (typeof raw[key] === 'boolean') model[key] = raw[key];
  }
  if (Array.isArray(raw.supportedEffortLevels)) {
    model.supportedEffortLevels = [...new Set(raw.supportedEffortLevels.filter(effort => EFFORTS.has(effort)))];
  }
  return model;
}
function bounded(value, fallback, maximum) {
  return Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value),maximum) : fallback;
}

// This is a protocol initialization, never a model request: no user turn is sent.
// Only the allowlisted ModelInfo fields survive; account/init payloads stay private.
async function readClaudeModelCatalog(entry,{timeoutMs=10000,maxBytes=2*1024*1024,spawnProcess=spawn}={}) {
  const failure = reason => ({models:[],code:-1,reason});
  if (!entry || typeof entry.command !== 'string' || !entry.command ||
      (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some(arg => typeof arg !== 'string')))) {
    return failure('invalid_entry');
  }
  const limitMs = bounded(timeoutMs,10000,60000);
  const limitBytes = bounded(maxBytes,2*1024*1024,16*1024*1024);
  const temporaryRoot = path.resolve(os.tmpdir());
  let scratch;
  try {scratch = await fs.mkdtemp(path.join(temporaryRoot,SCRATCH_PREFIX));}
  catch {return failure('scratch_unavailable');}
  async function cleanup() {
    // Delete only the unique directory created above, after its child has closed.
    if (path.dirname(scratch) === temporaryRoot && path.basename(scratch).startsWith(SCRATCH_PREFIX)) {
      try {await fs.rm(scratch,{recursive:true,force:true});} catch { /* Metadata remains usable if cleanup is delayed by Windows. */ }
    }
  }
  let child;
  try {
    child = spawnProcess(entry.command,[...(entry.args || []),...METADATA_ARGS],
      {cwd:scratch,windowsHide:true,stdio:['pipe','pipe','pipe']});
  } catch {await cleanup();return failure('spawn_failed');}

  return new Promise(resolve => {
    const requestId = 'model-catalog-'+randomUUID();
    const decoder = new StringDecoder('utf8');
    let buffer = '', bytes = 0, models = null, fault = null, closed = false;
    let stopping = false, settled = false, timer, hardKillTimer, closeTimer;
    const settle = result => {if (!settled) {settled = true;resolve(result);}};
    const clearTimers = () => {clearTimeout(timer);clearTimeout(hardKillTimer);clearTimeout(closeTimer);};
    function stop(reason) {
      if (reason !== 'ok' && !fault) fault = reason;
      if (closed || stopping) return;
      stopping = true;
      clearTimeout(timer);
      // Kill only this child. No shell, taskkill, or external PID is involved.
      hardKillTimer = setTimeout(() => {if (!closed) {try {child.kill('SIGKILL');} catch {}}},300);
      closeTimer = setTimeout(() => {
        // Never remove a working directory while a child may still be using it.
        // A later close event still performs cleanup, even after this bounded return.
        settle(failure('close_timeout'));
      },1500);
      try {child.stdin.end();} catch {}
      try {child.kill();} catch {}
    }
    function acceptLine(line) {
      let message;
      try {message = JSON.parse(line);} catch {return;}
      if (!message || typeof message !== 'object' || Array.isArray(message)) return;
      if (GENERATION_EVENTS.has(message.type)) return stop('generation_event');
      if (message.type === 'control_request') return stop('unexpected_control_request');
      if (message.type !== 'control_response' || message.response?.request_id !== requestId) return;
      if (message.response.subtype !== 'success') return stop('initialize_failed');
      const rawModels = message.response.response?.models;
      if (!Array.isArray(rawModels)) return stop('invalid_models');
      const found = new Map();
      for (const raw of rawModels.slice(0,200)) {
        const model = modelInfo(raw);
        if (model && !found.has(model.value)) found.set(model.value,model);
        if (found.size >= 100) break;
      }
      if (!found.size) return stop('invalid_models');
      models = [...found.values()];
      stop('ok');
    }
    function count(chunk) {
      bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
      if (bytes > limitBytes) {stop('output_limit');return false;}
      return true;
    }
    if (!child || typeof child.on !== 'function' || !child.stdout || !child.stderr || !child.stdin) {
      // A normal spawn always supplies these pipes. Treat malformed injected spawns as failed.
      try {child?.kill();} catch {}
      // No process lifecycle can be observed, so leave cleanup to the OS temporary-directory policy.
      return settle(failure('spawn_failed'));
    }
    child.stdout.on('data',chunk => {
      if (closed || !count(chunk)) return;
      buffer += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      let index;
      while ((index=buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0,index);buffer=buffer.slice(index+1);
        if (line.trim()) acceptLine(line);
      }
    });
    child.stderr.on('data',chunk => {if (!closed) count(chunk);});
    child.stdin.on('error',() => {if (!stopping) stop('input_closed');});
    child.on('error',() => stop('spawn_failed'));
    child.on('close',() => {
      closed = true;
      clearTimers();
      buffer += decoder.end();
      if (buffer.trim()) acceptLine(buffer);
      void cleanup().then(() => settle(!fault && models ? {models,code:0,reason:'ok'} : failure(fault || 'no_metadata')));
    });
    timer = setTimeout(() => stop('timeout'),limitMs);
    try {
      child.stdin.write(JSON.stringify({type:'control_request',request_id:requestId,
        request:{subtype:'initialize',hooks:{},sdkMcpServers:[]}})+'\n');
    } catch {stop('input_closed');}
  });
}

module.exports = {readClaudeModelCatalog};

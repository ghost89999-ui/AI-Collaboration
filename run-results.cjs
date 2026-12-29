'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TERMINAL = new Set(['completed', 'needs_review', 'needs_changes', 'failed', 'stopped', 'interrupted', 'blocked']);
const ARTIFACT_EXTENSIONS = new Set(['.html','.htm','.txt','.md','.pdf','.docx','.xlsx','.pptx','.csv','.tsv','.json','.png','.jpg','.jpeg','.gif','.webp','.svg','.zip']);

function count(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null; }
function sumKnown(values) { const known = values.filter(value => value !== null); return known.length ? known.reduce((a,b) => a+b,0) : null; }

function normalizeUsage(provider, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const input = count(raw.input_tokens), output = count(raw.output_tokens);
  if (input === null && output === null) return null;
  const cached = count(provider === 'codex' ? raw.cached_input_tokens : raw.cache_read_input_tokens);
  const created = provider === 'claude' ? count(raw.cache_creation_input_tokens) : null;
  // Claude reports cache reads/writes separately from input_tokens. Codex's cached count is a subset.
  const totalInput = provider === 'claude' && input !== null ? input + (cached || 0) + (created || 0) : input;
  return {
    inputTokens: totalInput,
    outputTokens: output,
    cachedInputTokens: cached,
    cacheCreationInputTokens: created,
    totalTokens: totalInput !== null && output !== null ? totalInput + output : null,
    source: 'cli_reported',
  };
}

function aggregateCalls(calls) {
  const reported = calls.filter(call => call.usage);
  const fields = ['inputTokens','outputTokens','cachedInputTokens','cacheCreationInputTokens','totalTokens'];
  return {
    availability: reported.length === 0 ? 'unavailable' : reported.length === calls.length ? 'reported' : 'partial',
    callCount: calls.length,
    reportedCallCount: reported.length,
    ...Object.fromEntries(fields.map(field => [field,sumKnown(reported.map(call => count(call.usage[field])))])),
  };
}

function summarizeUsage(calls = []) {
  return {
    ...aggregateCalls(calls),
    byProvider: Object.fromEntries(['codex','claude'].map(provider => [provider,aggregateCalls(calls.filter(call => call.provider === provider))])),
    source: 'cli_reported',
    note: 'CLI가 반환한 처리 토큰입니다. 캐시 입력을 포함하며 구독 잔여 한도나 실제 청구액을 뜻하지 않습니다. 미보고 호출은 합계에서 제외됩니다.',
  };
}

function consumeText(state, provider, obj) {
  if (provider === 'codex') {
    if (obj.type === 'turn.completed') state.usage = normalizeUsage(provider,obj.usage);
    if (obj.type !== 'item.completed' || obj.item?.type !== 'agent_message' || typeof obj.item.text !== 'string') return null;
    const item = obj.item, text = item.text;
    const channel = String(item.phase || item.channel || obj.phase || obj.channel || '').toLowerCase();
    if (channel === 'commentary') return {text,commentary:true};
    if (channel === 'final' || channel === 'final_answer') {
      state.finalMessages ||= [];
      state.finalMessages.push(text);
    } else state.lastMessage = text;
    state.text = state.finalMessages?.length ? state.finalMessages.join('\n\n') : state.lastMessage || '';
    return {text,commentary:false};
  }
  if (obj.type === 'assistant') {
    const text = (obj.message?.content || []).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
    if (text) {
      state.assistantMessages ||= [];
      state.assistantMessages.push(text);
      if (!state.resultText) state.text = state.assistantMessages.join('\n\n');
    }
    return text ? {text,commentary:false} : null;
  }
  if (obj.type === 'result') {
    state.result = obj;
    state.usage = normalizeUsage(provider,obj.usage);
    if (typeof obj.result === 'string' && obj.result.trim()) {
      state.resultText = obj.result;
      state.text = obj.result;
      // Do not duplicate text already emitted by an assistant message.
      return (state.assistantMessages || []).join('\n\n').includes(obj.result) ? null : {text:obj.result,commentary:false};
    }
  }
  return null;
}

function relativeWithin(base,file) {
  const relative = path.relative(base,file);
  return relative && relative !== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}

function isPrivateArtifact(relative) {
  const name=path.basename(relative);
  return name.startsWith('~$') || relative.split(path.sep).some(part => part.startsWith('.') || /^(?:node_modules|runs|projects|_archive)$/i.test(part)) || /^(?:credentials?|auth|secrets?)(?:[._-]|$)/i.test(name);
}

function referencedArtifacts(run, writerText) {
  const p=run.projectSnapshot;
  if(!p?.workDir||!fs.existsSync(p.workDir))return [];
  let root;try{if(fs.lstatSync(p.workDir).isSymbolicLink())return [];root=fs.realpathSync.native(p.workDir);}catch{return [];}
  const found=new Map();
  const links=/\[[^\]\r\n]+\]\((?:<([^>\r\n]+)>|([^\)\r\n]+))\)/g;
  for(const match of String(writerText||'').matchAll(links)){
    try{
    let file=String(match[1]||match[2]).trim();
    if(process.platform==='win32')file=file.replace(/^\/([A-Za-z]:[\\/])/,'$1');
    if(!path.isAbsolute(file)||file.includes('\0'))continue;
    if(!fs.existsSync(file)&&/\.[a-z0-9]+:\d+$/i.test(file))file=file.replace(/:\d+$/,'');
    if(!fs.existsSync(file))continue;
    const lst=fs.lstatSync(file);if(!lst.isFile()||lst.isSymbolicLink())continue;
    const resolved=fs.realpathSync.native(file),relative=path.relative(root,resolved);
    if(!relativeWithin(root,resolved)||!ARTIFACT_EXTENSIONS.has(path.extname(resolved).toLowerCase())||isPrivateArtifact(relative))continue;
    found.set(resolved,{name:path.basename(resolved),path:resolved,size:lst.size,kind:'referenced_existing'});
    if(found.size>=50)break;
    }catch{ /* A moved, locked, or removed reference must not break the saved result. */ }
  }
  return [...found.values()].map(item=>{
    const identity=process.platform==='win32'?item.path.toLowerCase():item.path;
    const referenceId=crypto.createHash('sha256').update(identity).digest('hex');
    return {...item,referenceId,url:'/api/runs/'+run.id+'/references/'+referenceId};
  });
}

function collectArtifacts(run, publishFile) {
  const project = run.projectSnapshot;
  if (!project) return [];
  const root = fs.realpathSync.native(project.workDir), found = new Map();
  function add(file, kind, explicit = false) {
    if (!fs.existsSync(file)) return;
    const lst = fs.lstatSync(file);
    if (!lst.isFile() || lst.isSymbolicLink()) return;
    const resolved = fs.realpathSync.native(file);
    if (!relativeWithin(root,resolved)) return;
    const extension = path.extname(resolved).toLowerCase();
    if (!explicit && !ARTIFACT_EXTENSIONS.has(extension)) return;
    // Private configuration and credential files are never inferred to be deliverables.
    const relative = path.relative(root,resolved);
    if (isPrivateArtifact(relative)) return;
    const destination = path.join('artifacts',relative);
    const url = publishFile(run,resolved,destination);
    found.set(resolved,{name:path.basename(resolved),path:resolved,url,size:lst.size,kind});
  }
  if (project.outputPath) add(project.outputPath,'configured_output',true);
  for (const relative of run.changedFiles || []) {
    if (typeof relative !== 'string' || path.isAbsolute(relative)) continue;
    const file = path.resolve(root,relative);
    if (relativeWithin(root,file)) add(file,'changed_file');
  }
  return [...found.values()];
}

function projectAnswer(run, writerText) {
  const result = run.result || {}, p = run.projectSnapshot || {};
  const titles = {
    completed: '작업을 마쳤습니다. 설정한 검증과 AI 검토를 통과했습니다.',
    needs_review: '작업과 AI 검토가 끝났습니다. 실행 검증은 설정되지 않았습니다.',
    needs_changes: '이번 작업은 종료됐으며 수정하거나 확인할 사항이 남았습니다.',
    failed: '오류로 작업이 종료됐습니다. 완료된 결과로 취급하지 마세요.',
    stopped: '요청에 따라 작업을 중단했습니다.',
    interrupted: '중계 프로그램 종료로 작업이 중단됐습니다.',
  };
  const lines = [titles[run.status] || '작업 결과를 확인해 주세요.'];
  if (writerText?.trim()) lines.push('\n## 작업 내용\n'+writerText.trim());
  lines.push('\n## 결과 위치', '- 작업 폴더: `'+p.workDir+'`');
  if (result.artifacts?.length) {
    for (const artifact of result.artifacts) lines.push('- '+(artifact.kind==='referenced_existing'?'참고 파일':'결과 파일')+': `'+artifact.path+'`');
  } else if(p.outputPath&&result.outputUrl)lines.push('- 설정한 결과 파일: `'+p.outputPath+'`');
  else lines.push(run.readOnly && run.status==='needs_review' && !run.changedFiles?.length ? '- 읽기 전용 점검으로 결과 파일을 만들거나 변경하지 않았습니다.' : '- 별도 결과 파일이 등록되지 않았습니다. 작업 폴더와 변경 파일을 확인해 주세요.');
  const displayedChanges=(run.changedFiles||[]).filter(file=>!/^~\$.*\.(?:xlsx?|xlsm|docx?|pptx?)$/i.test(path.basename(file))&&!/^(?:desktop\.ini|thumbs\.db)$/i.test(path.basename(file)));
  if (displayedChanges.length) lines.push('- 변경 파일: '+displayedChanges.slice(0,40).map(file=>'`'+file+'`').join(', ')+(displayedChanges.length>40?' 외 '+(displayedChanges.length-40)+'개':''));
  if (result.message) lines.push('\n## 검토 및 검증\n'+result.message);
  if (result.review?.issues?.length) lines.push(...result.review.issues.map(issue=>'- ['+issue.severity+'] '+issue.file+': '+issue.description));
  return lines.join('\n');
}

module.exports = {TERMINAL,normalizeUsage,summarizeUsage,consumeText,collectArtifacts,projectAnswer,referencedArtifacts};

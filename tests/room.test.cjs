'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const root = path.join(__dirname,'..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'ai-room-'));
const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(),'ai-room-projects-'));
const log = path.join(temp,'calls.jsonl');
const config = path.join(temp,'cli.json');
const mock = path.join(__dirname,'mock-cli.cjs');
let server, base;

async function start() {
  server = spawn(process.execPath,[path.join(root,'server.cjs')],{stdio:['ignore','pipe','inherit'],env:{...process.env,
    AI_BRIDGE_TEST_CLI_CONFIG:config,AI_BRIDGE_TEST_RUNTIME_DIR:temp,AI_BRIDGE_PORT:'0',MOCK_LOG:log}});
  base = await new Promise((resolve,reject)=>{
    server.stdout.on('data',data=>{ const match = String(data).match(/AI_BRIDGE_URL=(\S+)/); if (match) resolve(match[1]); });
    server.once('exit',code=>reject(new Error('server exited '+code)));
  });
}
async function stop(signal = 'SIGTERM') { const closed = new Promise(resolve=>server.once('exit',resolve)); server.kill(signal); await closed; }
async function call(route, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(base+route,{method,...(body ? {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
  return {status:response.status,data:await response.json()};
}
async function until(id, check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const {data} = await call('/api/rooms/'+id);
    if (check(data)) return data;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('timed out: '+JSON.stringify((await call('/api/rooms/'+id)).data));
}
const idle = room => room.status === 'idle';
const speakers = room => room.messages.map(message=>message.from);
const calls = () => fs.readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
async function create(text, extra = {}) {
  const {status,data} = await call('/api/rooms',{text,...extra});
  assert.equal(status,202,JSON.stringify(data));
  return data.roomId;
}

before(async()=>{
  fs.writeFileSync(config,JSON.stringify({codex:{command:process.execPath,args:[mock,'codex']},claude:{command:process.execPath,args:[mock,'claude']}}));
  await start();
});
after(async()=>{ await stop(); for (const dir of [temp,projectsDir]) fs.rmSync(dir,{recursive:true,force:true}); });

test('the AIs hand turns to each other up to the limit, then continue on request', async()=>{
  const id = await create('주제를 검토해줘',{maxTurns:3});
  let room = await until(id,idle);
  assert.deepEqual(speakers(room),['user','claude','codex','claude']);
  assert.equal(room.next,'codex');
  assert.equal(room.messages[1].note,'1번 내용을 검토해줘');
  assert.ok(!room.messages[1].text.includes('NEXT:'));
  assert.equal(room.usage.totalTokens,45);
  assert.equal((await call(`/api/rooms/${id}/continue`,{maxTurns:1})).status,202);
  room = await until(id,data=>idle(data) && data.messages.length === 5);
  assert.equal(speakers(room).at(-1),'codex');
});

test('later messages carry the earlier conversation', async()=>{
  const id = await create('첫 주제는 고래야 끝');
  await until(id,idle);
  await call(`/api/rooms/${id}/messages`,{text:'@GPT 이어서 끝'});
  const room = await until(id,data=>idle(data) && data.messages.length === 4);
  assert.deepEqual(speakers(room),['user','claude','user','codex']);
  assert.equal(room.next,null);
  const prompt = calls().at(-1).prompt;
  assert.match(prompt,/첫 주제는 고래야/);
  assert.match(prompt,/Claude\*\*의 1번째 의견/);
});

test('naming both AIs makes both answer even with a one-turn limit', async()=>{
  const id = await create('@GPT @Claude 각자 끝',{maxTurns:1});
  assert.deepEqual(speakers(await until(id,idle)),['user','codex','claude']);
});

test('the user can interject while an AI is answering', async()=>{
  const id = await create('느리게 답해줘');
  await until(id,data=>data.messages[1]?.status === 'running');
  assert.equal((await call('/api/rooms',{text:'다른 방'})).status,409);
  assert.equal((await call('/api/run',{mode:'question',task:'질문'})).status,409);
  assert.equal((await call(`/api/rooms/${id}/messages`,{text:'@Claude 파란색으로 끝'})).status,202);
  const room = await until(id,idle);
  assert.deepEqual(speakers(room),['user','claude','user','claude']);
  assert.match(room.messages[3].text,/파란색/);
});

test('stopping keeps the partial answer and the turn can be retried', async()=>{
  const id = await create('느리게 해줘 끝');
  await until(id,data=>data.messages[1]?.text);
  assert.equal((await call(`/api/rooms/${id}/stop`,{})).status,200);
  let room = await until(id,idle);
  assert.equal(room.messages[1].status,'stopped');
  assert.ok(room.messages[1].text);
  assert.equal(room.next,'claude');
  await call(`/api/rooms/${id}/continue`,{});
  room = await until(id,data=>idle(data) && data.messages.length === 3);
  assert.equal(room.messages[2].status,'completed');
});

test('a failed answer is reported and does not continue', async()=>{
  const room = await until(await create('실패해줘'),idle);
  assert.equal(room.messages.length,2);
  assert.equal(room.messages[1].status,'failed');
  assert.match(room.messages[1].error,/모의 오류/);
});

test('a linked project is read-only for both AIs', async()=>{
  const workDir = path.join(temp,'work');
  fs.mkdirSync(workDir);
  const {data} = await call('/api/projects',{workDir});
  await until(await create('@Claude @GPT 살펴봐 끝',{projectId:data.project.id}),idle);
  const [claude,codex] = calls().slice(-2);
  assert.equal(claude.args[claude.args.indexOf('--tools')+1],'Read,Glob,Grep');
  assert.ok(!claude.args.includes('--json-schema'));
  assert.equal(codex.args[codex.args.indexOf('--sandbox')+1],'read-only');
  for (const item of [claude,codex]) assert.equal(fs.realpathSync(item.cwd),fs.realpathSync(workDir));
});

let projectCount = 0;
async function createProject(files, extra = {}) {
  const workDir = path.join(projectsDir,'project-'+(++projectCount));
  fs.mkdirSync(workDir);
  for (const [name,text] of Object.entries(files)) fs.writeFileSync(path.join(workDir,name),text);
  const {status,data} = await call('/api/projects',{workDir,...extra});
  assert.equal(status < 300,true,JSON.stringify(data));
  return {workDir,read:name=>fs.readFileSync(path.join(workDir,name),'utf8'),exists:name=>fs.existsSync(path.join(workDir,name)),projectId:data.project.id};
}

test('both AIs edit files, and each step can be compared, undone and reapplied', async()=>{
  const project = await createProject({'app.txt':'one\n'});
  const id = await create('@Claude @GPT 수정 끝',{projectId:project.projectId,access:'write'});
  const room = await until(id,idle), [,claude,codex] = room.messages;
  assert.equal(room.canWrite,true);
  assert.deepEqual(claude.changes.map(change=>change.path),['Claude.txt','app.txt']);
  assert.equal(project.read('app.txt'),'one\nClaude\nGPT\n');
  const [claudeCall,codexCall] = calls().slice(-2);
  assert.equal(claudeCall.args[claudeCall.args.indexOf('--tools')+1],'Read,Glob,Grep,Edit,Write');
  assert.equal(codexCall.args[codexCall.args.indexOf('--sandbox')+1],'workspace-write');
  assert.ok(codexCall.args.includes('sandbox_workspace_write.network_access=false'));

  const {data:diff} = await call(`/api/rooms/${id}/diff?message=${codex.id}&index=1`);
  assert.deepEqual([diff.added,diff.removed],[1,0]);
  assert.ok(diff.rows.some(row=>row[0] === '+' && row[1] === 'GPT'));

  const undo = (message,undone) => call(`/api/rooms/${id}/undo`,{messageId:message.id,undone});
  assert.equal((await undo(claude,true)).status,409);
  assert.equal(project.read('app.txt'),'one\nClaude\nGPT\n');
  assert.ok(project.exists('Claude.txt'));
  assert.equal((await undo(codex,true)).status,200);
  assert.equal((await undo(claude,true)).status,200);
  assert.equal(project.read('app.txt'),'one\n');
  assert.ok(!project.exists('Claude.txt') && !project.exists('GPT.txt'));
  assert.equal((await undo(claude,false)).status,200);
  assert.equal(project.read('app.txt'),'one\nClaude\n');
  assert.match((await call('/api/rooms/'+id)).data.messages.at(-1).text,/다시 적용/);
});

test('a command runs only after approval and its result goes back to the AI', async()=>{
  const project = await createProject({});
  const id = await create('명령 끝',{projectId:project.projectId,access:'write'});
  let room = await until(id,idle);
  const command = room.messages.at(-1);
  assert.equal(command.status,'pending');
  assert.ok(!project.exists('made.txt'));
  assert.equal((await call(`/api/rooms/${id}/command`,{messageId:command.id,decision:'maybe'})).status,400);
  assert.equal((await call(`/api/rooms/${id}/command`,{messageId:command.id,decision:'allow'})).status,202);
  room = await until(id,data=>idle(data) && data.messages.length === 4);
  assert.equal(room.messages[2].exitCode,0);
  assert.match(room.messages[2].output,/mock-output/);
  assert.deepEqual(room.messages[2].changes.map(change=>change.path),['made.txt']);
  assert.match(calls().at(-1).prompt,/mock-output/);
  assert.equal((await call(`/api/rooms/${id}/command`,{messageId:command.id,decision:'allow'})).status,409);
});

test('a denied command never runs', async()=>{
  const project = await createProject({});
  const id = await create('명령 끝',{projectId:project.projectId,access:'write'});
  const command = (await until(id,idle)).messages.at(-1);
  await call(`/api/rooms/${id}/command`,{messageId:command.id,decision:'deny'});
  const room = (await call('/api/rooms/'+id)).data;
  assert.equal(room.messages.at(-1).status,'denied');
  assert.ok(!project.exists('made.txt'));
});

test('a command the user registered on the project runs without another approval', async()=>{
  const project = await createProject({},{verifyCommand:{command:'node',args:['-e','process.exit(3)']}});
  const room = await until(await create('검증 명령 끝',{projectId:project.projectId,access:'write'}),idle);
  assert.equal(room.messages[2].registered,'verify');
  assert.equal(room.messages[2].exitCode,3);
  assert.equal(room.messages.at(-1).from,'claude');
});

test('read-only rooms ignore command requests until the user allows changes', async()=>{
  const project = await createProject({});
  const id = await create('명령 끝',{projectId:project.projectId});
  assert.ok((await until(id,idle)).messages.every(message=>message.kind !== 'command'));
  assert.equal((await call(`/api/rooms/${id}/settings`,{access:'write'})).data.canWrite,true);
  const free = await create('끝');
  await until(free,idle);
  assert.equal((await call(`/api/rooms/${free}/settings`,{access:'write'})).status,400);
  assert.equal((await call(`/api/rooms/${free}/settings`,{access:'write',projectId:project.projectId})).status,200);
});

test('the app folder cannot be opened for changes', async()=>{
  const {data} = await call('/api/projects',{workDir:root});
  assert.equal((await call('/api/rooms',{text:'끝',projectId:data.project.id,access:'write'})).status,400);
});

test('AIs update the shared memo but never overwrite a newer user edit', async()=>{
  const id = await create('메모 끝');
  let room = await until(id,idle);
  assert.equal(room.memo.text,'## 결정\n- Claude가 정리');
  assert.ok(!room.messages[1].text.includes('memo'));
  await call(`/api/rooms/${id}/messages`,{text:'메모 느리게 끝'});
  await until(id,data=>data.status === 'running');
  await call(`/api/rooms/${id}/memo`,{text:'내가 고침'});
  room = await until(id,idle);
  assert.equal(room.memo.text,'내가 고침');
});

test('invalid requests are rejected and rooms can be deleted', async()=>{
  assert.equal((await call('/api/rooms',{text:' '})).status,400);
  assert.equal((await call('/api/rooms',{text:'a',maxTurns:99})).status,400);
  assert.equal((await call('/api/rooms/..%2f..')).status,404);
  const id = await create('삭제 끝');
  await until(id,idle);
  assert.equal((await call('/api/rooms/'+id,{},'DELETE')).status,200);
  assert.equal((await call('/api/rooms/'+id)).status,404);
  assert.ok(!fs.existsSync(path.join(temp,'rooms',id)));
});

test('room permissions are scoped to the selected project',async()=>{
  const {projectId} = await createProject({});
  assert.equal((await call('/api/rooms',{text:'끝',projectId,access:'write',writeProjectId:'other'})).status,400);
  const id = await create('끝');
  await until(id,idle);
  const link = await call('/api/rooms/'+id+'/settings',{projectId,access:'write'});
  assert.equal(link.data.canWrite,false);
});

test('rejects stale memo revisions and supports explicit conflict resolution',async()=>{
  const id = await create('메모 끝');
  const room = await until(id,idle), route = '/api/rooms/'+id+'/memo';
  const stale = await call(route,{base:null,text:'draft'});
  assert.equal(stale.status,409);
  assert.deepEqual(stale.data.memo,room.memo);
  const saved = await call(route,{base:room.memo.updatedAt,text:'chosen'});
  assert.equal(saved.data.memo.text,'chosen');
  assert.equal((await call(route,{base:room.memo.updatedAt,text:'late'})).status,409);
});

test('metadata, full-text search and compact status are separate from message pages',async()=>{
  const id = await create('find-body-123 끝');
  const room = await until(id,idle), route = '/api/rooms/'+id;
  assert.equal((await call(route+'/metadata',{title:'  '})).status,400);
  const result = await call(route+'/metadata',{title:'renamed',pinned:true,archived:true});
  assert.equal(result.data.title,'renamed');
  assert.ok(result.data.pinned && result.data.archived);
  assert.deepEqual((await call('/api/rooms/search?q=FIND-body-123')).data.ids,[id]);
  assert.equal((await call('/api/status?compact=1')).data.rooms,undefined);
  assert.equal((await call(route+'/messages?before=3')).status,400);
  assert.deepEqual((await call(route+'/messages?before=1')).data,{offset:0,messages:room.messages.slice(0,1)});
});

test('a running batch cannot be extended by interjections',async()=>{
  const id = await create('느리게',{maxTurns:1});
  await until(id,data=>data.messages[1]?.status === 'running');
  await call('/api/rooms/'+id+'/messages',{text:'@GPT 계속',maxTurns:20});
  const room = await until(id,idle);
  assert.equal(room.turns,1);
  assert.equal(room.next,'codex');
  assert.equal(room.maxTurns,1);
});

test('first speaker, provider caps and cumulative budgets apply before the next call',async()=>{
  for (const policy of [{codex:11},{tokens:-1},{first:'unknown'}]) {
    assert.equal((await call('/api/rooms',{text:'invalid',policy})).status,400);
  }
  const id = await create('검토',{maxTurns:20,policy:{first:'codex',codex:1}});
  const room = await until(id,idle);
  assert.deepEqual(speakers(room),['user','codex','claude']);
  assert.match(room.pausedReason,/GPT/);
  assert.equal(room.usage.byProvider.codex.totalTokens,15);
  assert.ok(Number.isFinite(room.usage.byProvider.claude.meanMs));
  for (const [policy,reason] of [[{calls:2},/호출/],[{tokens:30},/토큰/]]) {
    await call('/api/rooms/'+id+'/continue',{policy});
    const stopped = await until(id,idle);
    assert.match(stopped.pausedReason,reason);
    assert.equal(stopped.usage.callCount,2);
  }
});

test('explicit consensus, repeated replies and a counted final summary',async()=>{
  const agreed = await until(await create('합의테스트',{policy:{consensus:true}}),idle);
  assert.equal(agreed.turns,2);
  assert.equal(agreed.next,null);
  assert.ok(agreed.messages.slice(1).every(m=>m.agreed && !m.text.includes('AGREE:')));
  const repeated = await until(await create('반복테스트',{policy:{repetition:true}}),idle);
  assert.match(repeated.pausedReason,/반복/);
  assert.equal(repeated.turns,2);
  const summary = await until(await create('검토',{maxTurns:2,policy:{summary:'claude'}}),idle);
  assert.equal(summary.usage.callCount,2);
  assert.equal(summary.messages.at(-1).from,'claude');
  assert.equal(summary.messages.at(-1).summary,true);
  assert.equal(summary.next,null);
});

test('the existing question workflow still works', async()=>{
  const {status,data} = await call('/api/run',{mode:'question',task:'질문'});
  assert.equal(status,202);
  for (let attempt = 0; attempt < 100; attempt++) {
    const run = (await call('/api/runs/'+data.runId)).data;
    if (!['queued','running'].includes(run.status)) {
      // The mock does not return review JSON, so the run must stop at the Claude review, as before.
      assert.equal(run.modelCalls.length,2);
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('question run did not finish');
});

test('rooms survive a crash and an unfinished answer is marked stopped', async()=>{
  const id = await create('느리게 저장');
  await until(id,data=>data.messages[1]?.status === 'running');
  await stop('SIGKILL');
  await start();
  const {data} = await call('/api/rooms/'+id);
  assert.equal(data.status,'idle');
  assert.equal(data.messages[1].status,'stopped');
  assert.equal(data.next,'claude');
});

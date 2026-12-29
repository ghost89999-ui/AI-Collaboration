'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const root = path.join(__dirname,'..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'ai-room-'));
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
after(async()=>{ await stop(); fs.rmSync(temp,{recursive:true,force:true}); });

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

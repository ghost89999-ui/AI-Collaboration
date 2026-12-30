'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn, execFileSync} = require('node:child_process');

const root = path.join(__dirname,'..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'ai-room-'));
const projectsDir = fs.mkdtempSync(path.join(os.tmpdir(),'ai-room-projects-'));
const log = path.join(temp,'calls.jsonl');
const config = path.join(temp,'cli.json');
const mock = path.join(__dirname,'mock-cli.cjs');
const codexThreads = path.join(temp,'codex-threads.json');
let server, base;

async function start() {
  server = spawn(process.execPath,[path.join(root,'server.cjs')],{stdio:['ignore','pipe','inherit'],env:{...process.env,
    AI_BRIDGE_TEST_CLI_CONFIG:config,AI_BRIDGE_TEST_RUNTIME_DIR:temp,AI_BRIDGE_PORT:'0',MOCK_LOG:log,MOCK_CODEX_THREADS:codexThreads}});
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

const git = (dir, ...args) => execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
function identify(dir) { git(dir,'config','user.name','Tester'); git(dir,'config','user.email','tester@example.invalid'); }
// A bare "remote" plus a copy received through the app, the way a user would start.
async function createRepository() {
  const home = fs.mkdtempSync(path.join(projectsDir,'git-')), remote = path.join(home,'sample.git'), seed = path.join(home,'seed'), parent = path.join(home,'work');
  fs.mkdirSync(parent);
  execFileSync('git',['init','-q','--bare','-b','main',remote]);
  execFileSync('git',['init','-q','-b','main',seed]);
  identify(seed);
  fs.writeFileSync(path.join(seed,'app.txt'),'start\n');
  git(seed,'add','.'); git(seed,'commit','-qm','start'); git(seed,'remote','add','origin',remote); git(seed,'push','-q','origin','main');
  const {status,data} = await call('/api/git/clone',{url:remote,parent});
  assert.equal(status,201,JSON.stringify(data));
  const dir = data.project.workDir;
  identify(dir);
  return {dir,seed,remote,parent,projectId:data.project.id};
}
const gitRoom = (repo, text, extra = {}) => create(text,{projectId:repo.projectId,access:'write',git:true,maxTurns:20,...extra});
const approve = (id, room, change = tasks=>tasks) => call(`/api/rooms/${id}/plan`,{approve:true,maxTurns:20,tasks:change(room.plan.tasks.filter(task=>!task.done))});

test('git work: plan, approval, cross-review, one commit per task, then push on request', async()=>{
  const repo = await createRepository();
  // A newer remote commit is picked up before the work branch starts.
  fs.writeFileSync(path.join(repo.seed,'newer.txt'),'x'); git(repo.seed,'add','.'); git(repo.seed,'commit','-qm','newer'); git(repo.seed,'push','-q','origin','main');
  const id = await gitRoom(repo,'기능을 만들어줘');
  let room = await until(id,idle);
  assert.match(room.git.branch,/^ai\/\d{8}-[a-f0-9]{6}$/);
  assert.equal(git(repo.dir,'branch','--show-current'),room.git.branch);
  assert.ok(fs.existsSync(path.join(repo.dir,'newer.txt')));
  assert.deepEqual(room.plan.tasks.map(task=>[task.owner,task.title]),[['codex','첫 기능'],['claude','둘째 기능']]);
  assert.equal(room.plan.approved,false);
  assert.equal(git(repo.dir,'status','--porcelain'),'','nothing is edited before approval');
  assert.ok(calls().slice(-2).every(item=>!item.args.includes('workspace-write') && !item.args.includes('acceptEdits')));
  assert.equal((await call(`/api/rooms/${id}/git`,{action:'push'})).status,409);

  assert.equal((await approve(id,room)).status,202);
  room = await until(id,data=>idle(data) && data.git.commits.length === 2);
  assert.ok(room.plan.tasks.every(task=>task.done && task.sha));
  assert.equal(room.next,null);
  const commits = room.messages.filter(message=>message.kind === 'commit');
  assert.deepEqual(commits.map(item=>[item.builders,item.by,item.files,item.checked]),[[['GPT'],'claude',['첫-기능.txt'],null],[['Claude'],'codex',['둘째-기능.txt'],null]]);
  assert.match(git(repo.dir,'log','-1','--format=%B'),/^둘째 기능 추가\n\nImplemented-by: Claude\nReviewed-by: GPT$/);
  assert.equal(git(repo.remote,'branch','--format=%(refname:short)'),'main','nothing is pushed without the user');

  const pushed = await call(`/api/rooms/${id}/git`,{action:'push'});
  assert.equal(pushed.status,200,JSON.stringify(pushed.data));
  assert.equal(pushed.data.git.pushed,true);
  assert.equal(git(repo.remote,'rev-parse',room.git.branch),room.git.commits[1].sha);
  assert.equal(git(repo.remote,'rev-parse','main'),git(repo.seed,'rev-parse','main'));
  assert.equal((await call(`/api/rooms/${id}/git`,{action:'leave'})).status,200);
  assert.equal(git(repo.dir,'branch','--show-current'),'main');
});

test('git work: the user can reassign tasks, and an AI cannot approve its own edit', async()=>{
  const repo = await createRepository(), id = await gitRoom(repo,'혼자승인 해줘');
  const room = await until(id,idle);
  assert.equal((await call(`/api/rooms/${id}/plan`,{approve:true,tasks:[{id:'unknown',owner:'codex',title:'x'}]})).status,409);
  await approve(id,room,tasks=>[{...tasks[0],owner:'claude'}]);
  const done = await until(id,data=>idle(data) && data.git.commits.length === 1);
  assert.equal(done.plan.tasks.length,1);
  const commit = done.messages.find(message=>message.kind === 'commit');
  assert.deepEqual([commit.builders,commit.by],[['Claude'],'codex']);
  assert.ok(done.messages.some(message=>/커밋 전에 GPT의 검토가 필요합니다/.test(message.text)));
});

test('git work: hooks never run, secrets stay out and AI edits to git settings are reverted', async()=>{
  const repo = await createRepository(), hook = path.join(repo.dir,'.git','hooks','pre-commit');
  fs.mkdirSync(path.dirname(hook),{recursive:true});
  fs.writeFileSync(hook,'#!/bin/sh\ntouch hook-ran\n',{mode:0o755});
  const id = await gitRoom(repo,'비밀 파일도 만들어줘');
  await approve(id,await until(id,idle));
  let room = await until(id,data=>idle(data) && data.git.commits.length === 2);
  assert.deepEqual(room.git.held,['.env']);
  assert.ok(!git(repo.dir,'ls-files').includes('.env'));
  assert.ok(!fs.existsSync(path.join(repo.dir,'hook-ran')));

  const other = await createRepository(), config = fs.readFileSync(path.join(other.dir,'.git','config'),'utf8');
  const second = await gitRoom(other,'설정변조');
  await approve(second,await until(second,idle));
  room = await until(second,data=>idle(data) && data.messages.at(-1).status === 'failed');
  assert.match(room.messages.at(-1).error,/Git 설정/);
  assert.equal(fs.readFileSync(path.join(other.dir,'.git','config'),'utf8'),config);
  assert.equal(room.git.commits.length,0);
});

test('git work: uncommitted user changes are protected, and each room returns to its own branch', async()=>{
  const repo = await createRepository();
  fs.writeFileSync(path.join(repo.dir,'app.txt'),'mine\n');
  const blocked = await call('/api/rooms',{text:'작업',projectId:repo.projectId,access:'write',git:true});
  assert.equal(blocked.status,409);
  assert.match(blocked.data.message,/app\.txt/);
  assert.equal(git(repo.dir,'branch','--show-current'),'main');
  git(repo.dir,'checkout','-q','app.txt');
  const first = await gitRoom(repo,'첫 작업');
  const one = await until(first,idle);
  const second = await gitRoom(repo,'다른 작업');
  const two = await until(second,idle);
  assert.equal(two.git.base,'main');
  await approve(first,one);
  await until(first,data=>idle(data) && data.git.commits.length === 2);
  assert.equal(git(repo.dir,'branch','--show-current'),one.git.branch);
  assert.equal(git(repo.dir,'rev-parse',two.git.branch),git(repo.dir,'rev-parse','main'));
});

test('git work: a user can commit a finished step without waiting for a review', async()=>{
  const repo = await createRepository(), id = await gitRoom(repo,'작업');
  const room = await until(id,idle);
  assert.equal((await call(`/api/rooms/${id}/plan`,{approve:true,maxTurns:1,tasks:room.plan.tasks})).status,202);
  const paused = await until(id,data=>idle(data) && data.git.pending.length === 1);
  assert.equal(paused.git.commits.length,0);
  const {status,data} = await call(`/api/rooms/${id}/git`,{action:'commit'});
  assert.equal(status,200,JSON.stringify(data));
  assert.equal(data.git.commits[0].subject,'첫 기능');
  assert.equal(data.next,'claude');
  assert.match(git(repo.dir,'log','-1','--format=%B'),/Approved-by: 사용자/);
});

test('cloning rejects unsafe addresses and never overwrites a folder', async()=>{
  const repo = await createRepository();
  for (const url of ['--upload-pack=x','https://user:token@github.com/a/b','ext::sh -c x','file:///etc','http://example.com/a/b']) {
    assert.equal((await call('/api/git/clone',{url,parent:repo.parent})).status,400,url);
  }
  assert.equal((await call('/api/git/clone',{url:repo.remote,parent:repo.parent})).status,409);
  assert.equal((await call('/api/git/clone',{url:repo.remote,parent:temp})).status,400);
  const plain = await createProject({});
  assert.equal((await call('/api/rooms',{text:'x',projectId:plain.projectId,access:'write',git:true})).status,400);
  assert.equal((await call('/api/rooms',{text:'x',projectId:repo.projectId,access:'read',git:true})).status,400);
});

// Writes a Claude Code session the way the CLI stores it: one JSON row per line, linked by parentUuid.
function claudeSession(id, cwd, rows) {
  const dir = path.join(temp,'claude-config','projects',path.basename(cwd));
  fs.mkdirSync(dir,{recursive:true});
  const file = path.join(dir,id+'.jsonl');
  let parentUuid = null;
  fs.writeFileSync(file,rows.map(row=>{
    if (typeof row === 'string') return row;
    if (['mode','ai-title','custom-title','summary'].includes(row.type)) return JSON.stringify(row);
    const full = {parentUuid,isSidechain:false,cwd,sessionId:id,timestamp:'2026-12-01T00:00:00.000Z',uuid:'row-'+Math.random(),...row};
    if (!full.isSidechain) parentUuid = full.uuid;
    return JSON.stringify(full);
  }).join('\n'));
  return file;
}
const typed = (content, extra) => ({type:'user',origin:{kind:'human'},message:{role:'user',content},...extra});
const said = (content, extra) => ({type:'assistant',message:{role:'assistant',model:'claude-mock-1',content:typeof content === 'string' ? [{type:'text',text:content}] : content},...extra});
const sessionList = async() => (await call('/api/sessions')).data;

test('an earlier Claude Code conversation continues in a room', async()=>{
  const dir = path.join(projectsDir,'session-app'), id = '11111111-1111-4111-8111-111111111111';
  fs.mkdirSync(dir);
  const edit = (tool, name) => said([{type:'tool_use',id:tool,name:'Edit',input:{file_path:path.join(dir,name)}}]);
  const result = (tool, error) => ({type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:tool,content:'비밀 출력',is_error:error}]}});
  const file = claudeSession(id,dir,[
    {type:'mode',mode:'normal'},
    {type:'summary',summary:'다른 대화의 제목',leafUuid:'elsewhere'},
    typed('로그인 화면을 고쳐줘\n<system-reminder>숨은 지시</system-reminder>'),
    {type:'user',isMeta:true,message:{role:'user',content:'숨은 본문'}},
    said([{type:'thinking',thinking:'속생각'}]),
    said('구조를 봤습니다. 키는 sk-ant-'+'a'.repeat(30),{uuid:'fork'}),
    said('곁가지 에이전트의 말',{isSidechain:true}),
    typed('버린 질문'), said('버린 답'),
    typed([{type:'text',text:'이 화면이야'},{type:'image',source:{}}],{parentUuid:'fork'}),
    edit('tool-1','login.js'), result('tool-1',false), edit('tool-2','failed.js'), result('tool-2',true),
    {type:'attachment',attachment:{type:'queued_command',prompt:'파란색으로 해줘',commandMode:'prompt',origin:{kind:'human'}}},
    {type:'attachment',attachment:{type:'queued_command',prompt:'작업 알림',commandMode:'task-notification',origin:{kind:'task-notification'}}},
    said('파란색으로 바꿨습니다.',{uuid:'before-compact'}),
    {type:'system',subtype:'compact_boundary',parentUuid:null,logicalParentUuid:'before-compact'},
    typed('요약본',{isCompactSummary:true}),
    typed('<command-name>/model</command-name>\n<command-args></command-args>'),
    typed('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>로그인</command-args>'),
    said('검토했습니다.'),
    said('사용 한도에 도달했습니다.',{isApiErrorMessage:true}),
    {type:'ai-title',aiTitle:'로그인 화면 개선'},
    '{"type":"assistant","mess',
  ]);
  const original = fs.readFileSync(file,'utf8'), before = calls().length;
  // Codex has no fixture yet, so it cannot answer. That must not hide the Claude conversations.
  const {sessions,warnings} = await sessionList();
  assert.equal(warnings.length,1);
  assert.match(warnings[0],/Codex/);
  const {updatedAt,...listed} = sessions.find(item=>item.id === id);
  assert.deepEqual(listed,{tool:'claude',id,title:'로그인 화면 개선',cwd:dir,folder:fs.realpathSync(dir),roomId:null});

  const {status,data} = await call('/api/sessions/import',{tool:'claude',id,link:true});
  assert.equal(status,201,JSON.stringify(data));
  let room = (await call('/api/rooms/'+data.roomId)).data;
  assert.deepEqual(room.messages.map(message=>[message.from,message.text]).slice(0,-1),[
    ['user','로그인 화면을 고쳐줘'],
    ['claude','구조를 봤습니다. 키는 [키 숨김]'],
    ['user','이 화면이야\n[첨부 1개는 가져오지 않음]'],
    ['user','파란색으로 해줘'],
    ['claude','파란색으로 바꿨습니다.'],
    ['user','/review 로그인'],
    ['claude','검토했습니다.'],
  ]);
  assert.match(room.messages.at(-1).text,/Claude Code에서 가져온 대화입니다\. 메시지 7개\.[\s\S]*고친 파일: login\.js$/);
  assert.equal(room.messages[0].createdAt,'2026-12-01T00:00:00.000Z');
  assert.deepEqual([room.title,room.status,room.importedFrom,room.workDir,room.canWrite],['로그인 화면 개선','idle','Claude Code',fs.realpathSync(dir),false]);
  assert.equal(calls().length,before);

  assert.equal((await call(`/api/rooms/${room.id}/messages`,{text:'@GPT 이어서 끝'})).status,202);
  room = await until(room.id,data=>idle(data) && data.messages.length === 10);
  assert.equal(speakers(room).at(-1),'codex');
  const {prompt,cwd} = calls().at(-1);
  assert.equal(fs.realpathSync(cwd),fs.realpathSync(dir));
  assert.match(prompt,/파란색으로 바꿨습니다/);
  assert.match(prompt,/명령의 결과와 읽은 파일 내용은 들어 있지 않으므로/);
  assert.doesNotMatch(prompt,/버린|속생각|숨은|비밀 출력|곁가지|요약본|작업 알림|사용 한도/);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  assert.equal((await sessionList()).sessions.find(item=>item.id === id).roomId,room.id);
});

test('an earlier Codex conversation continues in a room', async()=>{
  const dir = path.join(projectsDir,'codex-app');
  fs.mkdirSync(dir);
  const ask = text => ({type:'userMessage',content:[{type:'text',text}]}), reply = (text, phase) => ({type:'agentMessage',text,phase});
  const thread = {cwd:dir,createdAt:1796083200,updatedAt:1796083300,turns:[
    {startedAt:1796083200,items:[ask('# Context from my IDE setup:\n\n## Open tabs:\n- a.js\n\n## My request for Codex:\n계산기를 만들어줘'),reply('파일을 살펴보겠습니다.','commentary'),
      {type:'commandExecution',aggregatedOutput:'비밀 출력'},{type:'fileChange',status:'completed',changes:[{path:path.join(dir,'calc.js')}]},{type:'fileChange',status:'failed',changes:[{path:'no.js'}]},reply('만들었습니다.','final_answer')]},
    {startedAt:1796083250,items:[ask('테스트도 해줘'),reply('확인하고 있습니다.','commentary')]},
  ]};
  fs.writeFileSync(codexThreads,JSON.stringify([
    {...thread,id:'codex-new',name:'계산기',preview:''},
    {...thread,id:'codex-old',name:null,preview:'## My request for Codex:\n계산기를 만들어줘',old:true},
  ]));
  const {sessions,warnings} = await sessionList();
  assert.deepEqual(warnings,[]);
  assert.deepEqual(sessions.filter(item=>item.tool === 'codex').map(item=>[item.id,item.title,item.folder,item.updatedAt]),[
    ['codex-new','계산기',fs.realpathSync(dir),'2026-12-01T00:01:40.000Z'],['codex-old','계산기를 만들어줘',fs.realpathSync(dir),'2026-12-01T00:01:40.000Z']]);
  for (const id of ['codex-new','codex-old']) {
    const {status,data} = await call('/api/sessions/import',{tool:'codex',id,link:true,access:'write'});
    assert.equal(status,201,JSON.stringify(data));
    const room = (await call('/api/rooms/'+data.roomId)).data;
    assert.deepEqual(room.messages.map(message=>message.text).slice(0,-1),['계산기를 만들어줘','만들었습니다.','테스트도 해줘','확인하고 있습니다.']);
    assert.match(room.messages.at(-1).text,/고친 파일: calc\.js$/);
    assert.deepEqual([room.importedFrom,room.canWrite],['Codex',true]);
  }
  // The folder is registered once, and Codex answers first because it was already in the conversation.
  assert.equal((await call('/api/projects')).data.projects.filter(project=>project.workDir === fs.realpathSync(dir)).length,1);
  const {roomId} = (await sessionList()).sessions.find(item=>item.id === 'codex-new');
  await call(`/api/rooms/${roomId}/messages`,{text:'이어서 끝'});
  assert.equal(speakers(await until(roomId,data=>idle(data) && data.messages.length === 7)).at(-1),'codex');
});

test('importing refuses bad ids, unsafe folders and a busy app', async()=>{
  const own = '22222222-2222-4222-8222-222222222222', home = '33333333-3333-4333-8333-333333333333', empty = '44444444-4444-4444-8444-444444444444';
  claudeSession(own,root,[typed('앱 폴더에서 나눈 대화'),said('답')]);
  claudeSession(home,os.homedir(),[typed('홈 폴더에서 나눈 대화'),said('답')]);
  claudeSession(empty,projectsDir,[typed('숨은 본문',{isMeta:true})]);
  const {sessions} = await sessionList();
  assert.deepEqual([own,home].map(id=>sessions.find(item=>item.id === id).folder),[null,null]);
  assert.equal(sessions.some(item=>item.id === empty),false);
  const importing = async body => (await call('/api/sessions/import',{tool:'claude',...body})).status;
  assert.equal(await importing({id:'../../secret'}),400);
  assert.equal(await importing({id:own,tool:'constructor'}),400);
  assert.equal(await importing({id:'55555555-5555-4555-8555-555555555555'}),404);
  assert.equal(await importing({id:own,link:true}),409);
  assert.equal(await importing({id:empty}),409);
  assert.equal(await importing({id:own}),201);
  const busy = await create('느리게 끝');
  assert.equal(await importing({id:home}),409);
  await until(busy,idle);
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

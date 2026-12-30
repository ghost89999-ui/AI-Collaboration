'use strict';
// Stands in for Codex CLI and Claude Code. No network, no accounts, no paid calls.
// The last user message picks the behavior: "느리게" delays, "실패" exits with an error, "끝" hands back to the user.
// "수정" edits app.txt in the working folder, "명령" asks the app to run a command, "메모" rewrites the shared memo.
const fs = require('node:fs');
const [provider, ...args] = process.argv.slice(2);
const print = value => process.stdout.write(JSON.stringify(value)+'\n');

if (args.includes('--version')) console.log('mock 1.0.0');
else if (args[0] === 'login') console.log('Logged in using ChatGPT');
else if (args[0] === 'auth') print({loggedIn:true,authMethod:'claude.ai',email:'mock@example.invalid',subscriptionType:'pro'});
else if (args[0] === 'app-server') {
  // The part of the Codex app-server protocol the app uses, answered from a fixture file. Turns come one per page.
  const threads = JSON.parse(fs.readFileSync(process.env.MOCK_CODEX_THREADS,'utf8'));
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,method,params} = JSON.parse(line);
    if (id === undefined) return;
    const {turns,old,...thread} = threads.find(item=>item.id === params.threadId) || {};
    const page = Number(params.cursor || 0);
    if (method === 'initialize') print({id,result:{}});
    else if (method === 'thread/list') print({id,result:{data:threads.map(({turns,old,...item})=>item),nextCursor:null}});
    else if (method === 'thread/read' && thread.id) print({id,result:{thread:{...thread,turns:params.includeTurns ? turns : []}}});
    else if (method === 'thread/turns/list' && !old) print({id,result:{data:[turns[page]],nextCursor:turns[page+1] ? String(page+1) : null}});
    else print({id,error:{code:-32600,message:'thread not loaded'}});
  });
}
else {
  const prompt = fs.readFileSync(0,'utf8');
  if (process.env.MOCK_LOG) fs.appendFileSync(process.env.MOCK_LOG,JSON.stringify({provider,args,cwd:process.cwd(),prompt})+'\n');
  const history = prompt.split('[대화 기록]\n').at(-1).split('\n').map(line=>{ try { return JSON.parse(line); } catch { return {}; } });
  const request = history.filter(item=>item.from === '사용자').at(-1)?.text || '';
  const self = provider === 'codex' ? 'GPT' : 'Claude', peer = self === 'GPT' ? 'CLAUDE' : 'GPT';
  const turn = history.filter(item=>['GPT','Claude'].includes(item.from)).length + 1;
  const ending = request.includes('끝') ? 'NEXT: USER | 확인해 주세요' : `NEXT: ${peer} | ${turn}번 내용을 검토해줘`;
  const planning = prompt.includes('[Git 작업: 계획 단계]'), task = prompt.match(/지금 할 일: (.+) \(담당 (GPT|Claude), 검토/);
  // In git rooms the mock follows the room's plan: propose, agree, build one's own task, approve the other's.
  if (planning || task) {
    let reply;
    if (planning) reply = prompt.includes('현재 계획:\n(아직 없음)')
      ? `이렇게 나누면 좋겠습니다.\n<plan>\nGPT | 첫 기능 | 화면 작업\nClaude | 둘째 기능 | 구조 정리\n</plan>\nNEXT: ${peer} | 분담이 괜찮은지 봐줘`
      : '동의합니다.\n\nNEXT: USER | 승인해 주세요';
    else if (task[2] === self && !prompt.includes(`(마지막 수정: ${self})`)) {
      fs.writeFileSync(task[1].replace(' ','-')+'.txt',self+'\n');
      if (request.includes('비밀')) fs.writeFileSync('.env','KEY=1\n');
      if (request.includes('설정변조')) fs.appendFileSync('.git/config','[core]\n\tpager = evil\n');
      reply = request.includes('혼자승인') ? `만들었습니다.\nCOMMIT: ${task[1]} 추가\nNEXT: USER | 끝` : `만들었습니다.\n\nNEXT: ${peer} | 검토해줘`;
    } else reply = `문제없습니다.\n\nCOMMIT: ${task[1]} 추가\nNEXT: ${peer} | 다음 일을 해줘`;
    if (provider === 'claude') print({type:'result',subtype:'success',result:reply,usage:{input_tokens:10,output_tokens:5}});
    else { print({type:'item.completed',item:{type:'agent_message',text:reply}}); print({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}}); }
    process.exit(0);
  }
  const body = request.includes('반복테스트') ? '같은 제안입니다.' : `**${self}**의 ${turn}번째 의견입니다.\n\n- 요청: ${request}`;
  if (request.includes('실패')) { process.stderr.write('모의 오류'); process.exit(1); }
  if (request.includes('수정')) {
    fs.appendFileSync('app.txt',self+'\n');
    fs.writeFileSync(self+'.txt','new\n');
  }
  const answered = prompt.includes('"result":"실행됨"');
  const command = request.includes('검증') ? 'verify' : 'echo ok> made.txt && echo mock-output';
  const closing = [request.includes('메모') ? `<memo>\n## 결정\n- ${self}가 정리\n</memo>` : '',request.includes('명령') && !answered ? 'RUN: '+command : '',ending].filter(Boolean).join('\n');
  if (provider === 'claude') print({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:body.slice(0,18)}}});
  setTimeout(()=>{
    const text = body+'\n\n'+(request.includes('합의테스트') ? 'AGREE: YES\n' : '')+closing;
    if (provider === 'claude') {
      print({type:'assistant',message:{model:'claude-mock-1',content:[{type:'text',text}]}});
      print({type:'result',subtype:'success',result:text,usage:{input_tokens:10,output_tokens:5}});
    } else {
      print({type:'item.completed',item:{type:'agent_message',text}});
      print({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}});
    }
  },request.includes('느리게') ? 1500 : 20);
}

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {discoverClis} = require('./cli-discovery.cjs');
const root = __dirname;
const required = {
  codex: ['--skip-git-repo-check','--sandbox','--approve-for-me','--json','--color','--cd','--model','--config'],
  claude: ['--restricted','--permission-prompts','--strict-mcp-config','--no-chrome','--disable-slash-commands','--no-session-persistence','--json-schema','--tools','--allowedTools','--permission-mode','--output-format','--include-partial-messages','--model','--effort']
};
function capture(entry, args) {
  return new Promise(resolve => {
    const child = spawn(entry.command, [...(entry.args || []), ...args], {cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='', stderr='', settled=false;
    const finish=(code,error) => { if(settled)return; settled=true; clearTimeout(timer); resolve({code,stdout,stderr,error}); };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-150000);});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-150000);});
    child.on('error',error=>finish(-1,error.message)); child.on('close',code=>finish(code));
    const timer=setTimeout(()=>{ child.kill(); finish(-1,'시간 초과'); },15000);
  });
}
async function getTools() {
  // Fixtures are isolated from real discovery and login caches, like server test mode.
  if(process.env.AI_BRIDGE_TEST_CLI_CONFIG)return JSON.parse(fs.readFileSync(process.env.AI_BRIDGE_TEST_CLI_CONFIG,'utf8'));
  return discoverClis({root});
}
async function check(tools) {
  const checks = await Promise.all(['codex','claude'].map(async kind => {
    const entry=tools[kind];
    if(!entry)return {tool:kind,installed:false,compatible:false,authenticated:false,message:'설치된 도구를 찾지 못했습니다.'};
    const version=await capture(entry,['--version']);
    const help=await capture(entry,kind==='codex'?['exec','--help']:['--help']);
    const helpText=(help.stdout+'\n'+help.stderr).toLowerCase();
    const missing=required[kind].filter(flag=>!helpText.includes(flag.toLowerCase()));
    const auth=await capture(entry,kind==='codex'?['login','status']:['auth','status']);
    let authenticated=false;
    if(kind==='codex') authenticated=auth.code===0&&/Logged in/i.test(auth.stdout+'\n'+auth.stderr);
    else {try{authenticated=auth.code===0&&JSON.parse(auth.stdout).loggedIn===true;}catch{}}
    const versionText=(version.stdout.trim()||version.stderr.trim()).split(/\r?\n/)[0].slice(0,180);
    const parts=versionText.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
    const claudeTooOld=kind==='claude'&&(!parts||Number(parts[1])<2||Number(parts[1])===2&&(Number(parts[2])<1||Number(parts[2])===1&&Number(parts[3])<293));
    const installed=version.code===0, compatible=installed&&help.code===0&&missing.length===0&&!claudeTooOld;
    // Never print raw authentication output, tokens or the full claims payload.
    return {tool:kind,installed,compatible,authenticated,version:versionText,missingFlags:missing,message:!installed?'실행 파일을 확인하지 못했습니다.':claudeTooOld?'모델별 추론 강도 선택을 위해 Claude Code 2.1.293 이상으로 업데이트해주세요.':!compatible?'이 버전에서 필수 실행 옵션을 확인하지 못했습니다. 공식 최신 버전으로 업데이트해주세요.':!authenticated?'설치는 정상입니다. 이 PC에서 본인 계정으로 로그인해주세요.':'사용 준비가 되었습니다.'};
  }));
  const report={platform:process.platform,node:process.versions.node,nodeSupported:Number(process.versions.node.split('.')[0])>=22,tools:checks,modelCalls:0};
  report.ready=report.nodeSupported&&checks.every(item=>item.installed&&item.compatible&&item.authenticated);
  return report;
}
async function main() {
  const tools=await getTools(),loginIndex=process.argv.indexOf('--login');
  if(loginIndex!==-1) {
    const kind=process.argv[loginIndex+1];
    if(!['codex','claude'].includes(kind))throw new Error('로그인할 도구를 선택해주세요.');
    const entry=tools[kind]; if(!entry)throw new Error('도구를 먼저 설치하고 환경 확인을 다시 실행해주세요.');
    const args=kind==='codex'?['login']:['auth','login','--claudeai'];
    await new Promise((resolve,reject)=>{
      const child=spawn(entry.command,[...(entry.args||[]),...args],{cwd:root,stdio:'inherit',windowsHide:false});
      child.on('error',reject); child.on('close',code=>{if(code===0)resolve();else reject(new Error('로그인이 완료되지 않았습니다. 도구가 표시한 안내를 확인해주세요.'));});
    });
    return;
  }
  const report=await check(tools);
  if(process.argv.includes('--json'))console.log(JSON.stringify(report,null,2));
  else {
    console.log('\n조박사 (GPT · Claude 협업) | 다른 PC 환경 확인\n');
    console.log((report.nodeSupported?'[정상] ':'[확인 필요] ')+'Node.js '+report.node+(report.nodeSupported?'':' · Node.js 22 이상 LTS를 설치해주세요.'));
    for(const item of report.tools){
      console.log('\n['+(item.installed&&item.compatible&&item.authenticated?'준비 완료':'확인 필요')+'] '+(item.tool==='codex'?'Codex':'Claude Code'));
      if(item.installed)console.log('  버전: '+item.version);
      console.log('  '+item.message);
      if(item.missingFlags?.length)console.log('  확인되지 않은 옵션: '+item.missingFlags.join(', '));
    }
    console.log('\n'+(report.ready?'다음: 조박사-시작.cmd(없으면 협업툴-시작-gpt.cmd)를 실행하세요.':'설치: 처음시작하기-gpt.txt를 참고하세요. 로그인: 도구로그인-gpt.cmd를 실행하세요.'));
    console.log('이 확인 과정은 모델 답변을 요청하지 않습니다.\n');
  }
  if(!report.ready)process.exitCode=1;
}
if(require.main===module)main().catch(error=>{console.error('환경 확인: '+error.message);process.exitCode=1;});
module.exports={check,required};

'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
function fail(message,status=400){throw Object.assign(new Error(message),{status});}
function absolute(value,label,{required=true,existing=true,file=false,directory=false}={}){
  const valueText=String(value??'').trim();
  if(!valueText){if(required)fail(label+'을(를) 선택해 주세요.');return '';}
  if(valueText.includes('\0')||!path.isAbsolute(valueText))fail(label+'은(는) 절대 경로여야 합니다.');
  let resolved=path.resolve(valueText);
  if(existing){let st;try{st=fs.statSync(resolved);resolved=fs.realpathSync.native(resolved);}catch{fail(label+'을(를) 찾을 수 없습니다.');}if(file&&!st.isFile())fail(label+'은(는) 파일이어야 합니다.');if(directory&&!st.isDirectory())fail(label+'은(는) 폴더여야 합니다.');}
  return resolved;
}
function command(value,label){
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='object'||Array.isArray(value))fail(label+' 설정은 command와 args가 필요합니다.');
  const commandText=String(value.command??'').trim();
  if(!commandText||commandText.length>4096||commandText.includes('\0'))fail(label+' 실행 파일을 확인해 주세요.');
  if(/\.(?:cmd|bat)$/i.test(commandText))fail(label+'은(는) CMD/BAT 대신 실행 파일과 인자를 지정해 주세요. Node 스크립트는 command를 node로 설정하세요.');
  const args=value.args??[];
  if(!Array.isArray(args)||args.length>128||args.some(v=>typeof v!=='string'||v.includes('\0')||v.length>16000))fail(label+' args는 문자열 배열이어야 합니다.');
  return {command:commandText,args:[...args]};
}
function profile(value,id){
  if(!value||typeof value!=='object'||Array.isArray(value))fail('프로젝트 설정 형식이 올바르지 않습니다.');
  const workDir=absolute(value.workDir,'작업 폴더',{directory:true});
  const requestedName=String(value.name??'').trim();
  const name=requestedName||(path.basename(workDir)||workDir).slice(0,120);
  if(name.length>120)fail('프로젝트 이름은 120자 이하로 입력해 주세요.');
  const requestedSource=String(value.sourcePath??'').trim();
  const sourceMode=value.sourceMode??(requestedSource?'explicit':'workdir');
  if(!['workdir','explicit'].includes(sourceMode))fail('원본 기준 설정을 확인해 주세요.');
  const sourcePath=sourceMode==='workdir'?workDir:absolute(requestedSource,'기준 원본');
  const rawRules=value.rulesFiles??[];if(!Array.isArray(rawRules)||rawRules.length>20)fail('작업 기준 파일은 최대 20개까지 선택할 수 있습니다.');
  const rulesFiles=[...new Set(rawRules.map(v=>absolute(v,'작업 기준 파일',{file:true})))];
  for(const file of rulesFiles)if(fs.statSync(file).size>256000)fail('작업 기준 파일은 파일당 256KB 이하의 텍스트 파일이어야 합니다.');
  const instructions=String(value.instructions??'').trim();if(instructions.length>30000)fail('추가 작업 기준은 30,000자 이하로 입력해 주세요.');
  const rawOutput=String(value.outputPath??'').trim();
  const outputPath=absolute(rawOutput?path.resolve(workDir,rawOutput):'','결과 파일 경로',{required:false,existing:false});
  if(outputPath){if(fs.existsSync(outputPath)&&!fs.statSync(outputPath).isFile())fail('결과 경로는 파일 경로여야 합니다.');absolute(path.dirname(outputPath),'결과 파일의 상위 폴더',{directory:true});}
  let verifyReport=String(value.verifyReport??'').trim();
  if(verifyReport){if(verifyReport.includes('\0'))fail('검증 보고서 경로를 확인해 주세요.');verifyReport=path.resolve(workDir,verifyReport);}
  const buildCommand=command(value.buildCommand,'빌드 명령');
  const verifyCommand=command(value.verifyCommand,'검증 명령');
  if(verifyReport&&!verifyCommand)fail('검증 보고서를 사용하려면 검증 명령도 설정해 주세요.');
  return {id,name,workDir,sourceMode,sourcePath,rulesFiles,instructions,outputPath,buildCommand,verifyCommand,verifyReport};
}
function createStore(stateRoot){
  const dir=path.join(stateRoot,'projects'),file=path.join(dir,'index.json');fs.mkdirSync(dir,{recursive:true});
  let state={version:1,selectedProjectId:null,projects:[]};
  if(fs.existsSync(file)){
    let loaded;try{loaded=JSON.parse(fs.readFileSync(file,'utf8'));}catch{fail('프로젝트 설정 파일을 읽지 못했습니다. projects/index.json을 확인해 주세요.',500);}
    if(loaded.version!==1||!Array.isArray(loaded.projects))fail('프로젝트 설정 형식이 올바르지 않습니다.',500);
    state=loaded;
  }
  function persist(){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state,null,2),'utf8');fs.renameSync(tmp,file);}
  if(!fs.existsSync(file))persist();
  const copy=value=>JSON.parse(JSON.stringify(value));
  return {
    get(){return copy(state);},
    find(id){return copy(state.projects.find(p=>p.id===id)||null);},
    selected(){return copy(state.projects.find(p=>p.id===state.selectedProjectId)||null);},
    create(input){const item={...profile(input,crypto.randomUUID()),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};state.projects.push(item);state.selectedProjectId=item.id;persist();return copy(item);},
    update(id,input){const index=state.projects.findIndex(p=>p.id===id);if(index<0)fail('프로젝트를 찾지 못했습니다.',404);state.projects[index]={...profile(input,id),createdAt:state.projects[index].createdAt,updatedAt:new Date().toISOString()};persist();return copy(state.projects[index]);},
    remove(id){const index=state.projects.findIndex(p=>p.id===id);if(index<0)fail('프로젝트를 찾지 못했습니다.',404);state.projects.splice(index,1);if(state.selectedProjectId===id)state.selectedProjectId=state.projects[0]?.id||null;persist();},
    select(id){const selected=state.projects.find(p=>p.id===id);if(!selected)fail('프로젝트를 찾지 못했습니다.',404);state.selectedProjectId=id;persist();return copy(selected);},
    validate:input=>profile(input,input.id)
  };
}
module.exports={createStore,profile,absolute};

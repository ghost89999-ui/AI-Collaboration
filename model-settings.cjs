'use strict';
const {spawn} = require('node:child_process');
const {readClaudeModelCatalog} = require('./claude-model-catalog.cjs');

const CODEX_EFFORTS = new Set(['none','minimal','low','medium','high','xhigh','max','ultra']);
const CLAUDE_EFFORTS = ['low','medium','high','xhigh','max'];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const PINNED_CLAUDE_ID = /^claude-[A-Za-z0-9._:-]*\d[A-Za-z0-9._:-]*$/;
const FAIL = message => Object.assign(new Error(message), {status:400});
const clone = value => JSON.parse(JSON.stringify(value));
const TEST_CATALOG = {models:[
  {slug:'gpt-6.1-sol',display_name:'GPT-6.1 Sol',visibility:'list',default_reasoning_level:'medium',supported_reasoning_levels:['low','medium','high','xhigh','max','ultra'].map(effort=>({effort}))},
  {slug:'gpt-6-luna',display_name:'GPT-6 Luna',visibility:'list',default_reasoning_level:'medium',supported_reasoning_levels:['low','medium','high','xhigh','max'].map(effort=>({effort}))},
]};
const TEST_CLAUDE_CATALOG = ['sonnet','haiku','opus'].map(name=>({value:name,resolvedModel:'claude-'+name+'-5-5',displayName:name[0].toUpperCase()+name.slice(1)+' 5.5',supportsEffort:true,supportedEffortLevels:[...CLAUDE_EFFORTS]})).concat([{value:'claude-haiku-4-5-20251001',resolvedModel:'claude-haiku-4-5-20251001',displayName:'Haiku 4.5'}]);

function captureMetadata(entry,args,{timeoutMs=12000,maxBytes=2*1024*1024}={}) {
  if(!entry)return Promise.resolve({code:-1,stdout:''});
  return new Promise(resolve=>{
    let child,stdout='',bytes=0,done=false,timer;
    const finish = code => {if(done)return;done=true;clearTimeout(timer);resolve({code,stdout});};
    try{child=spawn(entry.command,[...(entry.args||[]),...args],{windowsHide:true,stdio:['ignore','pipe','ignore']});}
    catch{return finish(-1);}
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',value=>{bytes+=Buffer.byteLength(value);if(bytes>maxBytes){try{child.kill();}catch{}return finish(-1);}stdout+=value;});
    child.on('error',()=>finish(-1));child.on('close',code=>finish(code));
    timer=setTimeout(()=>{try{child.kill();}catch{}finish(-1);},timeoutMs);
  });
}

function codexModels(raw) {
  const models=Array.isArray(raw)?raw:Array.isArray(raw?.models)?raw.models:[];
  const found=new Map();
  for(const item of models){
    const id=item?.slug||item?.id;
    if(typeof id!=='string'||!SAFE_ID.test(id)||item.visibility==='hide'||item.hidden===true||item.available===false)continue;
    const levels=item.supported_reasoning_levels||item.supportedReasoningEfforts;
    const efforts=[...new Set((Array.isArray(levels)?levels:[]).map(level=>typeof level==='string'?level:level&&typeof level==='object'?level.effort||level.reasoningEffort:null).filter(effort=>CODEX_EFFORTS.has(effort)))];
    // A catalog entry without effort metadata cannot safely override an inherited effort.
    if(!efforts.length)continue;
    found.set(id,{id,label:String(item.display_name||item.displayName||id).slice(0,100),efforts,defaultEffort:efforts.includes('medium')?'medium':efforts.includes(item.default_reasoning_level)?item.default_reasoning_level:efforts[0]});
  }
  return [...found.values()].slice(0,60);
}

function claudeModels(raw) {
  const models=Array.isArray(raw)?raw:Array.isArray(raw?.models)?raw.models:[];
  const found=new Map();
  const text=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
  for(const item of models){
    if(!item||typeof item!=='object'||typeof item.value!=='string'||!SAFE_ID.test(item.value))continue;
    // A supplied, invalid resolution must not silently become an apparently valid alias.
    if(item.resolvedModel!==undefined&&(typeof item.resolvedModel!=='string'||!SAFE_ID.test(item.resolvedModel)||!PINNED_CLAUDE_ID.test(item.resolvedModel)))continue;
    if(!item.resolvedModel&&!PINNED_CLAUDE_ID.test(item.value))continue;
    const id=item.resolvedModel||item.value;
    const levels=Array.isArray(item.supportedEffortLevels)?item.supportedEffortLevels:[];
    const efforts=item.supportsEffort===true?[...new Set(levels.filter(level=>CLAUDE_EFFORTS.includes(level)))]:[];
    const name=text(item.displayName,100)||id;
    const label=(name.startsWith('Claude ')?name:'Claude '+name)+(item.resolvedModel?'':' · 버전 미확인');
    const definition={id,label,description:text(item.description,400),aliases:[item.value],resolvedModel:item.resolvedModel||null,versionKnown:Boolean(item.resolvedModel),supportsEffort:efforts.length>0,efforts:efforts.length?efforts:['default'],defaultEffort:efforts.includes('medium')?'medium':efforts[0]||'default'};
    const previous=found.get(id);
    if(previous){
      definition.aliases=[...new Set([...previous.aliases,...definition.aliases])];
      if(item.value==='default')previous.aliases=definition.aliases;
      else found.set(id,definition);
    }else found.set(id,definition);
    if(found.size>=60)break;
  }
  return [...found.values()];
}

function createModelSettings({getCli,testMode=false,capture=captureMetadata,readClaudeCatalog=readClaudeModelCatalog,cacheMs=120000}={}) {
  let cached=null,inFlight=null;
  async function load(){
    const entries=await getCli();
    let raw=null,claudeRaw=null,source='unavailable',codexReady=false,claudeReady=false,claudeVersion=null;
    if(testMode){
      raw=entries.codex?.modelCatalogFixture||TEST_CATALOG;source='test_fixture';
      // Fixture injection cannot cause this endpoint to inspect real authentication or CLIs.
      codexReady=Boolean(entries.codex)&&entries.codex.modelControlsSupported!==false;
      claudeReady=Boolean(entries.claude)&&entries.claude.modelControlsSupported!==false;
      claudeRaw=entries.claude?.modelCatalogFixture||TEST_CLAUDE_CATALOG;
    }else{
      const [codexHelp,claudeHelp,claudeVersionResult]=await Promise.all([capture(entries.codex,['exec','--help'],{timeoutMs:4000}),capture(entries.claude,['--help'],{timeoutMs:4000}),capture(entries.claude,['--version'],{timeoutMs:4000})]);
      codexReady=codexHelp.code===0&&codexHelp.stdout.includes('--model')&&codexHelp.stdout.includes('--config');
      const version=claudeVersionResult.stdout.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
      if(version)claudeVersion=version.slice(1,4).map(Number);
      const recent=claudeVersion&&(claudeVersion[0]>2||claudeVersion[0]===2&&(claudeVersion[1]>1||claudeVersion[1]===1&&claudeVersion[2]>=293));
      claudeReady=Boolean(recent&&claudeHelp.code===0&&claudeHelp.stdout.includes('--model')&&claudeHelp.stdout.includes('--effort'));
      const claudeMetadata=claudeReady?Promise.resolve().then(()=>readClaudeCatalog(entries.claude,{timeoutMs:10000})).catch(()=>null):Promise.resolve(null);
      if(codexReady){
        for(const [args,label] of [[['debug','models'],'cli_catalog'],[['debug','models','--bundled'],'bundled_catalog']]){
          const result=await capture(entries.codex,args,{timeoutMs:6000});
          if(result.code!==0)continue;
          try{raw=JSON.parse(result.stdout.replace(/^\uFEFF/,''));if(codexModels(raw).length){source=label;break;}}catch{}
        }
      }
      const metadata=await claudeMetadata;
      if(metadata?.code===0)claudeRaw=metadata.models;
    }
    const models=codexModels(raw);
    // Subscription-retired models can remain in an old bundled binary's catalog.
    const visible=models.filter(item=>item.id!=='gpt-5.5');
    const codexDefault=visible.find(item=>item.id==='gpt-6.1-sol')||visible[0];
    const claudeOptions=claudeModels(claudeRaw);
    const claudeDefault=claudeOptions.find(item=>item.aliases.includes('sonnet'))||claudeOptions[0];
    const value={
      codex:{models:visible,source,ready:codexReady&&visible.length>0,note:'설치된 Codex의 모델 목록입니다. 계정·조직 권한에 따라 실행 가능 여부가 달라질 수 있습니다.',message:!codexReady?'Codex CLI를 업데이트하면 모델·추론 강도를 선택할 수 있습니다.':!visible.length?'Codex 모델 목록을 읽지 못했습니다. 연결 상태를 다시 확인해주세요.':''},
      claude:{models:claudeOptions,source:testMode?'test_fixture':claudeOptions.length?'cli_initialization':'unavailable',ready:claudeReady&&claudeOptions.length>0,minimumVersion:'2.1.293',note:'Claude Code가 제공한 모델 이름·버전과 지원 강도입니다. 확인된 버전으로 요청하며 실제 실행 모델은 결과에 별도로 기록합니다. 계정·조직 권한에 따라 실행 가능 여부가 달라질 수 있습니다.',message:!claudeReady?'모델별 추론 강도를 선택하려면 Claude Code 2.1.293 이상으로 업데이트해주세요.':!claudeOptions.length?'Claude 모델 이름·버전을 읽지 못했습니다. 모델 목록 다시 확인을 눌러주세요.':''},
      defaults:{codex:{model:codexDefault?.id||'',effort:codexDefault?.defaultEffort||'medium'},claude:{model:claudeDefault?.id||'',effort:claudeDefault?.defaultEffort||'medium'}},
      speed:{codex:'standard',note:'중계기 실행은 Codex 표준 속도로 요청합니다. PC의 빠른 처리 기본값을 따르지 않습니다.'},
      checkedAt:new Date().toISOString(),
    };
    cached={time:Date.now(),value};return clone(value);
  }
  async function getOptions({refresh=false}={}){
    if(!refresh&&cached&&Date.now()-cached.time<cacheMs)return clone(cached.value);
    if(inFlight)return clone(await inFlight);
    inFlight=load();try{return await inFlight;}finally{inFlight=null;}
  }
  async function validate(raw){
    if(raw!==undefined&&(!raw||typeof raw!=='object'||Array.isArray(raw)))throw FAIL('모델 설정 형식이 올바르지 않습니다.');
    if(raw&&Object.keys(raw).some(key=>!['codex','claude'].includes(key)))throw FAIL('지원하지 않는 모델 설정 항목입니다.');
    const options=await getOptions(),selected={};
    for(const provider of ['codex','claude']){
      if(!options[provider].ready)throw Object.assign(new Error(options[provider].message||'모델 설정을 확인할 수 없습니다.'),{status:409});
      const choice=raw?.[provider];
      if(choice!==undefined&&(!choice||typeof choice!=='object'||Array.isArray(choice)||Object.keys(choice).some(key=>!['model','effort'].includes(key))))throw FAIL('모델과 추론 강도만 선택해주세요.');
      const model=choice&&Object.hasOwn(choice,'model')?choice.model:options.defaults[provider].model,effort=choice&&Object.hasOwn(choice,'effort')?choice.effort:options.defaults[provider].effort;
      if(typeof model!=='string'||typeof effort!=='string')throw FAIL('모델과 추론 강도는 목록에서 선택해주세요.');
      const definition=options[provider].models.find(item=>item.id===model);
      if(!definition)throw FAIL((provider==='codex'?'GPT':'Claude')+' 모델이 현재 목록에 없습니다. 다시 선택해주세요.');
      if(!definition.efforts.includes(effort))throw FAIL(definition.label+'에서 지원하지 않는 추론 강도입니다.');
      selected[provider]={model,effort};
    }
    return selected;
  }
  return {getOptions,validate,invalidate(){cached=null;}};
}

function modelArguments(provider,setting){
  if(provider==='codex')return ['--model',setting.model,'-c','model_reasoning_effort='+JSON.stringify(setting.effort),'-c','service_tier="default"','-c','features.fast_mode=false'];
  return ['--model',setting.model,...(setting.effort==='default'?[]:['--effort',setting.effort])];
}

function reportedSettings(provider,obj,state){
  const clean=value=>typeof value==='string'&&SAFE_ID.test(value)?value:null;
  if(provider==='claude'){
    if(obj.type==='system'&&obj.subtype==='init')state.actualModel=clean(obj.model)||state.actualModel;
    if(obj.type==='assistant')state.actualModel=clean(obj.message?.model)||state.actualModel;
    if(obj.type==='result'&&obj.modelUsage&&typeof obj.modelUsage==='object'){
      const models=Object.keys(obj.modelUsage).filter(clean);if(models.length){state.actualModels=models;state.actualModel=models.length===1?models[0]:null;}
    }
    const effort=clean(obj.effort||obj.effortLevel||obj.effort_level);if(CLAUDE_EFFORTS.includes(effort))state.actualEffort=effort;
  }else{
    const model=clean(obj.model||obj.model_slug||obj.payload?.model);if(model)state.actualModel=model;
    const effort=clean(obj.effort||obj.reasoning_effort||obj.payload?.reasoning_effort);if(CODEX_EFFORTS.has(effort))state.actualEffort=effort;
  }
}

module.exports={createModelSettings,codexModels,claudeModels,modelArguments,reportedSettings,captureMetadata};

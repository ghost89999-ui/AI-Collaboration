'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Return only display metadata. Never expose token strings, API keys or full claims.
function normalizeEmail(value) {
  if(typeof value !== 'string') return null;
  const email=value.trim();
  return email.length<=254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
}
function planIdentifier(value) {
  return typeof value==='string' && /^[a-z0-9][a-z0-9_-]{0,47}$/i.test(value.trim()) ? value.trim().toLowerCase() : '';
}
function decodeCodexIdentity(idToken) {
  try {
    if(typeof idToken!=='string'||idToken.length>128*1024) return {};
    const parts=idToken.split('.');
    if(parts.length!==3||!parts[1]||!/^[a-zA-Z0-9_-]+$/.test(parts[1])) return {};
    const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    if(!claims||typeof claims!=='object'||Array.isArray(claims)) return {};
    const profile=claims['https://api.openai.com/profile'];
    return {
      email:normalizeEmail(claims.email)||normalizeEmail(claims.profile?.email)||normalizeEmail(profile?.email),
      planType:planIdentifier(claims['https://api.openai.com/auth']?.chatgpt_plan_type)
    };
  } catch { return {}; }
}
function loadCodexIdentity(options={}) {
  // Test mode must return before resolving or reading the real credential location.
  if(options.testMode) return {email:normalizeEmail(options.fixture?.email),planType:planIdentifier(options.fixture?.planType)};
  try {
    const home=options.codexHome||process.env.CODEX_HOME||path.join(options.homeDir||os.homedir(),'.codex');
    const file=path.join(home,'auth.json');
    const stat=(options.statSync||fs.statSync)(file);
    if(!stat.isFile()||stat.size>1024*1024) return {};
    const auth=JSON.parse((options.readFileSync||fs.readFileSync)(file,'utf8'));
    return decodeCodexIdentity(auth?.tokens?.id_token);
  } catch { return {}; }
}
function accountMetadata(kind,auth,identity={}) {
  const empty={email:null,subscriptionLabel:'로그인 필요',usageLabel:'로그인 후 확인',identitySource:''};
  if(!auth?.authenticated) return empty;
  const method=String(auth.authMethod||'').toLowerCase();
  const isApi=auth.apiKey===true||/api[_ -]?key|api[_ -]?token|bedrock|vertex|foundry/.test(method);
  if(isApi) {
    const provider=kind==='codex'?'OpenAI':/bedrock/.test(method)?'Amazon Bedrock':/vertex/.test(method)?'Vertex AI':/foundry/.test(method)?'Microsoft Foundry':'Anthropic';
    return {email:null,subscriptionLabel:'API 인증',usageLabel:provider+' API 사용량으로 소모',identitySource:'현재 CLI 인증 방식 기준 · API 청구 계정 이메일은 제공되지 않음'};
  }
  if(kind==='codex'&&method==='subscription') {
    const plan=planIdentifier(identity.planType);
    const known={free:'ChatGPT Free',go:'ChatGPT Go',plus:'ChatGPT Plus',pro:'ChatGPT Pro',team:'ChatGPT Team',business:'ChatGPT Business',enterprise:'ChatGPT Enterprise',edu:'ChatGPT Edu'};
    return {email:normalizeEmail(identity.email),subscriptionLabel:known[plan]||(plan?'ChatGPT · '+plan:'확인 불가'),usageLabel:'이 ChatGPT 계정의 Codex 사용 한도에서 소모',identitySource:'저장된 Codex 로그인 정보 기준 · 구독 변경은 인증 갱신 후 반영'};
  }
  if(kind==='claude'&&method==='claude.ai') {
    const plan=planIdentifier(identity.subscriptionType);
    const known={free:'Claude Free',pro:'Claude Pro',max:'Claude Max',team:'Claude Team',enterprise:'Claude Enterprise'};
    return {email:normalizeEmail(identity.email),subscriptionLabel:known[plan]||(plan?'Claude · '+plan:'확인 불가'),usageLabel:'이 Claude 계정의 구독 사용 한도에서 소모',identitySource:'Claude Code 로그인 상태 기준'};
  }
  return {email:null,subscriptionLabel:'확인 불가',usageLabel:'현재 CLI 인증 계정에서 소모 · 구독/API 방식 확인 필요',identitySource:'현재 CLI 인증 방식만 확인됨'};
}

module.exports={normalizeEmail,planIdentifier,decodeCodexIdentity,loadCodexIdentity,accountMetadata};

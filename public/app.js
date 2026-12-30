'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { mode: 'question', tools: null, activeRun: null, run: null, selectedId: null, newConversation: true, filter: 'all', eventsSignature: '', resultSignature: '', historySignature: '', polling: false, requestBusy: false, diagnosing: false, loggingIn: false, online: false, projects: [], selectedProjectId: null, projectSignature: '', sidebarProjectsSignature: '', historyProjectsSignature: '', projectsLoaded: false, projectBusy: false, editing: false, editingProjectId: null, projectDirty: false, drafts: new Map(), history: [], reviewSignature: '' };
  state.workflow = 'standard';
  const activeStatuses = new Set(['running', 'queued', 'starting', 'stopping', 'in_progress', 'pending']);
  const statusNames = { idle: '대기', queued: '준비 중', starting: '준비 중', pending: '준비 중', running: '진행 중', in_progress: '진행 중', stopping: '중단 중', completed: '완료', complete: '완료', succeeded: '완료', success: '완료', needs_changes: '실행 종료 · 수정 필요', needs_review: '실행 종료 · 확인 필요', interrupted: '실행 중단됨', failed: '오류', error: '오류', blocked: '진행 불가', stopped: '중단됨', cancelled: '중단됨', canceled: '중단됨' };
  const typeNames = { message: '응답', assistant: '응답', review: '검토', feedback: '검토', command: '실행', stdout: '실행 기록', stderr: '실행 기록', test: '검증', verification: '검증', verify: '검증', error: '오류', warning: '안내', status: '상태', info: '안내', result: '결과', output: '응답', progress: '진행', tool: '실행' };
  const safeTypes = new Set(['reasoning', 'thinking', 'analysis', 'chain_of_thought']);
  const phaseOrder = ['prepare', 'codex', 'verify', 'claude', 'complete'];
  const goalPhaseLabels = {
    proposal: 'GPT가 역할 분담을 제안합니다',
    response: 'Claude가 제안을 검토하고 역할을 조율합니다',
    agreement: 'GPT가 두 의견을 반영해 작업 계획을 정리합니다',
    execution: '정해진 순서에 따라 작업합니다',
    verify: '설정한 검증을 실행합니다',
    review: '두 모델이 결과를 검토합니다',
    revision: '검토 의견을 반영합니다',
    final: '결과를 정리하고 저장합니다',
  };
  const goalTaskStatuses = { pending: '대기', running: '진행 중', completed: '완료', failed: '실패', stopped: '중단' };
  const goalCallLabels = { proposal: '역할 제안', response: '역할 조율', agreement: '계획 확정', execution: '담당 작업', review: '결과 검토', revision: '보완 작업' };
  const modelPreferenceKey = 'ai-collaboration.model-settings.v1';
  const effortNames = {default:'모델 기본값',auto:'자동',none:'없음',minimal:'최소',low:'낮음',medium:'보통',high:'높음',xhigh:'매우 높음',max:'최대',ultra:'Ultra'};
  Object.assign(state, {modelOptions:null, modelSettings:null, modelOptionsLoading:false, modelOptionsError:'', modelPreferenceNotice:'', modelControlsSignature:''});
  const updateDraftKey = 'ai-collaboration.update-drafts.v1';
  const updateCheckInterval = 15 * 60 * 1000;
  const appUpdate = { version: '', bridgeRoot: '', info: null, checking: false, applying: false, serverUpdating: false, nextCheck: 0, message: '', restoredVersion: '' };

  function effortLabel(value) { return effortNames[value] || String(value || '미기록'); }
  function modelList(provider) { return state.modelOptions && state.modelOptions[provider] && Array.isArray(state.modelOptions[provider].models) ? state.modelOptions[provider].models : []; }
  function modelEfforts(model) { return Array.isArray(model && model.efforts) ? model.efforts.filter(value=>typeof value === 'string') : []; }
  function preferredModel(provider, id) { const models=modelList(provider);return models.find(model=>model.id===id) || models.find(model=>Array.isArray(model.aliases) && model.aliases.includes(id)); }
  function validModelChoice(provider, choice) { const model=modelList(provider).find(item=>item.id===choice?.model);return Boolean(model && modelEfforts(model).includes(choice.effort)); }
  function modelSettingsReady() { return Boolean(state.modelSettings && ['codex','claude'].every(provider=>state.modelOptions?.[provider]?.ready!==false && validModelChoice(provider,state.modelSettings[provider]))); }
  function modelLabel(provider, id) { return modelList(provider).find(model=>model.id===id)?.label || String(id || '미기록'); }
  function readModelPreferences() { try { const saved=JSON.parse(localStorage.getItem(modelPreferenceKey)||'null');return saved && typeof saved==='object' ? saved : {}; } catch (_) { return {}; } }
  function saveModelPreferences() { if(!modelSettingsReady())return;try {localStorage.setItem(modelPreferenceKey,JSON.stringify(state.modelSettings));}catch (_) { /* Restricted storage does not prevent one-run selection. */ } }
  function defaultModelChoice(provider, preferred) {
    const models=modelList(provider), defaults=state.modelOptions && state.modelOptions.defaults && state.modelOptions.defaults[provider];
    const model=preferredModel(provider,preferred?.model) || preferredModel(provider,defaults?.model) || models[0];
    if(!model)return null;
    const efforts=modelEfforts(model), effort=efforts.includes(preferred?.effort)?preferred.effort:efforts.includes(model.defaultEffort)?model.defaultEffort:efforts.includes(defaults?.effort)?defaults.effort:efforts.includes('medium')?'medium':efforts[0];
    return effort ? {model:model.id,effort} : null;
  }
  async function loadModelOptions(refresh=false) {
    if(state.modelOptionsLoading)return;
    state.modelOptionsLoading=true;state.modelOptionsError='';updateControls();
    try {
      const options=await api('/api/model-options'+(refresh===true?'?refresh=1':''));
      if(!options || !['codex','claude'].every(provider=>Array.isArray(options[provider]?.models)))throw new Error('모델 목록의 응답을 확인하지 못했습니다.');
      state.modelOptions=options;
      const previous=state.modelSettings || readModelPreferences();
      const migrated=['codex','claude'].filter(provider=>previous[provider] && preferredModel(provider,previous[provider].model)?.id!==previous[provider].model && preferredModel(provider,previous[provider].model));
      const changed=['codex','claude'].filter(provider=>previous[provider] && (!preferredModel(provider,previous[provider].model) || !modelEfforts(preferredModel(provider,previous[provider].model)).includes(previous[provider].effort)));
      state.modelSettings=Object.fromEntries(['codex','claude'].map(provider=>[provider,defaultModelChoice(provider,previous[provider])]));
      const notices=[];
      if(migrated.length)notices.push(migrated.map(provider=>provider==='codex'?'GPT':'Claude').join('·')+'의 저장된 별칭을 현재 확인한 모델 버전으로 고정했습니다.');
      if(changed.length)notices.push(changed.map(provider=>provider==='codex'?'GPT':'Claude').join('·')+'의 저장된 모델 또는 강도를 사용할 수 없어 기본 설정으로 변경했습니다. 실행 전 확인해주세요.');
      state.modelPreferenceNotice=notices.join(' ');
      if(!modelSettingsReady())throw new Error(['codex','claude'].map(provider=>options[provider].ready===false?options[provider].message:'').filter(Boolean).join(' ') || '선택할 수 있는 모델과 추론 강도를 확인하지 못했습니다. 설치와 연결 상태를 확인해주세요.');
      saveModelPreferences();state.modelControlsSignature='';
    } catch(error) {state.modelOptionsError=error.message;}
    finally {state.modelOptionsLoading=false;renderModelControls();updateControls();}
  }
  function renderModelControls() {
    const running=isActive(state.activeRun), frozen=running && state.activeRun.modelSettings, settings=frozen || state.modelSettings || {};
    const signature=JSON.stringify([state.modelOptions,settings,state.modelOptionsLoading,state.modelOptionsError,running]);
    if(signature!==state.modelControlsSignature) {
      state.modelControlsSignature=signature;
      for(const provider of ['codex','claude']) {
        const modelSelect=$(provider+'-model'), effortSelect=$(provider+'-effort'), models=modelList(provider), choice=settings[provider];
        const modelFragment=document.createDocumentFragment();
        for(const model of models) {const option=document.createElement('option');option.value=model.id;option.textContent=model.label || model.id;option.title=model.id;modelFragment.append(option);}
        if(choice?.model && !models.some(item=>item.id===choice.model)) {const option=document.createElement('option');option.value=choice.model;option.textContent=choice.model+' · 실행 설정';modelFragment.append(option);}
        if(!modelFragment.childNodes.length) {const option=document.createElement('option');option.value='';option.textContent=state.modelOptionsLoading?'불러오는 중…':'목록 확인 필요';modelFragment.append(option);}
        modelSelect.replaceChildren(modelFragment);modelSelect.value=choice?.model || '';
        const model=models.find(item=>item.id===choice?.model), efforts=modelEfforts(model), effortFragment=document.createDocumentFragment();
        modelSelect.title=[...new Set([model?.label,choice?.model,model?.description,state.modelOptions?.[provider]?.note].filter(Boolean))].join('\n');
        const values=choice?.effort && !efforts.includes(choice.effort)?[...efforts,choice.effort]:efforts;
        for(const effort of values) {const option=document.createElement('option');option.value=effort;option.textContent=effortLabel(effort);effortFragment.append(option);}
        if(!effortFragment.childNodes.length) {const option=document.createElement('option');option.value='';option.textContent='확인 필요';effortFragment.append(option);}
        effortSelect.replaceChildren(effortFragment);effortSelect.value=choice?.effort || '';
      }
    }
    const locked=running || state.requestBusy || state.projectBusy || !state.online || state.modelOptionsLoading;
    for(const provider of ['codex','claude']) {
      const efforts=modelEfforts(modelList(provider).find(model=>model.id===settings[provider]?.model)), fixedEffort=efforts.length===1 && efforts[0]==='default';
      $(provider+'-model').disabled=locked || !modelSettingsReady();
      $(provider+'-effort').disabled=locked || !modelSettingsReady() || fixedEffort;
      $(provider+'-effort').title=fixedEffort?'이 모델은 추론 강도를 따로 선택하지 않습니다.':'';
      const choice=settings[provider];
      $(provider+'-selection').textContent=choice?.model ? modelLabel(provider,choice.model) : provider==='codex'?'GPT':'Claude';
      $(provider+'-picker').querySelector('summary').title=choice?.effort ? effortLabel(choice.effort)+(locked?' · 실행 중 설정 고정':'') : '모델과 추론 강도 선택';
      $(provider+'-picker').dataset.locked=String(locked);
    }
    $('reload-models').hidden=false;$('reload-models').disabled=locked;
    $('model-settings-hint').textContent=state.modelOptionsError || (state.modelOptionsLoading?'모델 목록을 확인하고 있습니다.':running?'실행 중인 설정입니다. 다음 요청부터 변경할 수 있습니다.':state.modelPreferenceNotice || '선택한 모델과 강도가 두 AI의 작업에 적용됩니다. 강도가 높을수록 시간과 사용량이 늘 수 있습니다.');
    $('model-controls').dataset.state=state.modelOptionsError?'error':state.modelPreferenceNotice?'changed':running?'running':'ready';
    if(state.modelOptionsError)$('model-help').open=true;
    $('codex-speed').hidden=state.modelOptions?.speed?.codex!=='standard';$('codex-speed').title='GPT는 표준 속도로 실행을 요청합니다.';
  }
  function changeModelChoice(provider, field) {
    if(isActive(state.activeRun)||state.requestBusy||state.projectBusy||!state.modelOptions)return;
    const choice={...(state.modelSettings && state.modelSettings[provider] || {}),[field]:$(provider+'-'+field).value};
    const next=defaultModelChoice(provider,choice);if(!next)return;
    state.modelSettings={...state.modelSettings,[provider]:next};state.modelPreferenceNotice='';state.modelControlsSignature='';saveModelPreferences();renderModelControls();updateControls();
  }

  function statusOf(run) { return String(run && run.status || 'idle').toLowerCase(); }
  function isActive(run) { return activeStatuses.has(statusOf(run)); }
  function normalizedStatus(value) {
    const status = String(value || 'idle').toLowerCase();
    if (['complete', 'succeeded', 'success'].includes(status)) return 'completed';
    if (['in_progress', 'starting', 'pending'].includes(status)) return status === 'in_progress' ? 'running' : 'queued';
    if (status === 'error') return 'failed';
    if (['cancelled', 'canceled'].includes(status)) return 'stopped';
    return status;
  }
  function actorOf(event) {
    const actor = String(event.actor || '').toLowerCase();
    if (actor.includes('codex') || actor.includes('openai')) return 'codex';
    if (actor.includes('claude') || actor.includes('anthropic')) return 'claude';
    if (actor.includes('user')) return 'user';
    return 'system';
  }
  function actorLabel(actor) { return { codex: 'GPT (Codex)', claude: 'Claude', system: '진행 관리자', user: '요청' }[actor] || '진행 관리자'; }
  function typeOf(event) { return String(event.type || 'message').toLowerCase(); }
  function visibleEvents(run) { return (Array.isArray(run && run.events) ? run.events : []).filter(event => !safeTypes.has(typeOf(event))); }
  function timeLabel(value, full) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('ko-KR', full ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
  }
  function sameOriginUrl(value) {
    if (!value || typeof value !== 'string') return null;
    try { const url = new URL(value, location.href); return url.origin === location.origin && ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch (_) { return null; }
  }
  function inlineError(message) { $('form-error').textContent = message || ''; $('form-error').hidden = !message; }
  async function api(path, body, method, timeoutMs = path === '/api/diagnose' ? 90000 : path === '/api/pick' ? 195000 : 30000, externalSignal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if(externalSignal?.aborted)controller.abort();
    else externalSignal?.addEventListener('abort',abort,{once:true});
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(path, { method: method || (body === undefined ? 'GET' : 'POST'), headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: controller.signal });
      let data; try { data = await response.json(); } catch (_) { throw new Error('조박사의 응답을 읽을 수 없습니다.'); }
      if (!response.ok) throw Object.assign(new Error(data.message || data.error || `요청을 처리하지 못했습니다 (${response.status}).`), { status: response.status, memo: data.memo });
      return data;
    } catch (error) { if (error.name === 'AbortError') throw new Error('응답을 기다리는 시간이 길어졌습니다. 연결 상태를 다시 확인해주세요.'); throw error; }
    finally { clearTimeout(timeout); externalSignal?.removeEventListener('abort',abort); }
  }
  function updateInProgress() { return appUpdate.applying || appUpdate.serverUpdating; }
  function updateBlocker() {
    if (isActive(state.activeRun) || room.serverBusy) return '진행 중인 작업이 끝나면 업데이트할 수 있습니다.';
    if (state.projectBusy || state.requestBusy || state.diagnosing || state.loggingIn) return '현재 요청을 처리한 뒤 업데이트할 수 있습니다.';
    if (state.projectDirty) return '프로젝트 설정 변경을 저장하거나 취소한 뒤 업데이트하세요.';
    if (!state.online) return '조박사에 연결되면 업데이트할 수 있습니다.';
    return '';
  }
  function renderAppUpdate() {
    const info = appUpdate.info || {}, locked = updateInProgress();
    const status = locked ? 'applying' : appUpdate.checking ? 'checking' : info.status;
    const version = appUpdate.version || info.version;
    const release = typeof info.availableVersion === 'string' ? info.availableVersion : '';
    const statusText = {
      unconfigured: '업데이트 배포 주소가 아직 설정되지 않았습니다.',
      checking: '새 버전이 있는지 확인하고 있습니다.',
      current: appUpdate.restoredVersion === version ? `버전 ${version} 업데이트가 완료되었습니다.` : '최신 버전을 사용하고 있습니다.',
      available: release ? `새 버전 ${release}을 설치할 수 있습니다.` : '새 버전을 설치할 수 있습니다.',
      applying: '업데이트를 적용하고 앱을 다시 여는 중입니다.',
      error: info.message || '새 버전 정보를 가져오지 못했습니다. 다시 확인해 주세요.',
      failed: info.message || '업데이트를 완료하지 못했습니다. 실행 중인 버전을 확인해 주세요.',
    };
    const text = appUpdate.message || statusText[status] || '버전을 확인하고 있습니다.';
    const badge = status === 'available' ? '새 버전' : status === 'applying' ? '업데이트 중' : status === 'failed' ? '확인 필요' : '';
    const notes = status === 'available' && typeof info.notes === 'string' ? info.notes : '';
    const blocker = status === 'available' ? updateBlocker() : '';
    $('app-version').textContent = version ? `v${version}` : '버전 확인 중';
    $('app-update').dataset.state = status || 'idle';
    $('app-update-badge').textContent = badge;
    $('app-update-badge').hidden = !badge;
    $('app-update-message').textContent = text;
    $('app-update-notes').textContent = notes;
    $('app-update-notes').hidden = !notes;
    $('app-update-blocker').textContent = blocker;
    $('app-update-blocker').hidden = !blocker;
    $('app-update-check').textContent = appUpdate.checking ? '확인 중…' : '새 버전 확인';
    $('app-update-check').disabled = locked || appUpdate.checking || !state.online;
    $('app-update-apply').hidden = status !== 'available';
    $('app-update-apply').disabled = Boolean(blocker) || locked;
    if ($('app-update-announcement').textContent !== text) $('app-update-announcement').textContent = text;
    for (const id of ['workspace-surface', 'room-surface', 'app-sidebar']) $(id).inert = locked;
  }
  async function checkAppUpdate(automatic = false) {
    if (!state.online || updateInProgress() || appUpdate.checking) return;
    if (automatic && (document.hidden || Date.now() < appUpdate.nextCheck)) return;
    appUpdate.nextCheck = Date.now() + updateCheckInterval;
    appUpdate.checking = true;
    appUpdate.message = '';
    renderAppUpdate();
    try {
      const current = await api('/api/update');
      appUpdate.info = current;
      if (current.configured && current.status !== 'applying' && !(automatic && current.status === 'failed')) {
        appUpdate.info = await api('/api/update/check', {});
      }
    } catch (error) {
      appUpdate.info = { ...appUpdate.info, status: 'error', message: error.message };
      if (automatic) appUpdate.nextCheck = Date.now() + 60000;
    } finally {
      appUpdate.checking = false;
      renderAppUpdate();
    }
  }
  function saveUpdateDrafts(version) {
    draftForCurrent();
    sessionStorage.setItem(updateDraftKey, JSON.stringify({ version, mode: state.mode, projectId: state.selectedProjectId, selectedId: state.selectedId, drafts: [...state.drafts], workflow: state.workflow }));
  }
  function clearUpdateDrafts() {
    try { sessionStorage.removeItem(updateDraftKey); } catch (_) { /* Storage may be unavailable. */ }
  }
  function restoreUpdateDrafts() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(updateDraftKey) || 'null');
      clearUpdateDrafts();
      if (!draft || !Array.isArray(draft.drafts)) return;
      state.drafts = new Map(draft.drafts);
      if (draft.workflow === 'goal') state.workflow = 'goal';
      state.mode = draft.mode === 'project' ? 'project' : 'question';
      state.selectedProjectId = draft.projectId || null;
      state.selectedId = draft.selectedId || null;
      state.newConversation = !state.selectedId;
      appUpdate.restoredVersion = draft.version || '';
      restoreDraft();
    } catch (_) { /* A missing browser snapshot does not affect saved history. */ }
  }
  async function waitForAppUpdate(targetVersion, originalVersion, bridgeRoot, deadline) {
    while (Date.now() < deadline) {
      try {
        const status = await api('/api/status', undefined, undefined, 5000);
        if (status.application === 'ai-collaboration-gpt' && status.bridgeRoot === bridgeRoot && !status.updating) {
          if (status.appVersion === targetVersion) return 'complete';
          if (status.appVersion === originalVersion) {
            const info = await api('/api/update', undefined, undefined, 5000);
            if (info.status === 'failed') { appUpdate.info = info; return 'failed'; }
          }
        }
      } catch (_) { /* The local server can be offline briefly while restarting. */ }
      await new Promise(resolve => setTimeout(resolve, 1800));
    }
    return 'unknown';
  }
  async function applyAppUpdate() {
    const info = appUpdate.info;
    if (!info || info.status !== 'available' || !info.availableVersion || updateBlocker() || updateInProgress() || appUpdate.checking) return;
    let targetVersion = info.availableVersion;
    const originalVersion = appUpdate.version || info.version;
    const bridgeRoot = appUpdate.bridgeRoot;
    const deadline = Date.now() + 90000;
    try { saveUpdateDrafts(targetVersion); }
    catch (_) {
      appUpdate.message = '이 브라우저에서 작성 중인 내용을 보존할 수 없습니다. 브라우저의 사이트 저장소를 확인해 주세요.';
      renderAppUpdate();
      return;
    }
    appUpdate.applying = true;
    appUpdate.message = '';
    updateControls();
    let reloading = false;
    try {
      let response;
      try { response = await api('/api/update/apply', {}, undefined, 35000); }
      catch (error) { if (error.status) throw error; }
      if (response && response.availableVersion && response.availableVersion !== targetVersion) {
        targetVersion = response.availableVersion;
      }
      const result = await waitForAppUpdate(targetVersion, originalVersion, bridgeRoot, deadline);
      if (result === 'complete') {
        reloading = true;
        location.reload();
        return;
      }
      if (result === 'unknown') appUpdate.message = '업데이트 결과를 확인하지 못했습니다. 앱 연결 상태를 확인한 후 새 버전을 다시 확인해 주세요.';
    } catch (error) {
      appUpdate.info = { ...info, status: 'failed', message: error.message };
    } finally {
      if (!reloading) {
        clearUpdateDrafts();
        appUpdate.applying = false;
        updateControls();
        void refresh();
      }
    }
  }
  function setOnline(online) {
    state.online = online;
    $('server-state').textContent = !online && updateInProgress() ? '앱 다시 연결 중' : online ? '조박사 연결됨' : '연결 확인 중';
    $('server-state').dataset.connected = String(online);
    $('connection-error').hidden = online || updateInProgress();
    updateControls();
  }
  function renderTools(tools) {
    state.tools = tools || {};
    for (const name of ['codex', 'claude']) {
      const tool = state.tools[name] || {};
      let status = '확인 필요', connectionState = 'unknown';
      if (tool.available === false) { status = '설치 필요'; connectionState = 'missing'; }
      else if (tool.available === true && tool.authenticated === false) { status = '로그인 필요'; connectionState = 'unauthenticated'; }
      else if (tool.available === true && tool.authenticated === true) { status = '연결됨'; connectionState = 'ready'; }
      else if (state.diagnosing) status = '확인 중';
      $('connection-' + name).dataset.state = connectionState;
      $(name + '-status').textContent = status;
      $(name + '-message').textContent = tool.message || (connectionState === 'ready' ? '설치와 로그인 상태를 확인했습니다.' : '다시 확인을 눌러 설치와 로그인 상태를 확인해주세요.');
      $(name + '-version').textContent = tool.version ? `버전 ${tool.version}` : '';
      const identityReady = tool.available === true && tool.authenticated === true;
      const identityPending = tool.available === false ? '설치 후 확인' : tool.authenticated === false ? '로그인 후 확인' : '확인 불가';
      $(name + '-email').textContent = identityReady && typeof tool.email === 'string' && tool.email.trim() ? tool.email : identityPending;
      $(name + '-subscription').textContent = identityReady ? tool.subscriptionLabel || '확인 불가' : tool.authenticated === false && tool.available !== false ? '로그인 필요' : identityPending;
      $(name + '-usage').textContent = identityReady ? tool.usageLabel || '확인 불가' : identityPending;
      $(name + '-account').title = identityReady && tool.identitySource ? '확인 기준: ' + tool.identitySource : '';
    }
    const claude = state.tools.claude || {};
    $('claude-login').hidden = claude.available !== true || claude.authenticated === true;
    if (claude.available === true && claude.authenticated === false && !claude.message) $('claude-message').textContent = 'Claude 앱 로그인과 조박사가 쓰는 Claude Code 로그인은 별도입니다.';
    updateControls();
  }
  function toolsReady() { return ['codex', 'claude'].every(name => state.tools && state.tools[name] && state.tools[name].available === true && state.tools[name].authenticated === true); }
  function selectedProject() { return state.projects.find(project => project.id === state.selectedProjectId) || null; }
  function projectError(message) {
    if ($('clone-dialog').open) { cloneError(message); return; }
    if (!$('project-dialog').open) { if (room.view === 'room') roomError(message); else inlineError(message); }
    $('project-error').textContent = message || ''; $('project-error').hidden = !message;
  }
  function cloneError(message) { $('clone-error').textContent = message || ''; $('clone-error').hidden = !message; }
  function projectIsValid(project) { return Boolean(project && project.id && project.name && project.workDir); }
  function isQuestion(run) { return run ? run.mode === 'question' : state.mode === 'question'; }
  function isGoalRun(run) { return run?.mode === 'project' && run.workflow === 'goal'; }
  function isGoalComposer() { return state.mode === 'project' && state.workflow === 'goal'; }
  function draftKey() {
    if (state.mode === 'question') return 'question';
    return 'project:' + (state.selectedProjectId || '') + (isGoalComposer() ? ':goal' : '');
  }
  function draftForCurrent() { state.drafts.set(draftKey(), { task: $('task').value, rounds: $('rounds').value, readOnly: $('read-only').checked }); }
  function restoreDraft() {
    const draft = state.drafts.get(draftKey());
    $('task').value = draft ? draft.task : '';
    $('rounds').value = draft ? draft.rounds : state.mode === 'question' ? '1' : '2';
    $('read-only').checked = Boolean(draft && draft.readOnly);
    resizeComposer();
  }
  function renderMode() {
    const question = state.mode === 'question';
    document.body.dataset.mode = state.mode;
    $('method').value = room.view === 'room' ? 'chat' : question ? 'question' : state.workflow;
    $('project-section').hidden = question;
    $('project-rules-details').hidden = question;
    $('project-footer').hidden = question;
    $('request-project').textContent = question ? '일반 질문' : selectedProject() ? selectedProject().name : '프로젝트 선택';
    document.querySelector('.log-filter[data-filter="verify"]').textContent = question ? '진행 기록' : '검증 · 실행';
    $('privacy-note').textContent = question ? '입력한 질문은 두 모델의 답변과 검토에 사용됩니다.' : '작업 요청과 선택한 프로젝트 자료는 모델 실행에 사용됩니다.';
    $('result-title').textContent = question ? '최종 답변' : '결과 확인';
    $('result-empty-text').textContent = question ? '상호 검토가 끝나면 최종 답변이 여기에 표시됩니다.' : '작업이 끝나면 검토 내용과 설정한 결과 파일을 확인할 수 있습니다.';
    renderWorkflowControls();
  }
  function renderWorkflowControls() {
    const question = isQuestion();
    const activeProject = !question && isActive(state.activeRun) && state.activeRun.mode === 'project';
    const goal = activeProject ? isGoalRun(state.activeRun) : isGoalComposer();
    $('readonly-wrap').hidden = question || goal;
    $('rounds-row').hidden = goal;
    $('request-title').textContent = question ? '무엇이 궁금하세요?' : goal ? '프로젝트 목표' : '이번에 작업할 내용';
    $('task').placeholder = question ? '무엇이든 물어보세요' : goal ? '어떤 결과물을 만들까요?' : '이 프로젝트에서 어떤 작업을 할까요?';
    $('task-hint').textContent = question ? '질문과 원하는 답변 형식만 적어주세요. 작업 폴더나 원본 파일을 지정할 필요가 없습니다.' : goal ? '만들 결과물과 꼭 필요한 조건을 한 번에 알려주세요. 예: 로컬에서 실행되는 메모 앱을 만들고 저장·검색 기능을 넣어주세요.' : '선택한 작업 폴더와 이번 요청을 기준으로 작업합니다. 별도 원본과 공통 기준은 추가 설정에서 지정할 수 있습니다.';
    $('rounds-label').textContent = question ? '상호 검토 횟수' : '수정 · 검토 반복';
    const rounds = Number($('rounds').value) || 1;
    $('rounds-hint').textContent = question ? `${rounds}회: GPT 초안 → Claude 검토${rounds > 1 ? '와 GPT 반영 반복' : ''} → GPT 최종 답변 · ${rounds === 1 ? '총 3회 모델 실행' : `최대 ${2 * rounds + 1}회 모델 실행 · 검토 완료 시 조기 종료`}. 횟수를 늘리면 시간과 사용량이 늘어납니다.` : goal ? '두 모델이 계획을 협의하고, 정해진 순서대로 역할을 수행한 뒤 결과를 검토합니다.' : 'Codex 수정 → Claude 검토 → 피드백 반영 순서로 진행합니다.';
    $('welcome-title').textContent = question ? '무엇을 함께 해결해볼까요?' : goal ? '무엇을 만들어볼까요?' : '어떤 작업을 시작할까요?';
    $('welcome-hint').textContent = question ? '질문 하나를 두 AI가 함께 다듬습니다.' : goal ? '목표를 입력하면 두 AI가 역할을 정하고 결과물까지 이어서 작업합니다.' : '작업할 폴더를 연결하고 원하는 작업을 알려주세요.';
    $('composer-footnote').textContent = question ? '각 질문은 독립적으로 실행되며, 두 AI가 답변을 작성하고 검토합니다.' : goal ? 'GPT와 Claude가 역할을 정하고 이전 작업의 결과를 이어받습니다.' : 'GPT가 요청한 부분을 작업하고 Claude가 결과를 검토합니다.';
    renderComposerOptions(goal);
  }
  function switchMode(mode, force = false) {
    if (!['question', 'project'].includes(mode) || mode === state.mode) return;
    if (!force && (isActive(state.activeRun) || state.requestBusy || state.projectBusy)) return;
    draftForCurrent(); state.mode = mode; restoreDraft();
    state.selectedId = null; state.run = null; state.newConversation = true; state.eventsSignature = ''; state.resultSignature = ''; state.historySignature = '';
    inlineError(''); clearPreview(); renderMode(); renderProject(); renderHistory(state.history); renderRun(null); updateControls();
    if (!force && mode === 'project' && state.projectsLoaded && !state.projects.length && !state.editing && !isActive(state.activeRun)) showProjectEditor(null);
    if (!force && mode === 'question') $('task').focus({ preventScroll: true });
  }
  function useProject(id) {
    if (state.selectedProjectId === (id || null)) return;
    if (state.mode === 'project') draftForCurrent(); state.selectedProjectId = id || null;
    if (state.mode === 'question') return;
    restoreDraft();
    renderWorkflowControls();
    state.selectedId = null; state.newConversation = true; state.eventsSignature = ''; state.resultSignature = ''; state.historySignature = '';
    inlineError(''); clearPreview();
  }
  function renderProject() {
    const project = selectedProject();
    const signature = JSON.stringify([state.projects.map(item => [item.id, item.name]), state.selectedProjectId]);
    if (signature !== state.projectSignature) {
      state.projectSignature = signature;
      const fragment = document.createDocumentFragment();
      if (!state.projects.length) { const option = document.createElement('option'); option.value = ''; option.textContent = '프로젝트를 등록해주세요'; fragment.append(option); }
      else if (!project) { const option = document.createElement('option'); option.value = ''; option.textContent = '프로젝트를 선택해주세요'; fragment.append(option); }
      for (const item of state.projects) { const option = document.createElement('option'); option.value = item.id; option.textContent = item.name; fragment.append(option); }
      $('project-select').replaceChildren(fragment); $('project-select').value = state.selectedProjectId || '';
    }
    $('project-summary').hidden = !project;
    $('project-info').hidden = !project || state.editing;
    $('project-empty').hidden = Boolean(project);
    $('request-project').textContent = state.mode === 'question' ? '일반 질문' : project ? project.name : '프로젝트 선택'; $('request-project').title = state.mode === 'question' ? '' : project ? project.name : '';
    $('baseline-info').textContent = project ? `프로젝트: ${project.name}` : '프로젝트 선택 전';
    $('baseline-info').title = project ? project.sourcePath : '';
    setLink('baseline-preview', project && project.previewUrl);
    if (project) {
      $('summary-workdir').textContent = project.workDir; $('summary-source').textContent = project.sourceMode==='workdir'?'작업 폴더 기준':project.sourcePath || '작업 폴더 기준';
      const files = Array.isArray(project.rulesFiles) ? project.rulesFiles : [];
      $('summary-rules').textContent = files.length ? `${files.length}개 파일${project.instructions ? ' + 공통 작업 기준' : ''}` : project.instructions ? '입력한 공통 작업 기준' : '별도 기준 없음';
      $('summary-rules').title = files.join('\n');
      const configured = Boolean(project.verifyCommand && project.verifyCommand.command);
      $('summary-verification').textContent = configured ? '자동 검증 설정됨' : '검증 설정 없음'; $('summary-verification').dataset.state = configured ? 'configured' : 'idle';
      $('current-rules').textContent = [files.length ? `기준 파일\n${files.join('\n')}` : '', project.instructions ? `공통 작업 기준\n${project.instructions}` : ''].filter(Boolean).join('\n\n') || '추가 작업 기준이 없습니다. 이번 요청의 지시를 따릅니다.';
    } else $('current-rules').textContent = '프로젝트를 선택해주세요.';
    renderSidebarProjects(); updateProjectControls();
  }
  function updateProjectControls() {
    const running = isActive(state.activeRun), locked = running || state.projectBusy || state.requestBusy || !state.online;
    $('project-select').disabled = locked || !state.projects.length;
    $('project-new').disabled = $('room-project-add').disabled = $('room-clone').disabled = $('room-project-settings').disabled = locked;
    for (const field of $('clone-form').querySelectorAll('input, button')) field.disabled = locked;
    $('project-edit').disabled = locked || !selectedProject();
    for (const field of $('project-form').querySelectorAll('input, textarea, button')) field.disabled = locked;
    $('picker-cancel').disabled = !state.picking || state.pickerCancelling;
    $('picker-wait').hidden = !state.picking;
    $('project-status').textContent = running ? `「${state.activeRun.projectName || state.activeRun.projectSnapshot && state.activeRun.projectSnapshot.name || selectedProject() && selectedProject().name || '프로젝트'}」 작업 중 · 종료 후 프로젝트 변경 가능` : state.picking ? '경로 선택 중 · 창을 닫으면 입력을 계속할 수 있습니다.' : state.projectBusy ? '프로젝트 설정을 처리하고 있습니다…' : state.editing ? '설정 편집 중 · 창을 닫아도 입력 내용은 유지됩니다.' : selectedProject() ? '저장된 설정 · 아래 요청에 적용됩니다.' : '프로젝트를 등록하거나 선택해주세요.';
    $('project-dirty').hidden = !state.projectDirty;
    $('project-cancel').textContent = state.projectDirty ? '변경 취소' : '닫기';
    $('project-editor-hint').textContent = state.projectDirty ? '변경 취소를 누르면 입력한 설정 변경사항이 사라집니다. 작업 파일은 변경하지 않습니다.' : '저장한 뒤 파일 작업을 시작할 수 있습니다. 창을 닫아도 입력 내용은 유지됩니다.';
    $('sidebar-new-project').disabled = locked;
    for (const button of $('sidebar-project-list').querySelectorAll('button')) button.disabled = locked;
  }
  function showProjectEditor(project) {
    if (isActive(state.activeRun) || state.projectBusy) return;
    // A closed window keeps unsaved input, so it comes back before anything else is edited.
    if (state.editing && state.projectDirty) { $('project-dialog').showModal(); return; }
    state.editing = true; state.editingProjectId = project ? project.id : null; state.projectDirty = false; projectError('');
    const values = { name: project && project.name, workdir: project && project.workDir, source: project && project.sourceMode!=='workdir' && project.sourcePath, rules: project && Array.isArray(project.rulesFiles) && project.rulesFiles.join('\n'), instructions: project && project.instructions, 'build-command': project && project.buildCommand && project.buildCommand.command, 'build-args': project && project.buildCommand && project.buildCommand.args && project.buildCommand.args.join('\n'), 'verify-command': project && project.verifyCommand && project.verifyCommand.command, 'verify-args': project && project.verifyCommand && project.verifyCommand.args && project.verifyCommand.args.join('\n'), 'verify-report': project && project.verifyReport, output: project && project.outputPath };
    for (const [key, value] of Object.entries(values)) $('project-' + key).value = value || '';
    $('project-editor-title').textContent = project ? `${project.name} · 설정 수정` : '새 프로젝트 등록';
    $('project-delete').hidden = !project; $('project-delete').textContent = '등록 삭제'; $('project-delete').dataset.confirm = '';
    $('project-form').hidden = false;
    $('project-advanced').open = Boolean(project && (project.buildCommand || project.verifyCommand || project.verifyReport || project.outputPath));
    $('project-criteria').open=Boolean(project && (project.sourceMode!=='workdir' || project.rulesFiles?.length || project.instructions));
    $('project-dialog').showModal(); updateControls(); $('project-workdir').focus();
  }
  function closeProjectEditor() {
    state.editing = false;
    state.editingProjectId = null;
    state.projectDirty = false;
    state.pickerFallback = null;
    $('picker-fallback').hidden = true;
    $('project-form').hidden = true;
    if ($('project-dialog').open) $('project-dialog').close();
    projectError(''); updateControls(); renderProject();
  }
  function projectPayload() {
    const lines = id => $(id).value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const command = prefix => { const value = $('project-' + prefix + '-command').value.trim(); return value ? { command: value, args: lines('project-' + prefix + '-args') } : null; };
    const workDir=$('project-workdir').value.trim(), sourcePath=$('project-source').value.trim();
    const folderName=workDir.split(/[\\/]/).filter(Boolean).pop() || '';
    return { name: $('project-name').value.trim() || folderName, workDir, sourcePath, sourceMode:sourcePath?'explicit':'workdir', rulesFiles: lines('project-rules'), instructions: $('project-instructions').value.trim(), buildCommand: command('build'), verifyCommand: command('verify'), verifyReport: $('project-verify-report').value.trim(), outputPath: $('project-output').value.trim() };
  }
  async function loadProjects() {
    const response = await api('/api/projects');
    state.projects = Array.isArray(response.projects) ? response.projects : [];
    useProject(response.selectedProjectId); state.projectsLoaded = true; renderProject();
  }
  function applyPickedPaths(target,append,paths) {
    const previous=append?$(target).value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean):[];
    $(target).value=append?[...new Set([...previous,...paths])].join('\n'):paths[0];
    if(target==='project-workdir' && !$('project-name').value.trim())$('project-name').value=paths[0].split(/[\\/]/).filter(Boolean).pop() || '';
    if(target!=='clone-parent')state.projectDirty=true;
  }
  async function pickPath(kind,target,append) {
    if(state.projectBusy || isActive(state.activeRun))return;
    const request={kind,target,append,controller:new AbortController()};
    state.nativePicker=request;state.pickerFallback=request;
    state.projectBusy=true;state.picking=true;
    $('picker-fallback').hidden=true;
    $('picker-message').textContent='Windows 선택 창에서 경로를 고르세요.';
    projectError('');updateControls();
    try {
      const directory=kind==='folder'?$(target).value.trim():$('project-workdir').value.trim();
      const response=await api('/api/pick',{kind:kind==='source'?'file':kind,directory},undefined,195000,request.controller.signal);
      if(state.nativePicker!==request)return;
      const paths=(Array.isArray(response.paths)?response.paths:[response.path]).filter(value=>typeof value==='string' && value);
      if(paths.length)applyPickedPaths(target,append,paths);
    } catch(error) {
      if(state.nativePicker===request && !request.controller.signal.aborted) {
        projectError(error.message+' 경로를 직접 입력하거나 앱 안에서 찾을 수 있습니다.');
        $('picker-fallback').hidden=false;
      }
    } finally {
      if(state.nativePicker===request){state.nativePicker=null;state.picking=false;state.projectBusy=false;updateControls();}
    }
  }
  function openPathBrowser(kind, target, append) {
    if (state.projectBusy || isActive(state.activeRun)) return;
    state.projectBusy = true; state.picking = true; projectError('');
    $('picker-fallback').hidden=true;
    $('picker-message').textContent='앱 안에서 경로를 선택하고 있습니다.';
    state.pathBrowser = {kind,target,append,selected:[],current:'',parent:null,request:0,loading:false};
    $('path-browser-title').textContent = kind === 'folder' ? '폴더 선택' : kind === 'rules' ? '작업 기준 파일 선택' : '최신 원본 파일 선택';
    $('path-browser-entries').replaceChildren(); $('path-browser-selected').textContent = '';
    $('path-browser-select').textContent = kind === 'folder' ? '이 폴더 선택' : '파일 선택';
    updateControls(); $('path-browser').showModal();
    const initial = kind === 'folder' ? $(target).value.trim() : $('project-workdir').value.trim();
    browseDirectory(initial);
  }
  async function browseDirectory(directory) {
    const browser = state.pathBrowser; if (!browser) return;
    const request = ++browser.request; browser.loading = true; browser.current = ''; browser.parent = null;
    $('path-browser-select').disabled = true; $('path-browser-up').disabled = true;
    $('path-browser-message').textContent = '폴더 목록을 불러오는 중입니다…'; $('path-browser-entries').replaceChildren();
    try {
      const response = await api('/api/browse', {directory,kind:browser.kind});
      if (state.pathBrowser !== browser || browser.request !== request) return;
      browser.current = response.current; browser.parent = response.parent; browser.loading = false;
      $('path-browser-location').value = response.current || ''; $('path-browser-up').disabled = !response.parent;
      const roots = document.createDocumentFragment();
      for (const root of response.roots || []) {const button=document.createElement('button');button.type='button';button.className='button button-secondary';button.textContent=root.name;button.addEventListener('click',()=>browseDirectory(root.path));roots.append(button);} $('path-browser-roots').replaceChildren(roots);
      const entries = document.createDocumentFragment();
      for (const item of response.entries || []) {
        const button = document.createElement('button'); button.type='button';button.className='path-browser-entry';button.textContent=(item.directory?'▸  ':'▧  ')+item.name;
        if (item.directory) {button.setAttribute('aria-label',item.name+' 폴더 열기');button.addEventListener('click',()=>browseDirectory(item.path));}
        else {button.setAttribute('aria-pressed',String(browser.selected.includes(item.path)));button.addEventListener('click',()=>{browser.selected=browser.kind==='rules'?(browser.selected.includes(item.path)?browser.selected.filter(value=>value!==item.path):[...browser.selected,item.path]):[item.path];for(const other of $('path-browser-entries').querySelectorAll('button[data-path]'))other.setAttribute('aria-pressed',String(browser.selected.includes(other.dataset.path)));updatePathSelection();});button.dataset.path=item.path;}
        entries.append(button);
      }
      $('path-browser-entries').replaceChildren(entries);
      $('path-browser-message').textContent = response.truncated ? '목록 일부를 표시합니다. 경로를 직접 입력해 이동할 수도 있습니다.' : response.entries && response.entries.length ? '폴더를 눌러 이동하세요.' : '표시할 하위 항목이 없습니다.';
      updatePathSelection();
    } catch (error) {if(state.pathBrowser===browser&&browser.request===request){browser.loading=false;$('path-browser-message').textContent=error.message+' 취소 후 경로를 직접 입력할 수도 있습니다.';}}
  }
  function updatePathSelection() {const browser=state.pathBrowser;if(!browser)return;const paths=browser.kind==='folder'?[browser.current]:browser.selected;$('path-browser-selected').textContent=paths.filter(Boolean).join('\n');$('path-browser-select').disabled=browser.loading||!paths.filter(Boolean).length;}
  function closePathBrowser() {if($('path-browser').open)$('path-browser').close();state.pathBrowser=null;state.picking=false;state.projectBusy=false;updateControls();}
  $('picker-cancel').addEventListener('click',()=>{
    if(state.nativePicker){state.nativePicker.controller.abort();state.nativePicker=null;state.picking=false;state.projectBusy=false;updateControls();}
    else closePathBrowser();
  });
  $('picker-fallback').addEventListener('click',()=>{const request=state.pickerFallback;if(request)openPathBrowser(request.kind,request.target,request.append);});
  for(const id of ['path-browser-close','path-browser-cancel'])$(id).addEventListener('click',closePathBrowser);
  $('path-browser').addEventListener('cancel',event=>{event.preventDefault();closePathBrowser();});
  $('path-browser-form').addEventListener('submit',event=>{event.preventDefault();browseDirectory($('path-browser-location').value.trim());});
  $('path-browser-up').addEventListener('click',()=>{if(state.pathBrowser&&state.pathBrowser.parent)browseDirectory(state.pathBrowser.parent);});
  $('path-browser-select').addEventListener('click',()=>{const browser=state.pathBrowser;if(!browser||browser.loading)return;const paths=browser.kind==='folder'?[browser.current]:browser.selected;if(!paths.filter(Boolean).length)return;applyPickedPaths(browser.target,browser.append,paths);closePathBrowser();});
  function updateControls() {
    const running = isActive(state.activeRun);
    const goal = isGoalComposer();
    const readyProject = state.mode === 'question' || projectIsValid(selectedProject()) && !state.projectBusy;
    $('start').disabled = !state.online || !toolsReady() || !modelSettingsReady() || !readyProject || running || state.requestBusy || state.projectBusy || state.diagnosing;
    $('method').disabled = running || state.requestBusy || state.projectBusy || room.busy;
    $('stop').disabled = !state.online || !running || statusOf(state.activeRun) === 'stopping' || state.requestBusy;
    $('task').disabled = running || state.requestBusy;
    $('rounds').disabled = goal || running || state.requestBusy;
    $('read-only').disabled = goal || running || state.requestBusy;
    $('diagnose').disabled = state.diagnosing || state.requestBusy || running;
    $('claude-login').disabled = state.loggingIn || state.diagnosing || state.requestBusy || running || !state.online;
    $('claude-login').textContent = state.loggingIn ? '로그인 화면 여는 중…' : 'Claude 로그인 ↗';
    $('diagnose').lastChild.textContent = state.diagnosing ? '확인 중…' : '다시 확인';
    $('start-hint').textContent = running ? '진행 중인 요청이 끝나면 다음 요청을 시작할 수 있습니다.' : state.diagnosing ? '설치와 로그인 상태를 다시 확인하고 있습니다.' : !state.online ? '조박사 연결을 확인하고 있습니다.' : !modelSettingsReady() ? '위에서 두 AI의 모델 설정을 확인해주세요.' : !readyProject ? '프로젝트 설정을 저장하고 선택한 뒤 시작해주세요.' : !toolsReady() ? '두 도구가 모두 연결되면 협업을 시작할 수 있습니다.' : state.mode === 'question' ? '프로젝트 설정 없이 바로 질문할 수 있습니다.' : `「${selectedProject().name}」의 원본과 기준으로 작업합니다.`;
    const action = state.mode === 'question' ? '질문 보내기' : goal ? '목표 작업 시작' : '프로젝트 작업 시작';
    $('start').setAttribute('aria-label', action);
    $('start').title = `${action} (Enter)`;
    $('stop').hidden = !running;
    $('start').hidden = running;
    renderWorkflowControls();
    renderModelControls();
    updateProjectControls();
    renderAppUpdate();
    renderRoomControls();
  }
  function resizeComposer() {
    const task = $('task'); task.style.height = 'auto'; task.style.height = Math.min(180, Math.max(52, task.scrollHeight)) + 'px';
  }
  function renderComposerOptions(goal = isGoalComposer()) {
    $('composer-options-summary').textContent = state.mode === 'question' ? '답변 옵션 · 사용 안내' : goal ? '목표 작업 · 기준' : $('read-only').checked ? '읽기 전용 · 작업 옵션' : '작업 옵션 · 기준';
  }
  function setMobileSidebar(open) {
    document.body.classList.toggle('sidebar-open', open);
    $('sidebar-backdrop').hidden = !open;
    syncSidebarControls();
  }
  function syncSidebarControls() {
    const expanded = matchMedia('(max-width: 900px)').matches ? document.body.classList.contains('sidebar-open') : !document.body.classList.contains('sidebar-collapsed');
    for (const id of ['sidebar-toggle', 'sidebar-close']) $(id).setAttribute('aria-expanded', String(expanded));
    $('sidebar-toggle').setAttribute('aria-label', expanded ? '왼쪽 메뉴 접기' : '왼쪽 메뉴 열기');
  }
  function toggleSidebar() {
    if (matchMedia('(max-width: 900px)').matches) setMobileSidebar(!document.body.classList.contains('sidebar-open'));
    else { document.body.classList.toggle('sidebar-collapsed'); syncSidebarControls(); }
  }
  function closeMobileSidebar() { if (matchMedia('(max-width: 900px)').matches) setMobileSidebar(false); }
  function renderSidebarProjects() {
    const signature = JSON.stringify(state.projects.map(project => [project.id, project.name]));
    if (signature === state.sidebarProjectsSignature) return;
    state.sidebarProjectsSignature = signature;
    const fragment = document.createDocumentFragment();
    for (const project of state.projects) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'sidebar-project'; button.dataset.projectId = project.id; button.title = project.name;
      const icon = document.createElement('span'); icon.className = 'project-folder-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = '▱';
      const label = document.createElement('span'); label.className = 'sidebar-project-name'; label.textContent = project.name;
      button.append(icon, label); button.title = project.name + ' · 새 대화 시작'; button.addEventListener('click', () => { newRoom(); chooseRoomProject(project.id); }); fragment.append(button);
    }
    if (!state.projects.length) { const empty = document.createElement('p'); empty.className = 'muted empty-projects'; empty.textContent = '폴더를 연결하거나 Git 저장소를 받아 시작하세요.'; fragment.append(empty); }
    $('sidebar-project-list').replaceChildren(fragment);
  }
  async function selectProject(id) {
    if (!state.online || state.projectBusy || state.requestBusy || isActive(state.activeRun)) { $('project-select').value = state.selectedProjectId || ''; return; }
    if (!id || !state.projects.some(project => project.id === id)) return;
    if (id === state.selectedProjectId) { closeMobileSidebar(); return; }
    state.projectBusy = true; projectError(''); updateControls();
    try { await api('/api/projects/' + encodeURIComponent(id) + '/select', {}); useProject(id); renderProject(); renderHistory(state.history); renderRun(null); closeMobileSidebar(); }
    catch (error) { projectError(error.message); $('project-select').value = state.selectedProjectId || ''; }
    finally { state.projectBusy = false; updateControls(); await refresh(); }
  }
  function newQuestion() {
    if (isActive(state.activeRun) || state.requestBusy || state.projectBusy) return;
    $('task').value = ''; draftForCurrent(); resizeComposer();
    state.selectedId = null; state.newConversation = true; state.eventsSignature = ''; state.resultSignature = ''; state.historySignature = '';
    inlineError(''); clearPreview(); renderHistory(state.history); renderRun(null); closeMobileSidebar(); $('task').focus({ preventScroll: true });
  }
  function renderShell(run) {
    const question = String(run && run.task || '');
    $('run-question').hidden = !question; $('run-question-text').textContent = question;
    $('conversation-empty').hidden = Boolean(run);
    const result = run && run.result;
    const hasResult = Boolean(result && (result.answer || result.message || result.outputUrl || result.reportUrl || result.screenshots && result.screenshots.length));
    document.querySelector('.result-card').hidden = !run || isActive(run) && (isGoalRun(run) || !hasResult);
    const review = $('review-details'); review.hidden = !run;
    const status = normalizedStatus(statusOf(run)), active = isActive(run);
    const ready = Boolean(run && !active && hasResult);
    const infoHost=active?$('collaboration-info'):$('run-info-home');
    if($('run-info').parentElement!==infoHost)infoHost.append($('run-info'));
    const signature = JSON.stringify([run && (run.id || run.runId), active, ready, status]);
    if (signature !== state.reviewSignature) { review.open = false; $('run-info').open=false; $('storage-details').open=false; state.reviewSignature = signature; }
    $('review-summary-text').textContent = !run ? '검토 내역' : ready ? `${status === 'completed' ? '실행 완료' : '실행 종료'} · 대화와 검토 내역 보기` : active ? $('progress-title').textContent : `${statusNames[status] || '기록'} · 내역 보기`;
    renderCollaboration(run);
    renderGoalPlan(run);
  }
  function renderCollaboration(run) {
    const stage=$('collaboration-stage');
    stage.hidden=!run || !isActive(run);
    if(stage.hidden)return;
    if(state.collaborationRunId!==run.id){state.collaborationRunId=run.id;state.collaborationCollapsed=false;}
    const phase=phaseOf(run), question=isQuestion(run);
    $('collaboration-title').textContent=$('progress-title').textContent;
    $('collaboration-panels').hidden=Boolean(state.collaborationCollapsed);
    $('collaboration-toggle').textContent=state.collaborationCollapsed?'협업 펼치기':'접기';
    $('collaboration-toggle').setAttribute('aria-expanded',String(!state.collaborationCollapsed));
    $('goal-handoff').hidden = true;
    if (isGoalRun(run)) {
      renderGoalCollaboration(run);
      return;
    }
    const activeProvider=['codex','final'].includes(phase)?'codex':phase==='claude'?'claude':null;
    for(const provider of ['codex','claude']) {
      const active=provider===activeProvider;
      const finished=provider==='codex'?['claude','verify','complete'].includes(phase):['final','complete'].includes(phase);
      const panel=$('collaboration-'+provider);
      panel.classList.toggle('is-active',active);
      panel.classList.toggle('is-finished',finished);
      $('collaboration-'+provider+'-status').textContent=active?(provider==='claude'?'검토 중':phase==='final'?'최종 정리 중':'작업 중'):finished?'완료':'대기';
      const latest=visibleEvents(run).filter(event=>actorOf(event)===provider && ['message','review','result','output','success'].includes(typeOf(event)) && String(event.text||'').trim()).at(-1);
      const fallback=provider==='codex'?(active?(question?'답변 초안을 작성하고 있습니다.':'선택한 폴더에서 요청한 작업을 진행하고 있습니다.'):finished?'작업 결과를 Claude에게 전달했습니다.':'요청을 준비하고 있습니다.'):(active?'GPT의 결과에서 빠진 내용과 수정할 사항을 확인하고 있습니다.':finished?'검토 의견을 전달했습니다.':'GPT의 작업 결과를 기다리고 있습니다.');
      let detail=latest?String(latest.text):fallback;
      if(provider==='claude' && detail.trim().startsWith('{')) {
        try {const review=JSON.parse(detail);if(typeof review.summary==='string')detail=review.summary;}catch {}
      }
      $('collaboration-'+provider+'-detail').textContent=detail.slice(0,360);
    }
  }
  function goalProviderLabel(provider) { return { codex: 'GPT', claude: 'Claude' }[provider] || ''; }
  function goalTasks(run) { return Array.isArray(run?.goalPlan?.tasks) ? run.goalPlan.tasks : []; }
  function renderGoalCollaboration(run) {
    const tasks = goalTasks(run);
    const task = tasks.find(item => item.id === run.goalTaskId);
    const calls = Array.isArray(run.modelCalls) ? run.modelCalls : [];
    const activeCall = calls.findLast(call => call.status === 'running');
    const goalPhase = run.goalPhase;
    const planningProvider = { proposal: 'codex', response: 'claude', agreement: 'codex' }[goalPhase];
    const taskPhase = goalPhase === 'execution' || goalPhase === 'revision';
    const activeProvider = activeCall?.provider || (taskPhase ? task?.provider : planningProvider);
    const handoff = run.goalHandoff;
    const from = goalProviderLabel(handoff?.fromProvider), to = goalProviderLabel(handoff?.toProvider);
    if (goalPhase === 'execution' && handoff?.toTaskId === task?.id && from && to && from !== to && !state.collaborationCollapsed) {
      $('goal-handoff').textContent = `${from}의 작업 결과를 ${to}에게 전달했습니다.`;
      $('goal-handoff').hidden = false;
    }
    const events = visibleEvents(run);
    for (const provider of ['codex', 'claude']) {
      const active = provider === activeProvider && statusOf(run) !== 'stopping';
      const assigned = tasks.filter(item => item.provider === provider);
      const finished = assigned.length > 0 && assigned.every(item => item.status === 'completed');
      const panel = $('collaboration-' + provider);
      panel.classList.toggle('is-active', active);
      panel.classList.toggle('is-finished', !active && finished);
      $('collaboration-' + provider + '-status').textContent = active ? ({ proposal: '제안 중', response: '조율 중', agreement: '계획 정리 중', review: '결과 검토 중', revision: '보완 중' })[goalPhase] || '작업 중' : finished ? '담당 작업 완료' : '대기';
      const latest = events.findLast(event => actorOf(event) === provider && ['message', 'review', 'result', 'output', 'success'].includes(typeOf(event)) && String(event.text || '').trim() && (!activeCall || !active || !event.time || event.time >= activeCall.startedAt));
      let detail = latest ? String(latest.text) : '';
      if (detail.trim().startsWith('{')) {
        try { detail = String(JSON.parse(detail).summary || ''); } catch (_) { /* Partial model output may be text. */ }
      }
      const nextTask = assigned.find(item => item.status === 'pending');
      const fallback = active ? (taskPhase && task ? task.title : goalPhaseLabels[goalPhase]) : nextTask ? `다음 담당 작업 · ${nextTask.title}` : finished ? '역할 분담에 따른 작업을 마쳤습니다.' : '앞 단계의 결과를 기다리고 있습니다.';
      $('collaboration-' + provider + '-detail').textContent = String(detail || fallback || '작업을 준비하고 있습니다.').slice(0, 360);
    }
  }
  function renderGoalPlan(run) {
    const panel = $('goal-plan'), tasks = isGoalRun(run) ? goalTasks(run) : [];
    panel.hidden = !tasks.length;
    const active = isActive(run);
    const signature = JSON.stringify([run?.id, active, run?.goalTaskId, run?.goalPhase, run?.goalPlan]);
    if (signature === state.goalPlanSignature) return;
    state.goalPlanSignature = signature;
    if (!tasks.length) {
      panel.open = false;
      delete panel.dataset.runId;
      return;
    }
    if (panel.dataset.runId !== run.id) panel.open = active;
    if (!active && panel.dataset.wasActive === 'true') panel.open = false;
    panel.dataset.runId = run.id;
    panel.dataset.wasActive = String(active);
    $('goal-plan-summary').textContent = run.goalPlan.summary || '';
    const completed = tasks.filter(item => item.status === 'completed').length;
    $('goal-plan-progress').textContent = `${completed}/${tasks.length} 완료`;
    const list = document.createDocumentFragment();
    for (const item of tasks) {
      const row = document.createElement('li');
      const running = active && item.id === run.goalTaskId && (run.goalPhase === 'revision' || item.status === 'running');
      const status = running ? 'running' : !active && item.status === 'running' ? 'stopped' : item.status;
      row.dataset.status = status;
      const owner = document.createElement('span');
      owner.className = 'goal-task-owner';
      owner.dataset.provider = item.provider;
      owner.textContent = goalProviderLabel(item.provider);
      const title = document.createElement('strong');
      title.textContent = item.title;
      const label = document.createElement('span');
      label.className = 'goal-task-status';
      label.textContent = running && run.goalPhase === 'revision' ? '보완 중' : goalTaskStatuses[status] || '상태 확인 중';
      row.append(owner, title, label);
      list.append(row);
    }
    $('goal-plan-tasks').replaceChildren(list);
  }
  function phaseOf(run) {
    if (['completed', 'needs_review', 'needs_changes'].includes(normalizedStatus(statusOf(run)))) return 'complete';
    const phase = String(run && run.phase || '').toLowerCase();
    if (isQuestion(run)) {
      if (/^final|answer|synth/.test(phase)) return 'final';
      if (/claude|review/.test(phase)) return 'claude';
      if (/codex|draft/.test(phase)) return 'codex';
      if (/complete|finish/.test(phase)) return 'complete';
      return 'prepare';
    }
    if (/verify|test|check|검증|capture|build|package/.test(phase)) return 'verify';
    if (/claude|review|검토/.test(phase)) return 'claude';
    if (/codex|implement|edit|수정|feedback|반영/.test(phase)) return 'codex';
    if (/complete|finish|result|save|완료|저장/.test(phase)) return 'complete';
    return 'prepare';
  }
  function renderProgress(run) {
    if (isGoalRun(run)) {
      renderGoalProgress(run);
      return;
    }
    if (isQuestion(run)) {
      const status = normalizedStatus(statusOf(run)), phase = phaseOf(run);
      $('run-project').textContent = '일반 질문';
      $('run-status').textContent = statusNames[status] || '상태 확인 중'; $('run-status').dataset.status = status;
      $('progress-title').textContent = !run ? '질문 하나로 두 AI의 검토를 받아보세요' : status === 'completed' ? '최종 답변이 준비되었습니다' : ['failed', 'blocked'].includes(status) ? '질문 처리 중 확인이 필요합니다' : status === 'stopped' ? '요청을 중단했습니다' : status === 'stopping' ? '진행 중인 요청을 중단하고 있습니다' : { prepare: '질문을 준비하고 있습니다', codex: 'GPT가 답변 초안을 작성하고 있습니다', claude: 'Claude가 초안의 오류와 빠진 내용을 검토하고 있습니다', final: 'GPT가 검토를 반영해 최종 답변을 정리하고 있습니다', complete: '답변을 저장하고 있습니다' }[phase];
      $('run-task').textContent = run && run.task || 'GPT가 초안을 쓰고 Claude의 검토를 반영해 최종 답변을 정리합니다.';
      renderPhaseTrack([['prepare', '질문 준비'], ['codex', 'GPT 초안'], ['claude', 'Claude 검토'], ['final', 'GPT 최종 답변'], ['complete', '완료']], phase, run, false);
      $('round-label').textContent = run ? `상호 검토 ${Math.max(0, Number(run.round) || 0)} / ${Number(run.rounds) || 1}회 · ${phaseText(run.phase, true)}` : '기본 1회 · GPT → Claude → GPT · 총 3회 모델 실행';
      $('run-time').textContent = run ? timeLabel(run.startedAt || run.createdAt, true) : '';
      return;
    }
    renderPhaseTrack([['prepare', '작업 준비'], ['codex', run && run.readOnly ? 'Codex 점검' : 'Codex 수정'], ['verify', '설정된 검증'], ['claude', 'Claude 검토'], ['complete', '결과 저장']], phaseOf(run), run, false);
    $('run-project').textContent = run ? (run.projectName || run.projectSnapshot && run.projectSnapshot.name || '프로젝트 작업 기록') : selectedProject() ? selectedProject().name : 'CURRENT WORK';
    const writerLabel = document.querySelector('.phase-track li[data-phase="codex"] span:last-child');
    writerLabel.textContent = run && run.readOnly ? 'Codex 점검' : 'Codex 수정';
    const status = normalizedStatus(statusOf(run));
    $('run-status').textContent = statusNames[statusOf(run)] || statusNames[status] || '상태 확인 중';
    $('run-status').dataset.status = status;
    const phase = phaseOf(run), index = phaseOrder.indexOf(phase);
    const title = !run ? '요청을 기다리고 있습니다' : status === 'blocked' ? '진행을 위해 확인이 필요합니다' : status === 'needs_changes' ? '수정이 필요한 항목이 남아있습니다' : status === 'needs_review' ? 'AI 검토가 끝났습니다 · 검증 설정 없음' : status === 'failed' ? '작업 중 오류가 발생했습니다' : status === 'stopped' ? '작업을 중단했습니다' : status === 'stopping' ? '진행 중인 작업을 중단하고 있습니다' : status === 'completed' ? '협업 결과를 확인해주세요' : { prepare: '프로젝트 자료와 작업 환경을 준비합니다', codex: 'Codex가 요청한 내용을 수정하고 있습니다', claude: 'Claude가 수정 결과를 검토하고 있습니다', verify: '설정한 검증을 실행하고 있습니다', complete: '결과를 저장하고 있습니다' }[phase];
    $('progress-title').textContent = run && run.readOnly && phase === 'codex' && isActive(run) ? 'Codex가 현재 결과를 읽기 전용으로 점검하고 있습니다' : title;
    $('run-task').textContent = run && run.task || '선택한 프로젝트의 자료와 기준으로 두 모델이 작업합니다.';
    const verificationMissing = Boolean(run && (run.result && run.result.verificationConfigured === false || run.projectSnapshot && !run.projectSnapshot.verifyCommand));
    document.querySelector('.phase-track li[data-phase="verify"] span:last-child').textContent = verificationMissing ? '검증 설정 없음' : '설정된 검증';
    for (const item of document.querySelectorAll('.phase-track li')) {
      const itemIndex = phaseOrder.indexOf(item.dataset.phase);
      const skipped = verificationMissing && item.dataset.phase === 'verify';
      item.classList.toggle('is-skipped', skipped);
      item.classList.toggle('is-current', !skipped && Boolean(run) && itemIndex === index && !['failed', 'blocked', 'needs_changes', 'needs_review', 'stopped'].includes(status));
      item.classList.toggle('is-done', !skipped && Boolean(run) && (itemIndex < index || status === 'completed'));
    }
    const round = Number(run && run.round), rounds = Number(run && run.rounds);
    $('round-label').textContent = run ? `${rounds ? `수정 · 검토 ${Math.max(0, round || 0)} / ${rounds}회` : '작업 진행 기록'}${run.phase ? ` · ${phaseText(run.phase)}` : ''}` : '실제 실행 기록만 표시합니다';
    const firstEvent = visibleEvents(run)[0];
    $('run-time').textContent = run ? timeLabel(run.startedAt || run.createdAt || firstEvent && firstEvent.time, true) : '';
  }
  function renderGoalProgress(run) {
    const status = normalizedStatus(statusOf(run)), goalPhase = run.goalPhase;
    const tasks = goalTasks(run), task = tasks.find(item => item.id === run.goalTaskId);
    const phase = ({ execution: 'execution', verify: 'review', review: 'review', revision: 'review', final: 'complete' })[goalPhase] || 'prepare';
    const stage = ['completed', 'needs_review', 'needs_changes'].includes(status) ? 'complete' : phase;
    const title = {
      completed: '목표 작업을 완료했습니다',
      needs_review: '작업을 마쳤습니다 · 실행 검증 미확인',
      needs_changes: '보완이 필요한 항목이 남아 있습니다',
      blocked: '진행을 위해 확인이 필요합니다',
      failed: '목표 작업 중 오류가 발생했습니다',
      interrupted: '이전 작업이 중단되었습니다',
      stopped: '목표 작업을 중단했습니다',
      stopping: '목표 작업을 중단하고 있습니다',
    }[status];
    const taskLabel = task && ['execution', 'revision'].includes(goalPhase) ? `${goalProviderLabel(task.provider)} · ${task.title}` : '';
    $('run-project').textContent = run.projectName || run.projectSnapshot?.name || '프로젝트 작업 기록';
    $('run-status').textContent = statusNames[status] || '상태 확인 중';
    $('run-status').dataset.status = status;
    $('progress-title').textContent = title || taskLabel || goalPhaseLabels[goalPhase] || '목표 작업을 준비합니다';
    $('run-task').textContent = run.task || '';
    $('round-label').textContent = tasks.length ? `담당 작업 ${tasks.filter(item => item.status === 'completed').length} / ${tasks.length}` : '역할 분담 준비';
    $('run-time').textContent = timeLabel(run.startedAt || run.createdAt, true);
    renderPhaseTrack([['prepare', '역할 협의'], ['execution', '담당 작업'], ['review', '검토와 검증'], ['complete', '결과 저장']], stage, run, false);
  }
  function renderPhaseTrack(phases, phase, run, verificationMissing) {
    const fragment = document.createDocumentFragment(), index = phases.findIndex(item => item[0] === phase), status = normalizedStatus(statusOf(run));
    phases.forEach(([key, label], itemIndex) => {
      const item = document.createElement('li'); item.dataset.phase = key;
      const skipped = verificationMissing && key === 'verify';
      item.classList.toggle('is-skipped', skipped);
      item.classList.toggle('is-current', !skipped && Boolean(run) && itemIndex === index && !['failed', 'blocked', 'needs_changes', 'needs_review', 'stopped'].includes(status));
      item.classList.toggle('is-done', !skipped && Boolean(run) && (itemIndex < index || status === 'completed'));
      const number = document.createElement('span'); number.className = 'phase-number'; number.textContent = String(itemIndex + 1);
      const text = document.createElement('span'); text.textContent = label; item.append(number, text); fragment.append(item);
    });
    const track = document.querySelector('.phase-track');
    track.dataset.workflow = isGoalRun(run) ? 'goal' : 'standard';
    track.replaceChildren(fragment);
  }
  function phaseText(value, question = false) {
    const translated = { prepare: '작업 준비', planning: '작업 준비', plan: '작업 준비', codex: 'Codex 수정', implement: 'Codex 수정', claude: 'Claude 검토', review: 'Claude 검토', verify: '설정된 검증', verification: '설정된 검증', build: '결과 파일 생성', package: '결과 파일 생성', complete: '결과 저장', completed: '결과 저장', needs_review: '검증 설정 없음', blocked: '확인 필요', stopped: '중단' };
    if (question) Object.assign(translated, { prepare: '질문 준비', planning: '질문 준비', plan: '질문 준비', codex: 'GPT 초안', final: 'GPT 최종 답변', complete: '완료' });
    return translated[String(value).toLowerCase()] || String(value);
  }
  function matchesFilter(event) {
    if (state.filter === 'all') return true;
    if (state.filter === 'verify') return !['codex', 'claude'].includes(actorOf(event)) || ['command', 'stdout', 'stderr', 'test', 'verify', 'verification', 'tool'].includes(typeOf(event));
    return actorOf(event) === state.filter;
  }
  function createEvent(event) {
    const article = document.createElement('article'); article.className = 'event'; article.dataset.actor = actorOf(event); article.dataset.type = typeOf(event);
    const header = document.createElement('div'); header.className = 'event-header';
    const actor = document.createElement('span'); actor.className = 'actor-label'; actor.textContent = actorLabel(actorOf(event)); header.append(actor);
    const type = document.createElement('span'); type.className = 'event-kind'; type.textContent = typeNames[typeOf(event)] || '기록'; header.append(type);
    const time = document.createElement('time'); time.textContent = timeLabel(event.time); const parsed = new Date(event.time); if (!Number.isNaN(parsed.getTime())) time.dateTime = parsed.toISOString(); header.append(time); article.append(header);
    const text = String(event.text || '');
    if (['command', 'stdout', 'stderr', 'tool'].includes(typeOf(event))) {
      const details = document.createElement('details'); details.className = 'event-details';
      const summary = document.createElement('summary'); summary.textContent = text.split('\n').find(line => line.trim())?.slice(0, 140) || '실행 기록 보기';
      const pre = document.createElement('pre'); pre.className = 'event-text'; pre.textContent = text; details.append(summary, pre); article.append(details);
    } else { const pre = document.createElement('div'); pre.className = 'event-text'; pre.textContent = text; article.append(pre); }
    return article;
  }
  function renderEvents(run, force) {
    const allEvents = visibleEvents(run), events = allEvents.filter(matchesFilter);
    $('event-count').textContent = String(allEvents.length);
    const signature = `${run && run.id}|${state.filter}|${events.map(event => `${event.id}|${event.text}`).join('\u001e')}`;
    if (!force && signature === state.eventsSignature) return;
    state.eventsSignature = signature;
    const log = $('activity-log'); const previousScroll = log.scrollTop; const oldNodes = new Map(Array.from(log.querySelectorAll('[data-event-key]')).map(node => [node.dataset.eventKey, node]));
    const fragment = document.createDocumentFragment();
    if (events.length) events.forEach((event, index) => { const key = `${run && run.id}:${event.id ?? index}`; const existing = oldNodes.get(key); const element = existing && existing.dataset.text === String(event.text || '') ? existing : createEvent(event); element.dataset.eventKey = key; element.dataset.text = String(event.text || ''); fragment.append(element); });
    else { const empty = document.createElement('div'); empty.className = 'log-empty'; const heading = document.createElement('h3'); heading.textContent = run ? '표시할 기록을 기다리고 있습니다' : '두 모델이 주고받는 내용을 확인하세요'; const body = document.createElement('p'); body.textContent = run ? '기록이 도착하면 여기에 표시됩니다.' : isQuestion(run) ? 'GPT 초안, Claude 검토, 최종 답변이 순서대로 표시됩니다. 실행 전에는 예시 대화를 만들지 않습니다.' : '수정 내용, 검토 의견, 검증 결과가 순서대로 표시됩니다. 실행 전에는 예시 대화를 만들지 않습니다.'; empty.append(heading, body); fragment.append(empty); }
    log.replaceChildren(fragment);
    if ($('follow').checked) log.scrollTop = log.scrollHeight; else log.scrollTop = previousScroll;
  }
  function setLink(id, value) { const element = $(id), url = sameOriginUrl(value); element.hidden = !url; if (url) element.href = url; else element.removeAttribute('href'); return url; }
  function clearPreview() { $('preview-container').hidden = true; $('preview').removeAttribute('src'); $('preview-loading').hidden = true; $('load-preview').disabled = false; }
  function appendAnswerInline(parent, source) {
    const tokens = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((<[^>\n]+>|[^\s)]+)\)|\*([^*\n]+)\*/g;
    let match, offset = 0;
    while ((match = tokens.exec(source))) {
      parent.append(document.createTextNode(source.slice(offset, match.index)));
      let node;
      if (match[1] !== undefined) { node = document.createElement('code'); node.textContent = match[1]; }
      else if (match[2] !== undefined) { node = document.createElement('strong'); appendAnswerInline(node, match[2]); }
      else if (match[3] !== undefined) {
        let url, local = false;
        const target = match[4].replace(/^<|>$/g, '');
        try { const parsed = new URL(target); if (['http:', 'https:'].includes(parsed.protocol)) url = parsed.href; } catch (_) { /* Local links require an explicit artifact allowlist. */ }
        if (!url) {
          const normalize = value => String(value || '').replace(/^file:\/\/\//i, '').replace(/\\/g,'/').toLowerCase();
          const artifacts = state.run && state.run.result && state.run.result.artifacts || [];
          const artifact = artifacts.find(item => normalize(item.path) === normalize(target));
          if (artifact) { url = sameOriginUrl(artifact.url); local = Boolean(url); }
        }
        if (url) { node = document.createElement('a'); node.href = url; if (local) node.download = ''; else {node.target = '_blank'; node.rel = 'noopener noreferrer';} node.textContent = match[3]; }
        else { node = document.createTextNode(match[3] + ' (' + target + ')'); }
      } else { node = document.createElement('em'); node.textContent = match[5]; }
      parent.append(node); offset = tokens.lastIndex;
    }
    parent.append(document.createTextNode(source.slice(offset)));
  }
  function renderAnswer(answer, target = $('final-answer')) {
    const fragment = document.createDocumentFragment(), lines = String(answer || '').replace(/\r\n?/g, '\n').split('\n');
    const isTableDivider = line => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line || '');
    const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s]*)/);
      if (fence) {
        const code = [], marker = fence[1][0], length = fence[1].length; index++;
        while (index < lines.length && !new RegExp('^\\s*' + marker + '{' + length + ',}\\s*$').test(lines[index])) code.push(lines[index++]);
        if (index < lines.length) index++;
        const pre = document.createElement('pre'), content = document.createElement('code'); content.textContent = code.join('\n');
        if (fence[2]) content.dataset.language = fence[2].slice(0, 40); pre.append(content); fragment.append(pre); continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (heading) { const node = document.createElement('h' + Math.min(6, heading[1].length + 1)); appendAnswerInline(node, heading[2]); fragment.append(node); index++; continue; }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { fragment.append(document.createElement('hr')); index++; continue; }
      if (line.includes('|') && isTableDivider(lines[index + 1])) {
        const wrap = document.createElement('div'); wrap.className = 'answer-table';
        const table = document.createElement('table'), head = document.createElement('thead'), row = document.createElement('tr'), titles = cells(line);
        for (const title of titles) { const cell = document.createElement('th'); cell.scope = 'col'; appendAnswerInline(cell, title); row.append(cell); }
        head.append(row); table.append(head); index += 2;
        const body = document.createElement('tbody');
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          const row = document.createElement('tr'), values = cells(lines[index++]);
          for (let cellIndex = 0; cellIndex < titles.length; cellIndex++) { const cell = document.createElement('td'); appendAnswerInline(cell, values[cellIndex] || ''); row.append(cell); } body.append(row);
        }
        table.append(body); wrap.append(table); fragment.append(wrap); continue;
      }
      const list = line.match(/^\s*([-+*]|\d+[.)])\s+(.+)$/);
      if (list) {
        const ordered = /^\d/.test(list[1]), node = document.createElement(ordered ? 'ol' : 'ul');
        if (ordered) node.start = Number.parseInt(list[1], 10) || 1;
        while (index < lines.length) { const item = lines[index].match(/^\s*([-+*]|\d+[.)])\s+(.+)$/); if (!item || /^\d/.test(item[1]) !== ordered) break; const li = document.createElement('li'); appendAnswerInline(li, item[2]); node.append(li); index++; }
        fragment.append(node); continue;
      }
      if (/^\s*>\s?/.test(line)) { const node = document.createElement('blockquote'); appendAnswerInline(node, line.replace(/^\s*>\s?/, '')); fragment.append(node); index++; continue; }
      const paragraph = document.createElement('p');
      appendAnswerInline(paragraph, line); index++;
      while (index < lines.length && lines[index].trim() && !/^\s*(?:#{1,6}\s|`{3,}|~{3,}|[-+*]\s|\d+[.)]\s|>)/.test(lines[index]) && !(lines[index].includes('|') && isTableDivider(lines[index + 1]))) { paragraph.append(document.createElement('br')); appendAnswerInline(paragraph, lines[index++]); }
      fragment.append(paragraph);
    }
    target.replaceChildren(fragment);
  }
  function renderResult(run) {
    const result = run && run.result;
    const question = isQuestion(run);
    const goal = isGoalRun(run), status = normalizedStatus(statusOf(run));
    const signature = JSON.stringify([state.mode, run && run.id, result || null, run && run.modelSettings, run && run.usage, run && run.modelCalls, run && run.finishedAt, status, goal ? run.changedFiles : null]);
    if (signature === state.resultSignature) return;
    state.resultSignature = signature;
    clearPreview();
    const unfinished = goal && ['failed', 'blocked', 'stopped', 'interrupted', 'needs_changes'].includes(status);
    $('result-title').textContent = question ? '최종 답변' : unfinished ? '작업 결과 · 확인 필요' : goal ? '목표 작업 결과' : '최종 작업 결과';
    $('result-empty-text').textContent = question ? '상호 검토가 끝나면 최종 답변이 여기에 표시됩니다.' : '작업이 끝나면 검토 내용과 설정한 결과 파일을 확인할 수 있습니다.';
    $('final-answer').hidden = !result || !result.answer;
    $('answer-actions').hidden = !result || !result.answer;
    renderAnswer(result ? String(result.answer || '') : '');
    renderCompletion(run);
    renderRunModelSettings(run);
    renderUsage(run);
    renderFiles(run);
    $('copy-status').textContent = '';
    $('result-message').hidden=false;
    const hasResult = Boolean(result && (result.answer || result.message || result.outputUrl || result.reportUrl || result.screenshots && result.screenshots.length));
    $('result-empty').hidden = hasResult;
    $('result-content').hidden = !hasResult;
    if (question) {
      const completed = status === 'completed' && result && result.reviewed === true;
      const badge = $('verified-badge'); badge.dataset.state = completed ? 'passed' : ['failed', 'blocked'].includes(status) ? 'failed' : 'idle';
      badge.textContent = completed ? '상호 검토 완료' : isActive(run) ? '답변 진행 중' : status === 'stopped' ? '중단됨' : ['failed', 'blocked'].includes(status) ? '답변 미완료' : '실행 대기';
      const message=result ? String(result.message || '') : '';
      $('result-message').textContent=message;
      $('result-message').hidden=completed && message.trim()==='상호 검토 완료';
      for (const id of ['download-result', 'open-report', 'open-result']) setLink(id, null);
      $('load-preview').hidden = true; $('preview-hint').hidden = true; $('screenshots').replaceChildren();
      return;
    }
    const incomplete = status === 'needs_changes';
    const noVerification = Boolean(result && (result.verificationConfigured === false || result.verificationScope === 'not_configured'));
    const badge = $('verified-badge'); badge.dataset.state = !unfinished && !incomplete && !noVerification && result && result.verified === true ? 'passed' : unfinished || incomplete || !noVerification && result && result.verified === false ? 'failed' : 'idle'; badge.textContent = incomplete ? '수정 필요' : unfinished ? '작업 미완료' : noVerification ? '실행 검증 미확인' : result && result.verified === true ? '설정된 검증 통과' : result && result.verified === false ? '검증 미완료' : isActive(run) ? '작업 진행 중' : run ? '결과 대기' : '실행 대기';
    $('download-label').textContent = incomplete || result && result.verified === false ? '검토용 결과 저장' : '결과 파일 저장';
    if (!hasResult) { $('screenshots').replaceChildren(); return; }
    $('result-message').textContent = result.message || '';
    const outputUrl = setLink('download-result', result.outputUrl); setLink('open-report', result.reportUrl);
    const previewableImage = Boolean(outputUrl && /\.(png|jpe?g|gif|webp|bmp)(?:\?|$)/i.test(outputUrl));
    setLink('open-result', previewableImage ? result.outputUrl : null);
    $('load-preview').hidden = !previewableImage; $('preview-hint').hidden = !outputUrl;
    $('preview-hint').textContent = previewableImage ? '이미지 미리보기를 누를 때 불러옵니다.' : '결과 파일을 내려받아 원래 프로그램에서 열어주세요. HTML은 저장한 파일을 브라우저로 열면 됩니다.';
    const fragment = document.createDocumentFragment();
    for (const screenshot of Array.isArray(result.screenshots) ? result.screenshots : []) {
      const url = sameOriginUrl(screenshot.url); if (!url) continue;
      const link = document.createElement('a'); link.className = 'screenshot-card'; link.href = url; link.target = '_blank'; link.rel = 'noopener';
      const img = document.createElement('img'); img.className = 'screenshot-image'; img.src = url; img.alt = String(screenshot.label || '검증 화면'); img.loading = 'lazy'; img.decoding = 'async';
      const label = document.createElement('span'); label.className = 'screenshot-label'; const text = document.createElement('span'); text.textContent = String(screenshot.label || '검증 화면'); const icon = document.createElement('span'); icon.textContent = '↗'; icon.setAttribute('aria-hidden', 'true'); label.append(text, icon); link.append(img, label); fragment.append(link);
    }
    $('screenshots').replaceChildren(fragment);
  }
  function renderCompletion(run) {
    const notice = $('completion-notice'), status = normalizedStatus(statusOf(run));
    notice.hidden = !run; notice.dataset.state = isActive(run) ? 'running' : status === 'completed' ? 'completed' : 'attention';
    const title = isActive(run) ? '작업 중입니다' : ({completed:'이번 실행이 완료되었습니다', needs_review:'이번 실행은 끝났습니다 · 확인할 사항이 있습니다', needs_changes:'이번 실행은 끝났습니다 · 수정할 사항이 남았습니다', failed:'오류로 실행이 종료되었습니다', stopped:'실행을 중단했습니다', interrupted:'이전 실행이 중단되었습니다'})[status] || '실행 상태를 확인해주세요';
    $('completion-title').textContent = title;
    const end = run && run.finishedAt ? timeLabel(run.finishedAt, true) + ' 종료' : '';
    const compact=isQuestion(run) && status==='completed';
    notice.dataset.compact=String(compact);
    $('completion-title').hidden=compact;
    if(compact){$('completion-detail').textContent=end;notice.hidden=!end;return;}
    const detail = isActive(run) ? '아래 사용량은 모델 응답이 도착할 때 갱신됩니다.' : status === 'needs_changes' ? '자동 작업은 더 진행되지 않습니다. 아래 최종 답변과 남은 검토 항목을 확인해주세요.' : status === 'needs_review' ? 'AI 검토가 끝났으며 자동 실행 검증은 하지 않았습니다. 결과를 확인한 뒤 다음 작업을 요청할 수 있습니다.' : status === 'completed' ? (isQuestion(run) ? '최종 답변을 아래에서 확인하세요.' : '결과와 파일 위치를 아래에서 확인하세요.') : '아래 종료 사유와 작업 기록을 확인해주세요.';
    $('completion-detail').textContent = [end, detail].filter(Boolean).join(' · ');
  }
  function tokenNumber(value) { return Number.isFinite(value) && value >= 0 ? Math.floor(value).toLocaleString('ko-KR') : '미보고'; }
  function renderRunModelSettings(run) {
    $('run-model-settings').hidden=!run;
    const settings=run && run.modelSettings;
    if(!settings) {$('run-model-settings-text').textContent='이전 기록 · 모델 설정 미기록';return;}
    $('run-model-settings-text').textContent=['codex','claude'].map(provider=>{
      const choice=settings[provider];return `${provider==='codex'?'GPT':'Claude'}: ${choice?.model || '모델 미기록'} · ${choice?.effort ? effortLabel(choice.effort) : '강도 미기록'}`;
    }).join(' / ')+' · 실행 시작 시 선택한 설정';
  }
  function renderUsage(run) {
    $('run-usage').hidden = !run;
    const usage = run && run.usage || {}, calls = Array.isArray(run && run.modelCalls) ? run.modelCalls : [];
    const reported = usage.availability === 'reported' || usage.availability === 'partial';
    $('usage-total').textContent = reported ? `${tokenNumber(usage.totalTokens)} 토큰${usage.availability === 'partial' ? ' · 일부 응답 기준' : ''}` : isActive(run) ? '응답 대기 중' : calls.length ? '모델 사용량 미보고' : '이전 실행 사용량 미기록';
    const count = Number.isInteger(usage.callCount) ? usage.callCount : calls.length;
    $('usage-note').textContent = reported ? `모델 호출 ${count}회 · 입력 ${tokenNumber(usage.inputTokens)} / 출력 ${tokenNumber(usage.outputTokens)} · 캐시 읽기 ${tokenNumber(usage.cachedInputTokens)} / 생성 ${tokenNumber(usage.cacheCreationInputTokens)} (입력에 포함). CLI가 보고한 실제 사용량이며 구독 잔여량·청구 금액과는 다릅니다.` : calls.length ? `모델 호출 ${count}회 · 아직 사용량을 보고하지 않은 응답은 합계에 포함되지 않습니다.` : isActive(run) ? '모델 호출을 준비하고 있습니다. 사용량은 각 모델의 응답이 끝나면 갱신됩니다.' : '이 실행은 사용량 저장 기능을 적용하기 전 기록입니다. 응답 기록은 남아 있지만 정확한 토큰 수와 청구 금액은 확인할 수 없습니다.';
    $('usage-details').hidden = !calls.length;
    const fragment = document.createDocumentFragment();
    for (const call of calls) {
      const row = document.createElement('div'); row.className = 'usage-call';
      const label = document.createElement('span');
      const phase = goalCallLabels[call.goalPhase] || phaseText(call.phase, isQuestion(run));
      label.textContent = `${call.provider === 'codex' ? 'GPT' : 'Claude'} · ${phase} · ${call.status === 'running' ? '실행 중' : call.status === 'failed' ? '오류' : call.status === 'stopped' ? '중단' : '종료'}`;
      const value = document.createElement('span'); value.textContent = call.usage ? `${tokenNumber(call.usage.totalTokens)} 토큰 (입력 ${tokenNumber(call.usage.inputTokens)} / 출력 ${tokenNumber(call.usage.outputTokens)})` : '사용량 미보고';
      const settings=document.createElement('p');settings.className='usage-call-settings';
      const requested=call.requestedModel ? `선택 ${call.requestedModel}${call.requestedEffort ? ' · '+effortLabel(call.requestedEffort) : ''}` : '선택한 모델 설정 미기록';
      const actualModels=Array.isArray(call.actualModels)?call.actualModels.filter(value=>typeof value==='string'):[];
      const actual=actualModels.length?actualModels.join(', '):typeof call.actualModel==='string'?call.actualModel:'';
      settings.textContent=requested+' / '+(actual?`모델 응답 ${actual}${call.actualEffort ? ' · '+effortLabel(call.actualEffort) : ' · 강도 미보고'}`:call.status==='running'?'실제 모델 응답 대기':'실제 모델명 미보고');
      row.append(label,value,settings); fragment.append(row);
    }
    $('usage-calls').replaceChildren(fragment);
  }
  function renderFiles(run) {
    const result = run && run.result || {}, artifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
    const workDir = result.workDir || (isGoalRun(run) ? run.projectSnapshot?.workDir : '');
    const files = isGoalRun(run) && !isActive(run) ? goalChangedFiles(run, workDir, artifacts) : [];
    $('result-files').hidden = !(result.answerPath || workDir || result.recordPath || artifacts.length || files.length);
    $('result-path').textContent = workDir ? '작업 폴더: ' + workDir : result.answerPath ? '답변 저장: ' + result.answerPath : '';
    $('record-path').textContent = result.recordPath ? '실행 기록: ' + result.recordPath : '';
    const fragment = document.createDocumentFragment(), paths = document.createDocumentFragment();
    const rows = [...(result.answerUrl ? [{name:'최종 답변 (.md)',path:result.answerPath,url:result.answerUrl,kind:'answer'}] : []), ...artifacts, ...files];
    for (const artifact of rows) {
      const suffix = { referenced_existing: ' · 참고 파일', goal_changed: ' · 변경 경로' }[artifact.kind] || '';
      const label = String(artifact.name || '결과 파일') + suffix;
      const row = document.createElement('div'); row.className = 'artifact-row';
      const name = document.createElement('strong');name.textContent=label;row.append(name);
      const url = sameOriginUrl(artifact.url);
      if (url) { const link = document.createElement('a'); link.href = url; link.download = ''; link.className = 'button button-secondary'; link.textContent = '다운로드'; row.append(link); }
      if (files.length && artifact.kind === 'goal_changed') {
        const copy = document.createElement('button');
        copy.type = 'button'; copy.className = 'button button-secondary'; copy.textContent = '경로 복사';
        copy.addEventListener('click', () => copyFilePath(copy, artifact.path));
        row.append(copy);
      }
      if(artifact.kind!=='answer')fragment.append(row);
      const locationRow=document.createElement('div');locationRow.className='artifact-location';
      const locationName=document.createElement('strong');locationName.textContent=label;
      const locationPath=document.createElement('p');locationPath.className='result-path';locationPath.textContent=String(artifact.path || '');
      locationRow.append(locationName,locationPath);
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'button button-secondary'; copy.textContent = '경로 복사'; copy.disabled = !artifact.path;
      copy.addEventListener('click', () => copyFilePath(copy, artifact.path));locationRow.append(copy);paths.append(locationRow);
    }
    $('artifact-list').replaceChildren(fragment);
    $('artifact-list').hidden = !artifacts.length && !files.length;
    $('artifact-paths').replaceChildren(paths);
  }
  async function copyFilePath(button, path) {
    try { await navigator.clipboard.writeText(String(path)); button.textContent = '복사됨'; }
    catch (_) { $('storage-details').open = true; button.textContent = '경로를 선택해 복사하세요'; }
  }
  function goalChangedFiles(run, workDir, artifacts) {
    if (!workDir || !Array.isArray(run.changedFiles)) return [];
    const windows = /^(?:[a-z]:|\\\\)/i.test(workDir);
    const normalize = value => windows ? String(value || '').replaceAll('\\', '/').toLowerCase() : String(value || '');
    const listed = new Set(artifacts.map(item => normalize(item.path)));
    const separator = windows ? '\\' : '/';
    const files = [];
    for (const relative of run.changedFiles) {
      if (typeof relative !== 'string' || /^[\\/]|:|[\x00-\x1f]/.test(relative)) continue;
      const parts = relative.split(/[\\/]/);
      if (parts.some(part => !part || part.startsWith('.') || /^(?:~\$|desktop\.ini$|thumbs\.db$|node_modules$|runs$|projects$|_archive$|(?:credentials?|auth|secrets?)(?:[._-]|$))/i.test(part))) continue;
      const path = workDir.replace(/[\\/]+$/, '') + separator + parts.join(separator);
      const key = normalize(path);
      if (listed.has(key)) continue;
      listed.add(key);
      files.push({ name: relative, path, kind: 'goal_changed' });
      if (files.length >= 80) break;
    }
    return files;
  }
  function renderRun(run) {
    const previousId = state.run && state.run.id, wasActive = isActive(state.run);
    const previous = [state.run && (state.run.id || state.run.runId), state.eventsSignature, state.resultSignature].join('|');
    state.run = run; renderProgress(run); renderEvents(run); renderResult(run); renderShell(run);
    const current = [run && (run.id || run.runId), state.eventsSignature, state.resultSignature].join('|');
    if (run && previous !== current && $('follow').checked) requestAnimationFrame(() => {
      const scroll = $('conversation-scroll');
      if (!isActive(run) && (previousId !== run.id || wasActive)) {
        const result = document.querySelector('.result-card');
        scroll.scrollTop += result.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12;
      } else if (isActive(run)) scroll.scrollTop = scroll.scrollHeight;
    });
  }
  function renderHistory(history) {
    const items = Array.isArray(history) ? history : [];
    $('history-card').hidden = !items.length;
    $('history-count').textContent = String(items.length);
    const signature = JSON.stringify([room.view, state.selectedId, items.map(item => [item.id || item.runId, item.projectName, item.workflow, item.task, item.status, item.createdAt, item.startedAt])]);
    if (signature === state.historySignature) return; state.historySignature = signature;
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const id = item.id || item.runId; if (!id) continue;
      const button = document.createElement('button'); button.className = 'history-item'; button.type = 'button'; const selected = room.view === 'work' && id === state.selectedId; button.classList.toggle('is-selected', selected); button.setAttribute('aria-pressed', String(selected)); button.title = String(item.task || '작업');
      const marker = document.createElement('span'); marker.className = 'history-marker'; marker.dataset.status = normalizedStatus(statusOf(item)); marker.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span'); text.className = 'history-text'; const task = document.createElement('span'); task.className = 'history-task'; task.textContent = item.task || '작업 기록'; const meta = document.createElement('span'); meta.className = 'history-meta'; meta.textContent = [item.projectName || (item.mode === 'question' ? '질문 검토' : '이전 프로젝트'), isGoalRun(item) ? '목표 작업' : '', statusNames[statusOf(item)] || '기록', timeLabel(item.createdAt || item.startedAt, true)].filter(Boolean).join(' · '); text.append(task, meta); button.append(marker, text);
      button.addEventListener('click', () => { if (room.view !== 'work') setView('work'); switchMode(item.mode === 'question' ? 'question' : 'project', true); state.selectedId = id; state.newConversation = false; state.eventsSignature = ''; state.resultSignature = ''; closeMobileSidebar(); refresh(); }); fragment.append(button);
    }
    $('history-list').replaceChildren(fragment);
  }
  function historyForMode(history) { return (Array.isArray(history) ? history : []).filter(item => (item.mode === 'question' ? 'question' : 'project') === state.mode); }
  async function refresh() {
    if (state.polling) return;
    state.polling = true;
    try {
      const response = await api('/api/status?compact=1');
      appUpdate.version = response.appVersion || appUpdate.version;
      appUpdate.bridgeRoot = response.bridgeRoot || appUpdate.bridgeRoot;
      appUpdate.serverUpdating = response.updating === true;
      $('working-location').textContent = response.bridgeRoot ? '조박사 위치: ' + response.bridgeRoot : '조박사 위치 확인 중';
      $('working-location').title = response.bridgeRoot || '';
      state.activeRun = response.activeRun && typeof response.activeRun === 'object' ? response.activeRun : response.activeRun ? { id: response.activeRun, status: 'running' } : null;
      if (state.activeRun && isActive(state.activeRun)) switchMode(state.activeRun.mode === 'question' ? 'question' : 'project', true);
      if (Array.isArray(response.projects) && !state.projectBusy) {
        state.projects = response.projects;
        if (!state.editing) useProject(response.selectedProjectId);
        state.projectsLoaded = true;
      }
      renderTools(response.tools); setOnline(true);
      void checkAppUpdate(true);
      renderProject(); syncRooms(response);
      if (!state.projectsLoaded && !state.projectBusy) await loadProjects();
      if (!state.selectedId && state.activeRun) { state.selectedId = state.activeRun.id || state.activeRun.runId; state.newConversation = false; }
      state.history = Array.isArray(response.history) ? response.history : [];
      const currentHistory = historyForMode(state.history).filter(item => state.mode === 'question' || item.projectId === state.selectedProjectId);
      if (!state.newConversation && !state.selectedId && currentHistory.length) state.selectedId = currentHistory[0].id || currentHistory[0].runId;
      renderHistory(state.history);
      if (state.selectedId) {
        const requestedId = state.selectedId, requestedMode = state.mode;
        try { const run = await api('/api/runs/' + encodeURIComponent(requestedId)); if (state.selectedId !== requestedId || state.mode !== requestedMode) return; renderRun(run); if (state.activeRun && (state.activeRun.id || state.activeRun.runId) === state.selectedId) { state.activeRun = run; updateControls(); } }
        catch (error) { if (state.selectedId === requestedId && state.mode === requestedMode) inlineError(error.message); }
      } else renderRun(null);
    } catch (error) { setOnline(false); }
    finally { state.polling = false; }
  }
  // Conversation rooms
  const roomViewKey = 'ai-collaboration.view.v1', roomDraftKey = 'ai-collaboration.room-drafts.v1';
  const roomNames = { user: '나', codex: 'GPT', claude: 'Claude' };
  const room = { view: 'room', id: null, data: null, stream: null, nodes: new Map(), busy: false, projectsSignature: '', list: [], drafts: {}, serverBusy: false };
  try { room.drafts = JSON.parse(sessionStorage.getItem(roomDraftKey) || '{}') || {}; } catch (_) { /* Drafts are optional. */ }
  function roomError(message) { $('room-error').textContent = message || ''; $('room-error').hidden = !message; }
  function roomRunning() { return Boolean(room.data && room.data.status !== 'idle'); }
  function saveRoomDraft(id, text) {
    if (text) room.drafts[id || 'new'] = text; else delete room.drafts[id || 'new'];
    try { sessionStorage.setItem(roomDraftKey, JSON.stringify(room.drafts)); } catch (_) { /* The open page still holds the text. */ }
  }
  function setRoomInput(text) {
    const input = $('room-input'); input.value = text;
    input.style.height = 'auto'; input.style.height = Math.min(180, Math.max(52, input.scrollHeight)) + 'px';
  }
  function setView(view) {
    if (view !== 'room') rememberPosition();
    room.view = view;
    const chat = view === 'room';
    document.body.dataset.view = view;
    $('workspace-surface').hidden = chat; $('room-surface').hidden = !chat;
    document.querySelector('.skip-link').href = chat ? '#room-input' : '#task';
    // Both composers share one set of model pickers and one saved selection.
    if (chat) $('room-models').append($('model-controls')); else $('rounds-row').before($('model-controls'));
    (chat ? $('room-models') : $('model-controls')).before($('method-field'));
    try { localStorage.setItem(roomViewKey, view); } catch (_) { /* Restricted storage. */ }
    renderMode(); renderRoom(); renderRoomList(); renderHistory(state.history);
    if (chat) restorePosition();
  }
  const lastRoomKey = 'ai-collaboration.last-room.v1';
  let listLimit = 50, searchIds = null, searchTimer, searchVersion = 0;
  function searchRooms() {
    clearTimeout(searchTimer);
    const term = $('room-search').value.trim(), version = ++searchVersion;
    if (!term) { searchIds = null; renderRoomList(); return; }
    searchTimer = setTimeout(async () => {
      try {
        const result = await api('/api/rooms/search?q=' + encodeURIComponent(term));
        if (version === searchVersion) { searchIds = new Set(result.ids); renderRoomList(); }
      } catch (error) { if (version === searchVersion) roomError(error.message); }
    }, 250);
  }
  $('room-search').addEventListener('input', () => { listLimit = 50; searchRooms(); });
  for (const id of ['room-filter','room-archive']) $(id).addEventListener('change', () => { listLimit = 50; renderRoomList(); });
  function manageRoom(item) {
    const dialog = $('room-manage');
    $('room-name').value = item.title;
    $('room-pin').textContent = item.pinned ? '고정 해제' : '상단 고정';
    $('room-store').textContent = item.archived ? '보관 해제' : '보관';
    const change = data => {
      dialog.close();
      roomAction(() => api('/api/rooms/' + item.id + '/metadata', data));
    };
    $('room-pin').onclick = () => change({ pinned: !item.pinned });
    $('room-store').onclick = () => change({ archived: !item.archived });
    $('room-name-form').onsubmit = event => { event.preventDefault(); change({ title: $('room-name').value }); };
    dialog.showModal();
  }
  function connectRoomList() {
    const source = new EventSource('/api/rooms/events');
    source.onmessage = event => {
      const {rooms, item, deleted} = JSON.parse(event.data);
      if (rooms) {
        room.list = rooms;
        if (room.id && !rooms.some(entry => entry.id === room.id)) openRoom(null);
      } else {
        room.list = room.list.filter(entry => entry.id !== (deleted || item.id));
        if (item) room.list.push(item);
        if (deleted && deleted === room.id) openRoom(null);
      }
      room.list.sort((a,b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
      const filter = $('room-filter'), selected = filter.value;
      const projects = new Map(room.list.filter(r => r.projectId).map(r => [r.projectId,r.projectName]));
      filter.replaceChildren(new Option('모든 프로젝트',''),new Option('연결 안 함','none'),...[...projects].map(([id,name]) => new Option(name,id)));
      filter.value = projects.has(selected) || selected === 'none' ? selected : '';
      searchRooms();
      renderRoomControls();
    };
  }
  function renderRoomList() {
    const filter = $('room-filter').value, archived = $('room-archive').checked;
    const visible = room.list.filter(item => item.archived === archived && (!filter || (item.projectId || 'none') === filter) && (!searchIds || searchIds.has(item.id)));
    const fragment = document.createDocumentFragment();
    for (const item of visible.slice(0,listLimit)) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'history-item'; button.title = item.title;
      const selected = room.view === 'room' && item.id === room.id; button.classList.toggle('is-selected', selected); button.setAttribute('aria-pressed', String(selected));
      const marker = document.createElement('span'); marker.className = 'history-marker'; marker.dataset.status = item.status === 'idle' ? 'idle' : 'running';
      const text = document.createElement('span'); text.className = 'history-text';
      const title = document.createElement('span'); title.className = 'history-task'; title.textContent = item.title;
      const meta = document.createElement('span'); meta.className = 'history-meta'; meta.textContent = [item.pinned ? '고정' : '', item.status === 'idle' ? '' : '대화 중', timeLabel(item.updatedAt, true), item.projectName].filter(Boolean).join(' · ');
      text.append(title, meta); button.append(marker, text); button.addEventListener('click', () => { if (room.view !== 'room') setView('room'); openRoom(item.id); closeMobileSidebar(); });
      const row = roomElement('div','room-row'), menu = roomButton('⋯','room-more',() => manageRoom(item));
      menu.title = '대화 관리'; menu.setAttribute('aria-label', item.title + ' 관리');
      row.append(button,menu); fragment.append(row);
    }
    if (!visible.length) fragment.append(roomElement('p','muted empty-history','표시할 대화가 없습니다.'));
    if (visible.length > listLimit) fragment.append(roomButton('더 보기','button-quiet',() => { listLimit += 50; renderRoomList(); }));
    $('room-list').replaceChildren(fragment); $('room-count').textContent = String(visible.length);
  }
  function renderRoomProjects() {
    const signature = JSON.stringify(state.projects.map(project => [project.id, project.name, project.git]));
    if (signature === room.projectsSignature) return;
    room.projectsSignature = signature;
    const select = $('room-project'), selected = select.value;
    select.replaceChildren(new Option('연결 안 함', ''), ...state.projects.map(project => new Option(project.name, project.id)));
    select.value = state.projects.some(project => project.id === selected) ? selected : '';
    $('room-project-field').hidden = !state.projects.length;
    if (select.value !== selected) resetRoomAccess(); else showAccess();
    const link = $('room-link-project'), linked = link.value;
    link.replaceChildren(new Option('프로젝트 선택', ''), ...state.projects.map(project => new Option(project.name, project.id)));
    link.value = state.projects.some(project => project.id === linked) ? linked : '';
  }
  function syncRooms(response) {
    room.serverBusy = response.roomBusy === true;
    renderRoomProjects(); renderRoomControls();
  }
  function renderRoomControls() {
    const data = room.data, running = roomRunning(), stopping = data && data.status === 'stopping';
    // This room's own state arrives live, so only other rooms are read from the live list.
    const elsewhere = !running && (room.list.some(item => item.id !== room.id && item.status !== 'idle') || isActive(state.activeRun));
    const ready = state.online && toolsReady() && modelSettingsReady() && !updateInProgress();
    $('room-send').disabled = !ready || (room.id && !data) || room.busy || stopping || elsewhere || !$('room-input').value.trim();
    $('room-send').title = running ? '대화에 끼어들기 (Enter)' : '보내기 (Enter)';
    $('room-stop').hidden = !running; $('room-stop').disabled = stopping || room.busy;
    $('room-input').placeholder = running ? '끼어들어 말하기 · 지금 답변이 끝나면 바로 반영합니다' : data ? '이어서 말하기' : '무엇을 함께 해볼까요?';
    $('room-delete').disabled = running || room.busy;
    $('room-access').disabled = $('room-link-apply').disabled = running || room.busy;
    for (const button of document.querySelectorAll('#room-surface [data-idle-only]')) button.disabled = running || room.busy || elsewhere;
    $('room-hint').textContent = !state.online ? '조박사 연결을 확인하고 있습니다.' : !toolsReady() ? '왼쪽 연결 상태에서 두 AI의 로그인을 확인해주세요.' : !modelSettingsReady() ? '두 AI의 모델 설정을 확인해주세요.' : elsewhere ? '다른 작업이나 대화가 끝나면 보낼 수 있습니다.' : '@Claude나 @GPT를 쓰면 먼저 답할 AI를 정할 수 있습니다.';
    const last = data && data.messages.findLast(message => message.from === 'claude' || message.from === 'codex'), pending = data && data.messages.some(message => message.kind === 'command' && message.status === 'pending'), command = running && data.messages.findLast(message => message.kind === 'command' && message.status === 'running'), task = data && currentRoomTask(data), waitingPlan = Boolean(data && !running && planWaiting(data)), upNext = data && (data.next || task && task.owner), paused = Boolean(data && !running && !waitingPlan && upNext);
    $('method-field').hidden = room.view === 'room' && Boolean(room.id);
    $('room-status').hidden = !running && !paused && !waitingPlan;
    $('room-continue').hidden = !paused || pending; $('room-continue').disabled = !ready || room.busy || elsewhere;
    $('room-options').disabled = $('room-turns').disabled = running || room.busy;
    if (running) {
      const start = Date.parse((command || last)?.createdAt);
      const seconds = Number.isFinite(start) ? Math.max(0, Math.floor((Date.now() - start)/1000)) : 0;
      const progress = command ? '명령 실행 중' : `${roomNames[data.next] || 'AI'} 답변 중 · ${data.turns+1}/${data.batchLimit || data.maxTurns}회`;
      $('room-status-text').textContent = stopping ? '답변을 중단하고 있습니다.' : `${progress} · ${seconds}초 · 다음: ${roomNames[data.expectedNext] || '미정'}`;
    }
    if (waitingPlan) $('room-status-text').textContent = '역할 분담을 확인하고 시작해주세요.';
    if (paused) {
      const retry = last && last.status !== 'completed';
      $('room-status-text').textContent = pending ? '명령 실행을 허용할지 정해주세요.' : data.pausedReason || (retry ? `${roomNames[upNext]}의 답변이 끝나지 않았습니다.` : `${roomNames[upNext]}에게 넘기기 전에 멈췄습니다.`);
      $('room-continue').textContent = retry ? '다시 답하기' : `${roomNames[upNext]}에게 넘기기`;
    }
  }
  function roomElement(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
  function roomButton(text, className, action) { const button = roomElement('button', 'button button-small ' + className, text); button.type = 'button'; button.addEventListener('click', action); return button; }
  function roomPost(route, body) { return api('/api/rooms/' + encodeURIComponent(room.id) + '/' + route, body, 'POST', 90000); }
  async function loadRoomDiff(details, message, index) {
    const target = details.querySelector('.room-diff'); target.textContent = '불러오는 중입니다.';
    try {
      const diff = await api(`/api/rooms/${encodeURIComponent(room.id)}/diff?message=${encodeURIComponent(message.id)}&index=${index}`);
      if (diff.unavailable) { target.textContent = diff.unavailable; return; }
      const rows = diff.rows.map(([type, text]) => { const row = roomElement('span', 'diff-row', type === '~' ? '⋯' : type + ' ' + text); row.dataset.type = { '+': 'add', '-': 'remove', '~': 'gap' }[type] || 'same'; return row; });
      if (!rows.length) { target.textContent = '내용이 비어 있습니다.'; return; }
      if (diff.truncated) rows.push(roomElement('span', 'diff-row', '이후 내용은 길어서 생략했습니다.'));
      target.replaceChildren(...rows);
      details.querySelector('.room-diff-count').textContent = `+${diff.added} −${diff.removed}`;
    } catch (error) { target.textContent = error.message; }
  }
  function roomChangesNode(message) {
    const box = roomElement('div', 'room-changes'), head = roomElement('div', 'room-changes-head');
    head.append(roomElement('strong', '', `파일 ${message.changes.length}개 바뀜${message.undone ? ' · 되돌림' : ''}`));
    const undo = roomButton(message.undone ? '다시 적용' : '되돌리기', 'button-secondary', () => roomAction(() => roomPost('undo', { messageId: message.id, undone: !message.undone })));
    undo.dataset.idleOnly = ''; head.append(undo); box.append(head);
    message.changes.slice(0, 100).forEach((change, index) => {
      const details = roomElement('details', 'room-change'), summary = roomElement('summary'), kind = !change.before && !change.untracked ? '추가' : !change.after && !change.untracked ? '삭제' : '수정';
      summary.append(roomElement('span', 'room-change-kind', kind), roomElement('span', 'room-change-path', change.path), roomElement('span', 'room-diff-count', ''));
      details.append(summary, roomElement('pre', 'room-diff', ''));
      details.addEventListener('toggle', () => { if (details.open && !details.dataset.loaded) { details.dataset.loaded = 'yes'; void loadRoomDiff(details, message, index); } });
      box.append(details);
    });
    if (message.changes.length > 100) box.append(roomElement('p', 'room-note', `외 ${message.changes.length - 100}개`));
    return box;
  }
  function roomCommandNode(message) {
    const box = roomElement('div', 'room-command'); box.dataset.status = message.status;
    const failed = message.status === 'completed' && message.exitCode !== 0;
    const titles = { pending: `${roomNames[message.by]}가 명령 실행을 요청했습니다`, running: '명령을 실행하고 있습니다', completed: failed ? `명령이 오류로 끝났습니다 (종료 코드 ${message.exitCode})` : '명령이 정상 종료했습니다 (종료 코드 0)', failed: '명령을 실행하지 못했습니다', stopped: '명령을 중단했습니다', denied: '명령 실행을 거절했습니다', skipped: '명령을 실행하지 않고 넘어갔습니다' };
    const title = roomElement('strong', '', titles[message.status]); if (failed || message.status === 'failed') title.className = 'is-failed';
    box.append(title, roomElement('pre', 'room-command-text', message.command));
    if (message.status === 'pending') {
      const decide = decision => roomAction(() => roomPost('command', { messageId: message.id, decision, modelSettings: state.modelSettings }));
      const actions = roomElement('div', 'room-command-actions');
      actions.append(roomButton('실행 허용', 'button-primary', () => decide('allow')), roomButton('이 대화에서 항상 허용', 'button-secondary', () => decide('always')), roomButton('거절', 'button-quiet', () => decide('deny')));
      for (const button of actions.children) button.dataset.idleOnly = '';
      box.append(actions, roomElement('p', 'room-note', '명령은 내 PC에서 내 권한으로 실행되며, 작업 폴더 밖에도 영향을 줄 수 있습니다. 내용을 확인하고 허용해주세요.'));
    }
    if (message.output) { const details = roomElement('details', 'room-activity'); details.open = failed || message.status === 'failed'; details.append(roomElement('summary', '', '실행 결과 보기'), roomElement('pre', 'room-output', message.output)); box.append(details); }
    return box;
  }
  function roomCommitNode(message) {
    const box = roomElement('div', 'room-commit');
    const people = [message.builders.length ? '구현 ' + message.builders.join(', ') : '', message.by === 'user' ? '사용자가 바로 커밋' : '검토 ' + roomNames[message.by], `파일 ${message.files.length}개`].filter(Boolean).join(' · ');
    box.append(roomElement('strong', '', '커밋 · ' + message.subject), roomElement('p', 'room-note', `${message.sha.slice(0, 7)} · ${people}`), roomElement('p', 'room-note', message.checked ? '명령 정상 종료: ' + message.checked : '실행 확인 없이 커밋했습니다.'));
    return box;
  }
  function openRoomTasks(data) { return data.plan ? data.plan.tasks.filter(task => !task.done) : []; }
  function currentRoomTask(data) { return data.git && data.plan && data.plan.approved ? openRoomTasks(data)[0] : null; }
  function planWaiting(data) { return Boolean(data.git && data.canWrite && data.plan && !data.plan.approved && openRoomTasks(data).length); }
  function gitAction(action, extra) { return roomAction(() => api('/api/rooms/' + encodeURIComponent(room.id) + '/git', { action, ...extra }, 'POST', 6 * 60 * 1000)); }
  function renderRoomPlan() {
    const data = room.data, target = $('room-plan'), show = Boolean(data && data.status === 'idle' && planWaiting(data));
    target.hidden = !show;
    if (!show) { room.planShown = null; return; }
    const signature = JSON.stringify([data.id, data.plan]);
    if (room.planShown === signature) return;
    room.planShown = signature;
    const rows = openRoomTasks(data).map(task => {
      const row = roomElement('li', 'plan-task'), owner = document.createElement('select'), title = document.createElement('input');
      owner.append(new Option('GPT', 'codex'), new Option('Claude', 'claude')); owner.value = task.owner; owner.setAttribute('aria-label', '담당');
      title.value = task.title; title.maxLength = 200; title.setAttribute('aria-label', '할 일');
      const remove = roomButton('빼기', 'button-quiet', () => { row.remove(); start.disabled = !list.children.length; });
      row.append(owner, title, remove); if (task.reason) row.append(roomElement('small', 'muted', task.reason));
      row.read = () => ({ id: task.id, owner: owner.value, title: title.value });
      return row;
    });
    const list = roomElement('ol'); list.append(...rows);
    const start = roomButton('이대로 시작', 'button-primary', () => roomAction(() => roomPost('plan', { approve: true, tasks: [...list.children].map(row => row.read()), maxTurns: Number($('room-turns').value), modelSettings: state.modelSettings })));
    start.dataset.idleOnly = '';
    target.replaceChildren(roomElement('strong', '', '역할 분담 확인'), roomElement('p', 'room-note', '담당과 내용을 바꿀 수 있습니다. 만든 AI가 아닌 쪽이 검토하고, 통과하면 할 일마다 커밋합니다.'), list, start);
    if (atBottom) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
  }
  function renderRoomGit() {
    const data = room.data, git = data.git, target = $('room-git-body');
    $('room-git').hidden = !git && !data.gitAvailable;
    const signature = JSON.stringify([data.id, git, data.plan, data.canWrite, data.gitAvailable]);
    if (room.gitShown === signature) return;
    room.gitShown = signature;
    const action = (text, style, run) => { const button = roomButton(text, style, run); button.dataset.idleOnly = ''; return button; };
    if (!git) {
      const start = action('작업 브랜치 만들기', 'button-secondary', () => gitAction('start')); start.hidden = !data.canWrite;
      target.replaceChildren(roomElement('p', 'room-note', data.canWrite ? '역할을 나눠 개발하고 할 일마다 커밋합니다.' : '파일 수정을 허용하면 작업 브랜치를 만들 수 있습니다.'), start);
      return;
    }
    const nodes = [roomElement('p', 'room-branch', git.branch), roomElement('p', 'room-note', `기준 ${git.base} · 커밋 이메일 ${git.email}`)];
    if (data.plan) {
      const list = roomElement('ol', 'git-tasks');
      for (const task of data.plan.tasks) { const item = roomElement('li', task.done ? 'is-done' : '', `${roomNames[task.owner]} · ${task.title}`); if (task.done) item.append(roomElement('span', 'sr-only', ' 완료')); list.append(item); }
      nodes.push(list);
      if (currentRoomTask(data)) nodes.push(action('계획 바꾸기', 'button-quiet', () => roomAction(() => roomPost('plan', { approve: false }))));
    }
    if (git.pending.length) nodes.push(roomElement('p', 'room-note', '커밋 전: ' + git.pending.slice(0, 8).join(', ') + (git.pending.length > 8 ? ` 외 ${git.pending.length - 8}개` : '')), action('검토 없이 지금 커밋', 'button-quiet', () => gitAction('commit')));
    if (git.held.length) nodes.push(roomElement('p', 'inline-error', '비밀 정보일 수 있어 커밋에서 뺐습니다: ' + git.held.join(', ')));
    for (const commit of git.commits) nodes.push(roomElement('p', 'git-commit', commit.sha.slice(0, 7) + ' ' + commit.subject));
    if (git.commits.length && git.remote && !git.pushed) {
      const push = action('푸시', 'button-primary', () => {
        if (push.dataset.confirm !== 'yes') { push.dataset.confirm = 'yes'; push.textContent = `${git.remote}에 커밋 ${git.commits.length}개 올리기`; return; }
        gitAction('push');
      });
      nodes.push(push);
    }
    if (git.commits.length && !git.remote) nodes.push(roomElement('p', 'room-note', '연결된 원격 저장소가 없어 푸시할 수 없습니다.'));
    if (git.prUrl) { const link = roomElement('a', 'text-link', 'GitHub에서 PR 만들기 ↗'); link.href = git.prUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; nodes.push(link); }
    nodes.push(action(`폴더를 ${git.base} 브랜치로 되돌리기`, 'button-quiet', () => gitAction('leave')));
    target.replaceChildren(...nodes);
  }
  function roomMessageNode(message) {
    const node = document.createElement('article'); node.className = 'room-message'; node.dataset.from = message.from;
    const body = document.createElement('div'); body.className = 'room-body';
    if (message.from === 'user') {
      const text = document.createElement('p'); text.className = 'room-bubble'; text.textContent = message.text; body.append(text); node.append(body);
      return node;
    }
    if (message.from === 'system') {
      if (message.kind === 'command') body.append(roomCommandNode(message)); else if (message.kind === 'commit') body.append(roomCommitNode(message)); else body.append(roomElement('p', 'room-notice', message.text));
      if (message.changes && message.changes.length) body.append(roomChangesNode(message));
      if (message.changeError) body.append(roomElement('p', 'inline-error', message.changeError));
      node.append(body); return node;
    }
    const avatar = document.createElement('span'); avatar.className = 'room-avatar'; avatar.textContent = message.from === 'codex' ? 'G' : 'C'; avatar.setAttribute('aria-hidden', 'true');
    const head = document.createElement('div'); head.className = 'room-name';
    const name = document.createElement('strong'); name.textContent = roomNames[message.from];
    const time = document.createElement('time'); time.textContent = timeLabel(message.finishedAt || message.createdAt, true);
    head.append(name, time);
    if (message.summary) head.append(roomElement('span','room-note','최종 정리'));
    if (message.agreed) head.append(roomElement('span','room-note','합의 표시'));
    if (message.text && message.status !== 'running') {
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'room-copy'; copy.textContent = '복사';
      copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(message.text); copy.textContent = '복사했어요'; } catch (_) { copy.textContent = '복사 실패'; } setTimeout(() => { copy.textContent = '복사'; }, 1500); });
      head.append(copy);
    }
    body.append(head);
    const activity = message.activity || [];
    if (activity.length) {
      const details = document.createElement('details'); details.className = 'room-activity';
      const summary = document.createElement('summary'); summary.textContent = message.status === 'running' ? activity.at(-1).text.split('\n')[0] : `진행 내역 ${activity.length}개`;
      const list = document.createElement('ul'); for (const item of activity) { const li = document.createElement('li'); li.textContent = item.text; list.append(li); }
      details.append(summary, list); body.append(details);
    }
    if (message.text) { const text = document.createElement('div'); text.className = 'room-bubble final-answer'; renderAnswer(message.text, text); body.append(text); }
    if (message.status === 'running' && !message.text) { const typing = document.createElement('div'); typing.className = 'room-bubble room-typing'; typing.setAttribute('aria-label', '답변 작성 중'); typing.append(document.createElement('i'), document.createElement('i'), document.createElement('i')); body.append(typing); }
    if (message.error) { const error = document.createElement('p'); error.className = message.status === 'stopped' ? 'room-note' : 'inline-error'; error.textContent = message.error; body.append(error); }
    if (message.changes && message.changes.length) body.append(roomChangesNode(message));
    if (message.changeError) body.append(roomElement('p', 'inline-error', message.changeError));
    if (message.planUpdated) body.append(roomElement('p', 'room-note', '역할 분담을 제안했습니다.'));
    if (message.memoUpdated) body.append(roomElement('p', 'room-note', '공유 메모를 고쳤습니다.'));
    if (message.status === 'completed' && message.note && message.note !== message.text) {
      const handoff = document.createElement('p'); handoff.className = 'room-handoff'; handoff.dataset.to = message.next || 'user';
      const to = document.createElement('strong'); to.textContent = `→ ${message.next ? roomNames[message.next] : '나'}에게`;
      handoff.append(to, document.createTextNode(' ' + message.note)); body.append(handoff);
    }
    node.append(avatar, body);
    return node;
  }
  function putRoomMessage(message) {
    const signature = JSON.stringify(message), previous = room.nodes.get(message.id);
    if (previous && previous.signature === signature) return;
    const node = roomMessageNode(message);
    if (previous) {
      const open = previous.node.querySelector('.room-activity[open]'), next = node.querySelector('.room-activity'); if (open && next) next.open = true;
      previous.node.replaceWith(node);
    } else $('room-messages').append(node);
    room.nodes.set(message.id, { node, signature });
  }
  function followRoom(update) {
    const scroll = $('room-scroll'), atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
    update(); if (atEnd) scroll.scrollTop = scroll.scrollHeight;
  }
  function renderRoom() {
    const data = room.data;
    $('room-empty').hidden = Boolean(room.id); $('room-header').hidden = !data;
    if (data) {
      $('room-title').textContent = data.title;
      const usage = data.usage && data.usage.totalTokens;
      $('room-meta').textContent = [data.importedFrom ? `${data.importedFrom}에서 가져옴` : '', data.projectName ? `${data.projectName} 폴더 ${data.canWrite ? '수정 가능' : '읽기 전용'}` : '', usage ? `누적 ${tokenNumber(usage)} 토큰` : '', data.persistenceWarning].filter(Boolean).join(' · ');
      $('room-meta').title = data.workDir || '';
    }
    renderRoomPanel(); renderRoomPlan();
    renderRoomControls();
  }
  function renderRoomPanel() {
    const data = room.data, open = Boolean(data) && room.panelOpen;
    $('room-panel').hidden = !open; $('room-panel-toggle').setAttribute('aria-expanded', String(open));
    if (!data) return;
    const memo = data.memo && data.memo.text || '';
    if (room.memoShown !== memo) {
      $('room-memo-edit').textContent = '고치기';
      room.memoShown = memo;
      if (memo) renderAnswer(memo, $('room-memo')); else $('room-memo').replaceChildren(roomElement('p', 'muted', '목표, 결정, 할 일이 생기면 두 AI가 정리합니다.'));
    }
    $('room-folder').textContent = data.workDir || '연결한 프로젝트가 없습니다.';
    $('room-link').hidden = Boolean(data.workDir) || !state.projects.length;
    $('room-access-field').hidden = !data.workDir; $('room-access').checked = data.canWrite;
    renderRoomGit();
    syncMemoConflict();
    if (room.shownUsage !== data.usage) {
      room.shownUsage = data.usage;
      const number = n => Number.isFinite(n) ? n.toLocaleString() : '미보고';
      $('room-usage').replaceChildren(...Object.entries(data.usage.byProvider).map(([key,stats]) => {
        const time = stats.meanMs == null ? '미보고' : (stats.meanMs / 1000).toFixed(1) + '초';
        return roomElement('p','',roomNames[key] + ' · ' + stats.callCount + '회 · 평균 ' + time +
          '\n입력 ' + number(stats.inputTokens) + ' · 출력 ' + number(stats.outputTokens) + ' · 총 ' + number(stats.totalTokens) +
          (stats.availability === 'partial' ? ' (일부 미보고)' : ''));
      }),roomElement('small','muted','도구가 보고한 토큰 기준이며 구독 잔여량과 다릅니다.'));
    }
    const files = new Map(data.files);
    const signature = JSON.stringify([...files]);
    if (room.filesSignature === signature) return;
    room.filesSignature = signature; $('room-files-count').textContent = String(files.size);
    $('room-files').replaceChildren(...[...files].slice(0, 100).map(([path, id]) => {
      const item = roomElement('li'), button = roomElement('button', '', path); button.type = 'button'; button.title = '바꾼 메시지로 이동';
      button.addEventListener('click', () => { closeOverlay(); void jumpToMessage(id); }); item.append(button); return item;
    }));
  }
  function closeMemoEditor() { $('room-memo-form').hidden = true; $('room-memo').hidden = false; $('room-memo-edit').hidden = false; }
  const scroll = $('room-scroll'), positions = new Map();
  let atBottom = true, paging = null;
  function visibleAnchor() {
    if (atBottom || !room.data) return null;
    const top = scroll.getBoundingClientRect().top, messages = room.data.messages;
    // Search in display order without measuring every loaded message on each scroll.
    let start = 0, end = messages.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (room.nodes.get(messages[mid].id).node.getBoundingClientRect().bottom <= top) start = mid + 1;
      else end = mid;
    }
    if (!messages[start]) return null;
    const id = messages[start].id, node = room.nodes.get(id).node;
    return {id,node,delta:node.getBoundingClientRect().top - top};
  }
  function rememberPosition() {
    if (!room.data || !scroll.clientHeight) return;
    const anchor = visibleAnchor();
    const position = anchor && {id:anchor.id,delta:anchor.delta};
    positions.set(room.id,position);
    try { sessionStorage.setItem('room.position.'+room.id,JSON.stringify(position)); } catch (_) {}
  }
  function earlier() {
    const data = room.data, before = data?.offset;
    if (!before || paging) return paging;
    $('room-earlier').disabled = true;
    const request = api('/api/rooms/'+data.id+'/messages?before='+before).then(page => {
      if (room.data !== data) return;
      const anchor = $('room-messages').firstElementChild, y = anchor.getBoundingClientRect().top;
      const batch = document.createDocumentFragment();
      for (const message of page.messages) {
        const node = roomMessageNode(message);
        room.nodes.set(message.id,{ node,signature:JSON.stringify(message) });
        batch.append(node);
      }
      $('room-messages').prepend(batch);
      data.messages.unshift(...page.messages);
      data.offset = page.offset;
      $('room-earlier').hidden = !page.offset;
      scroll.scrollTop += anchor.getBoundingClientRect().top-y;
      renderRoomControls();
    }).catch(error => { if (room.data === data) roomError(error.message); }).finally(() => {
      if (paging === request) { paging = null; $('room-earlier').disabled = false; }
    });
    paging = request;
    return request;
  }
  async function jumpToMessage(id,delta) {
    const data = room.data;
    while (data && room.data === data && data.offset && !room.nodes.has(id)) {
      const before = data.offset;
      await earlier();
      if (data.offset === before) break;
    }
    if (data !== room.data) return;
    const node = room.nodes.get(id)?.node;
    if (!node) return;
    atBottom = false;
    if (delta == null) node.scrollIntoView({block:'center'});
    else scroll.scrollTop += node.getBoundingClientRect().top-scroll.getBoundingClientRect().top-delta;
  }
  function restorePosition() {
    if (!room.data || !scroll.clientHeight) return;
    let position = positions.get(room.id);
    if (position === undefined) try { position = JSON.parse(sessionStorage.getItem('room.position.'+room.id)); } catch (_) {}
    if (position) void jumpToMessage(position.id,position.delta);
    else { atBottom = true; scroll.scrollTop = scroll.scrollHeight; }
  }
  $('room-earlier').onclick = earlier;
  scroll.addEventListener('scroll', () => {
    if (!room.data || !scroll.clientHeight) return;
    atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
    room.resizeAnchor = visibleAnchor();
    if (scroll.scrollTop < 30 && !atBottom) void earlier();
  });
  const roomResize = new ResizeObserver(() => {
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    else if (room.resizeAnchor && room.resizeAnchor.node.isConnected) {
      const { node,delta } = room.resizeAnchor;
      scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - delta;
    }
  });
  roomResize.observe($('room-messages'));
  roomResize.observe(scroll);
  function onRoomEvent(payload) {
    if (payload.type === 'snapshot') {
      rememberPosition();
      room.data = payload.room;
      room.nodes.clear();
      $('room-messages').replaceChildren();
      $('room-earlier').hidden = !room.data.offset;
      room.data.messages.forEach(putRoomMessage);
      if (!room.policyDirty) {
        room.policy = room.data.policy || {};
        $('room-turns').value = String(room.data.maxTurns || 6);
      }
      renderRoom();
      restoreMemo();
      restorePosition();
      return;
    }
    if (!room.data) return;
    if (payload.type === 'room') Object.assign(room.data,payload.room);
    else if (payload.type === 'message') {
      if (payload.files) room.data.files = payload.files;
      const index = room.data.messages.findIndex(message => message.id === payload.message.id);
      if (index < 0 && payload.index < room.data.offset) {
        renderRoomPanel();
        return;
      }
      if (index < 0) room.data.messages.push(payload.message); else room.data.messages[index] = payload.message;
      followRoom(() => putRoomMessage(payload.message));
      if (payload.message.status === 'running') return;
    }
    renderRoom();
  }
  function openRoom(id) {
    if (id && id === room.id && room.stream?.readyState !== EventSource.CLOSED) return;
    rememberPosition(); flushMemo(); closeOverlay();
    if (room.stream) room.stream.close();
    $('room-memo-edit').textContent = '고치기';
    try { if (id) localStorage.setItem(lastRoomKey,id); else localStorage.removeItem(lastRoomKey); } catch (_) {}
    resetRoomAccess();
    paging = null; atBottom = true;
    $('room-earlier').hidden = true; $('room-earlier').disabled = false;
    $('room-turns').value = '6';
    Object.assign(room, { id: id || null, data:null, stream:null, policy:{}, policyDirty:false, memoShown:null, filesSignature:null });
    room.nodes.clear(); closeMemoEditor();
    $('room-messages').replaceChildren(); $('room-delete').dataset.confirm = ''; $('room-delete').textContent = '대화 삭제';
    if (id) {
      const stream = room.stream = new EventSource('/api/rooms/' + encodeURIComponent(id) + '/events');
      stream.onmessage = event => { if (room.stream === stream) onRoomEvent(JSON.parse(event.data)); };
      stream.onerror = () => {
        if (room.stream !== stream) return;
        renderRoomControls();
        roomError(stream.readyState === EventSource.CLOSED ? '대화방을 불러오지 못했습니다. 목록에서 다시 열어주세요.' : '대화방에 다시 연결하고 있습니다.');
      };
      stream.onopen = () => { if (room.stream === stream) roomError(''); };
    }
    roomError(''); setRoomInput(room.drafts[id || 'new'] || ''); renderRoomList(); renderRoom();
    if (!matchMedia('(pointer: coarse)').matches && room.view === 'room') $('room-input').focus({ preventScroll: true });
  }
  async function roomAction(action) {
    if (room.busy) return;
    room.busy = true; roomError(''); renderRoomControls();
    try { await action(); } catch (error) { roomError(error.message); }
    finally { room.busy = false; renderRoomControls(); void refresh(); }
  }
  function roomPayload() { return { maxTurns:Number($('room-turns').value),policy:room.policy,modelSettings:state.modelSettings }; }
  const policyForm = $('room-policy-form');
  for (let n=2; n<=20; n++) {
    const select = $('room-turns');
    if (![...select.options].some(o => Number(o.value) === n)) select.add(new Option('최대 '+n+'번',n),n-1);
  }
  $('room-turns').onchange = () => { room.policyDirty = true; };
  $('room-options').onclick = () => {
    policyForm.reset();
    for (const field of policyForm.elements) {
      if (!field.name || room.policy[field.name] == null) continue;
      if (field.type === 'checkbox') field.checked = room.policy[field.name];
      else field.value = room.policy[field.name];
    }
    $('room-policy').showModal();
  };
  policyForm.onsubmit = event => {
    event.preventDefault();
    const policy = {};
    for (const field of policyForm.elements) {
      if (field.name && field.value) policy[field.name] = field.type === 'checkbox' ? field.checked : field.type === 'number' ? field.valueAsNumber : field.value;
    }
    room.policy = policy; room.policyDirty = true;
    $('room-policy').close();
  };
  for (const button of document.querySelectorAll('.room-dialog [data-close]')) button.onclick = () => button.closest('dialog').close();
  $('room-form').addEventListener('submit', event => {
    event.preventDefault();
    if ($('room-send').disabled) return;
    const id = room.id, value = $('room-input').value;
    roomAction(async () => {
      const payload = { text: value, ...roomPayload() };
      if (!id && $('room-project').value) {
        const projectId = $('room-project').value;
        const write = $('room-new-access').checked && room.writeProjectId === projectId;
        Object.assign(payload,{ projectId, access:write ? 'write' : 'read', writeProjectId:write ? projectId : null, git:write && !$('room-new-git-field').hidden && $('room-new-git').checked });
      }
      const response = await api(id ? '/api/rooms/' + encodeURIComponent(id) + '/messages' : '/api/rooms', payload, 'POST', 90000);
      if (room.drafts[id || 'new'] === value) saveRoomDraft(id, '');
      if (room.id !== id) return;
      if ($('room-input').value === value) setRoomInput('');
      if (!id) openRoom(response.roomId);
      $('room-scroll').scrollTop = $('room-scroll').scrollHeight;
    });
  });
  $('room-input').addEventListener('input', () => { setRoomInput($('room-input').value); saveRoomDraft(room.id, $('room-input').value); renderRoomControls(); });
  $('room-input').addEventListener('keydown', event => { if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return; event.preventDefault(); $('room-form').requestSubmit(); });
  for (const button of document.querySelectorAll('[data-mention]')) button.addEventListener('click', () => {
    const input = $('room-input'), start = input.selectionStart, before = input.value.slice(0, start);
    input.setRangeText((before && !/\s$/.test(before) ? ' ' : '') + button.dataset.mention + ' ', start, input.selectionEnd, 'end');
    input.focus(); input.dispatchEvent(new Event('input'));
  });
  $('room-stop').addEventListener('click', () => roomAction(() => api('/api/rooms/' + encodeURIComponent(room.id) + '/stop', {})));
  $('room-continue').addEventListener('click', () => roomAction(() => api('/api/rooms/' + encodeURIComponent(room.id) + '/continue', roomPayload(), 'POST', 90000)));
  $('room-delete').addEventListener('click', () => {
    const button = $('room-delete'), id = room.id;
    if (button.dataset.confirm !== 'yes') { button.dataset.confirm = 'yes'; button.textContent = '정말 삭제할까요?'; return; }
    roomAction(async () => { await api('/api/rooms/' + encodeURIComponent(id), {}, 'DELETE'); saveRoomDraft(id, ''); if (room.id === id) openRoom(null); });
  });
  function showAccess() {
    const project = $('room-project'), write = $('room-new-access').checked;
    $('room-project-write').hidden = $('room-project-settings').hidden = !project.value;
    const canBranch = write && Boolean(state.projects.find(item => item.id === project.value)?.git);
    if (canBranch === $('room-new-git-field').hidden) { $('room-new-git').checked = canBranch; if (canBranch) $('room-turns').value = '20'; }
    $('room-new-git-field').hidden = !canBranch;
    const label = $('room-permission');
    label.hidden = !project.value;
    label.textContent = project.value ? project.selectedOptions[0].text + (write ? ' · 파일 수정 허용' : ' · 읽기 전용') : '';
    label.classList.toggle('writable',write);
  }
  function resetRoomAccess() {
    room.writeProjectId = null;
    $('room-new-access').checked = false;
    showAccess();
  }
  $('room-project').addEventListener('change',resetRoomAccess);
  $('room-new-access').onchange = () => {
    room.writeProjectId = $('room-new-access').checked ? $('room-project').value : null;
    showAccess();
  };
  function newRoom() { if (room.view !== 'room') setView('room'); openRoom(null); closeMobileSidebar(); $('room-input').focus({ preventScroll: true }); }
  function chooseRoomProject(id) {
    renderRoomProjects();
    if (room.id) { $('room-link-project').value = id; return; }
    $('room-project').value = id; resetRoomAccess();
  }
  $('new-room').addEventListener('click', newRoom);
  $('method').addEventListener('change', async () => {
    const method = $('method').value, text = room.view === 'room' ? $('room-input').value : $('task').value;
    if (method === 'chat') { newRoom(); setRoomInput(text); saveRoomDraft(null, text); renderRoomControls(); return; }
    const projectId = room.view === 'room' && $('room-project').value;
    if (room.view === 'room') { setRoomInput(''); saveRoomDraft(null, ''); setView('work'); }
    if (method !== 'question') state.workflow = method;
    switchMode(method === 'question' ? 'question' : 'project');
    if (method !== 'question' && projectId && projectId !== state.selectedProjectId) await selectProject(projectId);
    newQuestion(); $('task').value = text; draftForCurrent(); resizeComposer(); renderMode(); updateControls();
  });
  $('project-dialog').addEventListener('close', () => { if (state.editing && !state.projectDirty) closeProjectEditor(); });
  $('room-project-add').addEventListener('click', () => showProjectEditor(null));
  $('room-project-settings').addEventListener('click', () => showProjectEditor(state.projects.find(project => project.id === $('room-project').value) || null));
  $('room-clone').addEventListener('click', () => { cloneError(''); $('clone-dialog').showModal(); });
  $('clone-cancel').addEventListener('click', () => $('clone-dialog').close());
  $('clone-pick').addEventListener('click', () => pickPath('folder', 'clone-parent', false));
  $('clone-form').addEventListener('submit', async event => {
    event.preventDefault(); if (state.projectBusy) return;
    const payload = { url: $('clone-url').value.trim(), parent: $('clone-parent').value.trim() };
    state.projectBusy = true; cloneError(''); $('clone-status').textContent = '저장소를 받고 있습니다. 크기에 따라 몇 분 걸릴 수 있습니다.'; $('clone-status').hidden = false; updateControls();
    try {
      const { project } = await api('/api/git/clone', payload, 'POST', 11 * 60 * 1000);
      state.projects = [...state.projects.filter(item => item.id !== project.id), { ...project, git: true }]; useProject(project.id); renderProject();
      $('clone-url').value = ''; $('clone-dialog').close();
      chooseRoomProject(project.id);
    } catch (error) { cloneError(error.message); }
    finally { state.projectBusy = false; $('clone-status').hidden = true; updateControls(); void refresh(); }
  });
  // Earlier conversations from Claude Code and Codex on this PC
  const sessionTools = { claude: 'Claude Code', codex: 'Codex' };
  const sessions = { list: [], busy: false };
  function sessionError(message) { $('session-error').textContent = message || ''; $('session-error').hidden = !message; }
  function chosenSession() { const key = $('session-list').querySelector('input:checked')?.value; return sessions.list.find(item => item.tool + ':' + item.id === key); }
  function showSession() {
    const item = chosenSession(), folder = item && item.folder;
    $('session-start').disabled = !item || sessions.busy;
    $('session-room').hidden = !item || !item.roomId;
    $('session-folder').hidden = !folder; $('session-path').textContent = folder || '';
    $('session-link').checked = Boolean(folder); $('session-access').checked = false; $('session-access-field').hidden = !folder;
    if (item) $('session-status').textContent = folder ? '' : '이 대화의 폴더는 연결할 수 없어 대화만 가져옵니다.';
  }
  function renderSessions() {
    const term = $('session-search').value.trim().toLowerCase();
    const found = sessions.list.filter(item => `${item.title}\n${item.cwd}`.toLowerCase().includes(term));
    $('session-list').replaceChildren(...found.map(item => {
      const label = roomElement('label', 'session-item'), radio = roomElement('input'), text = roomElement('span');
      radio.type = 'radio'; radio.name = 'session'; radio.value = item.tool + ':' + item.id;
      const tool = roomElement('b', '', sessionTools[item.tool]); tool.dataset.tool = item.tool;
      const meta = roomElement('small'); meta.append(tool, [' ', item.cwd.split(/[\\/]/).filter(Boolean).at(-1), timeLabel(item.updatedAt, true), item.roomId ? '가져온 적 있음' : ''].filter(Boolean).join(' · '));
      text.append(item.title, meta); label.title = item.cwd; label.append(radio, text); return label;
    }));
    showSession();
    $('session-status').textContent = found.length ? '' : sessions.list.length ? '검색한 대화가 없습니다.' : '이 PC에서 가져올 대화를 찾지 못했습니다.';
  }
  $('session-open').addEventListener('click', async () => {
    closeMobileSidebar(); sessions.list = []; $('session-search').value = ''; sessionError(''); renderSessions();
    $('session-status').textContent = '대화 목록을 읽고 있습니다.';
    $('session-dialog').showModal();
    try {
      const response = await api('/api/sessions', undefined, 'GET', 90000);
      sessions.list = response.sessions; renderSessions(); sessionError(response.warnings.join('\n'));
    } catch (error) { $('session-status').textContent = ''; sessionError(error.message); }
  });
  $('session-search').addEventListener('input', renderSessions);
  $('session-search').addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
  $('session-list').addEventListener('change', showSession);
  $('session-link').addEventListener('change', () => { $('session-access-field').hidden = !$('session-link').checked; $('session-access').checked = false; });
  function openSessionRoom(id) { $('session-dialog').close(); if (room.view !== 'room') setView('room'); openRoom(id); }
  $('session-room').addEventListener('click', () => openSessionRoom(chosenSession().roomId));
  $('session-form').addEventListener('submit', async event => {
    event.preventDefault(); const item = chosenSession(); if (!item || sessions.busy) return;
    sessions.busy = true; $('session-start').disabled = true; sessionError(''); $('session-status').textContent = '대화를 가져오고 있습니다.';
    try {
      const { roomId } = await api('/api/sessions/import', { tool: item.tool, id: item.id, link: $('session-link').checked, access: $('session-access').checked ? 'write' : 'read' }, 'POST', 90000);
      openSessionRoom(roomId); void refresh();
    } catch (error) { $('session-status').textContent = ''; sessionError(error.message); }
    finally { sessions.busy = false; $('session-start').disabled = !chosenSession(); }
  });
  const desktop = matchMedia('(min-width: 1200px)');
  room.panelOpen = desktop.matches;
  function closeOverlay() {
    if (!desktop.matches && room.panelOpen) { room.panelOpen = false; renderRoomPanel(); }
  }
  desktop.addEventListener('change', () => { room.panelOpen = desktop.matches; renderRoomPanel(); });
  $('room-panel-toggle').addEventListener('click', () => { room.panelOpen = !room.panelOpen; renderRoomPanel(); });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#room-panel,#room-panel-toggle,dialog')) closeOverlay();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closeOverlay();
  });
  const memoInput = $('room-memo-input'), memoDrafts = new Map();
  let memoTimer, memoBase, memoDirty = false, savingMemo = null;
  function flushMemo() {
    clearTimeout(memoTimer);
    if (!room.id || !memoDirty || $('room-memo-form').hidden) return;
    const draft = {text:memoInput.value,base:memoBase};
    memoDrafts.set(room.id,draft);
    try {
      sessionStorage.setItem('room.memo.'+room.id,JSON.stringify(draft));
      $('memo-state').textContent = '이 탭에 임시 저장됨 · 공유 전';
    } catch (_) { $('memo-state').textContent = '임시 저장 실패 · 창을 닫기 전에 저장하세요.'; }
    syncMemoConflict();
  }
  function clearDraft(id) {
    memoDrafts.delete(id);
    try { sessionStorage.removeItem('room.memo.'+id); } catch (_) {}
  }
  function syncMemoConflict() {
    const memo = room.data?.memo;
    const conflict = !$('room-memo-form').hidden && memoBase !== (memo?.updatedAt || null);
    $('memo-conflict').hidden = !conflict;
    if (conflict) $('memo-conflict').querySelector('pre').textContent = memo?.text || '(빈 메모)';
    $('memo-save').textContent = conflict ? '내 초안으로 덮어쓰기' : '저장';
  }
  function editMemo(draft) {
    memoDirty = Boolean(draft);
    memoBase = draft ? draft.base : room.data.memo?.updatedAt || null;
    memoInput.value = draft ? draft.text : room.data.memo?.text ?? '## 목표\n\n## 결정\n\n## 할 일\n';
    $('room-memo-form').hidden = false; $('room-memo').hidden = true; $('room-memo-edit').hidden = true;
    $('memo-state').textContent = draft ? '임시 저장한 초안 복원됨' : '';
    syncMemoConflict();
  }
  function restoreMemo() {
    if (!$('room-memo-form').hidden) { syncMemoConflict(); return; }
    let draft = memoDrafts.get(room.id);
    if (!draft) try { draft = JSON.parse(sessionStorage.getItem('room.memo.'+room.id)); } catch (_) {}
    if (draft && typeof draft.text === 'string') editMemo(draft);
  }
  $('room-memo-edit').onclick = () => { editMemo(); memoInput.focus(); };
  memoInput.oninput = () => {
    memoDirty = true; $('memo-state').textContent = '저장되지 않음';
    clearTimeout(memoTimer); memoTimer = setTimeout(flushMemo,500);
  };
  $('room-memo-cancel').onclick = () => { clearTimeout(memoTimer); clearDraft(room.id); closeMemoEditor(); };
  $('memo-reload').onclick = () => { clearTimeout(memoTimer); clearDraft(room.id); editMemo(); };
  $('room-memo-form').onsubmit = async event => {
    event.preventDefault();
    if (savingMemo) return;
    if (!room.data) return;
    const id = room.id, text = memoInput.value, base = room.data.memo?.updatedAt || null;
    flushMemo();
    savingMemo = id; $('memo-state').textContent = '저장 중';
    try {
      const result = await roomPost('memo',{ text,base });
      if (id === room.id ? memoInput.value === text : memoDrafts.get(id)?.text === text) clearDraft(id);
      if (room.id !== id || !room.data) return;
      room.data.memo = result.memo;
      memoBase = result.memo.updatedAt;
      const saved = memoInput.value === text;
      if (saved) closeMemoEditor();
      else flushMemo();
      renderRoomPanel();
      if (saved) $('room-memo-edit').textContent = '저장됨 · 고치기';
    } catch (error) {
      if (room.id !== id || !room.data) return;
      if (error.status === 409) room.data.memo = error.memo;
      $('memo-state').textContent = error.message;
      syncMemoConflict();
    } finally { savingMemo = null; }
  };
  window.addEventListener('pagehide', () => { rememberPosition(); flushMemo(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { rememberPosition(); flushMemo(); }
  });
  setInterval(() => { if (roomRunning() && !document.hidden) renderRoomControls(); },1000);
  $('room-access').addEventListener('change', () => { const access = $('room-access').checked ? 'write' : 'read'; roomAction(async () => { try { await roomPost('settings', { access }); } finally { renderRoomPanel(); } }); });
  $('room-link-apply').addEventListener('click', () => { const projectId = $('room-link-project').value; if (projectId) roomAction(() => roomPost('settings', { projectId, access: 'read' })); });
  $('sidebar-new-project').addEventListener('click', () => { closeMobileSidebar(); showProjectEditor(null); });
  $('sidebar-toggle').addEventListener('click', toggleSidebar);
  $('sidebar-close').addEventListener('click', toggleSidebar);
  $('sidebar-backdrop').addEventListener('click', () => setMobileSidebar(false));
  matchMedia('(max-width: 900px)').addEventListener('change', () => setMobileSidebar(false));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.body.classList.contains('sidebar-open')) { setMobileSidebar(false); $('sidebar-toggle').focus(); } });
  const updateDetails = $('app-update');
  updateDetails.addEventListener('keydown', event => {
    if (event.key === 'Escape' && updateDetails.open) {
      updateDetails.open = false;
      updateDetails.querySelector('summary').focus();
    }
  });
  document.addEventListener('pointerdown', event => { if (updateDetails.open && !updateDetails.contains(event.target)) updateDetails.open = false; });
  $('app-update-check').addEventListener('click', () => checkAppUpdate());
  $('app-update-apply').addEventListener('click', applyAppUpdate);
  $('task').addEventListener('input', () => { resizeComposer(); draftForCurrent(); });
  $('task').addEventListener('keydown', event => { if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || $('start').disabled) return; event.preventDefault(); $('run-form').requestSubmit(); });
  $('read-only').addEventListener('change', () => { draftForCurrent(); renderComposerOptions(); });
  $('rounds').addEventListener('change', () => { renderMode(); draftForCurrent(); });
  for(const provider of ['codex','claude'])for(const field of ['model','effort'])$(provider+'-'+field).addEventListener('change',()=>changeModelChoice(provider,field));
  $('reload-models').addEventListener('click',()=>loadModelOptions(true));
  $('collaboration-toggle').addEventListener('click',()=>{state.collaborationCollapsed=!state.collaborationCollapsed;renderCollaboration(state.run);});
  for(const id of ['codex-picker','claude-picker','model-help','run-info']){
    const details=$(id);
    details.addEventListener('toggle',()=>{
      if(details.open)for(const other of ['codex-picker','claude-picker','model-help'])if(other!==id)$(other).open=false;
    });
    details.addEventListener('keydown',event=>{if(event.key==='Escape'){details.open=false;details.querySelector('summary').focus();}});
    document.addEventListener('pointerdown',event=>{if(details.open&&!details.contains(event.target))details.open=false;});
  }
  $('project-new').addEventListener('click', () => showProjectEditor(null));
  $('project-edit').addEventListener('click', () => showProjectEditor(selectedProject()));
  $('project-cancel').addEventListener('click', closeProjectEditor);
  $('project-form').addEventListener('input', () => { state.projectDirty = true; $('project-delete').dataset.confirm = ''; $('project-delete').textContent = '등록 삭제'; projectError(''); updateControls(); });
  $('project-form').addEventListener('submit', async event => {
    event.preventDefault(); if (state.projectBusy || isActive(state.activeRun)) return;
    const payload = projectPayload();
    if (!payload.workDir) { projectError('작업할 폴더를 선택해주세요.'); return; }
    state.projectBusy = true; projectError(''); updateControls();
    try {
      const id = state.editingProjectId;
      const response = await api(id ? '/api/projects/' + encodeURIComponent(id) : '/api/projects', payload, id ? 'PUT' : 'POST');
      const project = response.project; if (!project || !project.id) throw new Error('저장한 프로젝트 정보를 받지 못했습니다. 다시 확인해주세요.');
      await api('/api/projects/' + encodeURIComponent(project.id) + '/select', {});
      state.projects = [...state.projects.filter(item => item.id !== project.id), project]; useProject(project.id); closeProjectEditor();
      state.projectSignature = ''; renderProject();
      if (room.view === 'room') { await refresh(); chooseRoomProject(project.id); }
    } catch (error) { projectError(error.message); }
    finally { state.projectBusy = false; updateControls(); await refresh(); }
  });
  $('project-select').addEventListener('change', () => selectProject($('project-select').value));
  $('project-delete').addEventListener('click', async () => {
    const id = state.editingProjectId; if (!id || state.projectBusy || isActive(state.activeRun)) return;
    if ($('project-delete').dataset.confirm !== 'yes') { $('project-delete').dataset.confirm = 'yes'; $('project-delete').textContent = '등록만 삭제 확인'; projectError('프로젝트 등록 설정만 삭제합니다. 작업 폴더, 원본 파일, 작업 기록은 삭제하지 않습니다. 계속하려면 「등록만 삭제 확인」을 눌러주세요.'); return; }
    state.projectBusy = true; updateControls();
    try { await api('/api/projects/' + encodeURIComponent(id), {}, 'DELETE'); closeProjectEditor(); await loadProjects(); }
    catch (error) { projectError(error.message); }
    finally { state.projectBusy = false; updateControls(); await refresh(); }
  });
  $('pick-workdir').addEventListener('click', () => pickPath('folder', 'project-workdir', false));
  $('pick-source-file').addEventListener('click', () => pickPath('source', 'project-source', false));
  $('pick-source-folder').addEventListener('click', () => pickPath('folder', 'project-source', false));
  $('pick-rules').addEventListener('click', () => pickPath('rules', 'project-rules', true));
  window.addEventListener('beforeunload', event => { if (state.projectDirty) { event.preventDefault(); event.returnValue = ''; } });
  $('run-form').addEventListener('submit', async (event) => {
    event.preventDefault(); if (state.requestBusy || isActive(state.activeRun) || state.projectBusy) return;
    if (state.mode === 'project' && !projectIsValid(selectedProject())) { inlineError('프로젝트 설정을 저장하고 선택해주세요.'); $('project-select').focus(); return; }
    const goal = isGoalComposer();
    const task = $('task').value.trim(); if (!task) { inlineError(state.mode === 'question' ? '질문을 입력해주세요.' : goal ? '만들 결과물의 목표를 입력해주세요.' : '이번에 수정할 내용을 입력해주세요.'); $('task').focus(); return; }
    const submittedDraftKey=draftKey(), submittedText=$('task').value;
    if(!modelSettingsReady()) {inlineError('모델 목록을 확인한 뒤 두 AI의 모델과 추론 강도를 선택해주세요.');return;}
    inlineError(''); state.requestBusy = true; updateControls();
    try {
      const project = selectedProject(), rounds = Number($('rounds').value), question = state.mode === 'question';
      const payload = question ? { mode: 'question', task, rounds } : { mode: 'project', projectId: project.id, task };
      if (goal) payload.workflow = 'goal';
      else if (!question) Object.assign(payload, { rounds, readOnly: $('read-only').checked });
      payload.modelSettings=JSON.parse(JSON.stringify(state.modelSettings));
      const response = await api('/api/run', payload);
      if (!response.runId) throw new Error('요청 번호를 받지 못했습니다. 최근 기록을 확인해주세요.');
      if(draftKey()===submittedDraftKey && $('task').value===submittedText){$('task').value='';resizeComposer();draftForCurrent();}
      state.selectedId = response.runId; state.newConversation = false;
      state.activeRun = { id: response.runId, mode: state.mode, projectId: question ? null : project.id, projectName: question ? '일반 질문' : project.name, task, status: 'queued', phase: question ? 'plan' : 'prepare', rounds, modelSettings:payload.modelSettings };
      if (goal) state.activeRun.workflow = 'goal';
      state.eventsSignature = ''; state.resultSignature = ''; renderRun(state.activeRun);
    }
    catch (error) { inlineError(error.message); }
    finally { state.requestBusy = false; updateControls(); await refresh(); }
  });
  $('stop').addEventListener('click', async () => {
    const runId = state.activeRun && (state.activeRun.id || state.activeRun.runId); if (!runId || state.requestBusy) return;
    inlineError(''); state.requestBusy = true; updateControls();
    try { await api('/api/stop', { runId }); state.activeRun.status = 'stopping'; if (state.selectedId === runId) renderProgress(state.activeRun); }
    catch (error) { inlineError(error.message); }
    finally { state.requestBusy = false; updateControls(); await refresh(); }
  });
  $('diagnose').addEventListener('click', async () => {
    if (state.diagnosing || isActive(state.activeRun)) return;
    state.diagnosing = true; inlineError(''); updateControls();
    try { const response = await api('/api/diagnose', {}); renderTools(response.tools || response); setOnline(true); }
    catch (error) { inlineError(error.message); }
    finally { state.diagnosing = false; updateControls(); await Promise.all([refresh(),loadModelOptions()]); }
  });
  $('claude-login').addEventListener('click', async () => {
    if (state.loggingIn || isActive(state.activeRun)) return;
    state.loggingIn = true; inlineError(''); $('login-message').hidden = true; updateControls();
    try { const response = await api('/api/login/claude', {}); $('login-message').textContent = response.message || '브라우저에서 Claude 로그인을 완료해주세요. 완료되면 연결 상태를 다시 확인합니다.'; $('login-message').hidden = false; }
    catch (error) { inlineError(error.message); }
    finally { state.loggingIn = false; updateControls(); await refresh(); }
  });
  for (const button of document.querySelectorAll('.log-filter')) button.addEventListener('click', () => { state.filter = button.dataset.filter; for (const item of document.querySelectorAll('.log-filter')) { item.classList.toggle('is-active', item === button); item.setAttribute('aria-pressed', String(item === button)); } renderEvents(state.run, true); });
  $('follow').addEventListener('change', () => { if ($('follow').checked) $('activity-log').scrollTop = $('activity-log').scrollHeight; });
  $('load-preview').addEventListener('click', () => {
    const url = sameOriginUrl(state.run && state.run.result && state.run.result.outputUrl); if (!url || !/\.(png|jpe?g|gif|webp|bmp)(?:\?|$)/i.test(url)) return;
    $('preview-container').hidden = false; $('preview-loading').hidden = false; $('load-preview').disabled = true;
    $('preview').src = url; $('preview-container').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  $('preview').addEventListener('load', () => { if ($('preview').getAttribute('src')) $('preview-loading').hidden = true; });
  $('close-preview').addEventListener('click', clearPreview);
  $('copy-answer').addEventListener('click', async () => {
    const text = state.run && state.run.result && state.run.result.answer; if (!text) return;
    try { await navigator.clipboard.writeText(String(text)); $('copy-status').textContent = '복사했습니다.'; }
    catch (_) { $('copy-status').textContent = '복사하지 못했습니다. 답변을 선택해 Ctrl+C로 복사해주세요.'; }
  });
  $('download-answer').addEventListener('click', () => {
    const text = state.run && state.run.result && state.run.result.answer; if (!text) return;
    const url = URL.createObjectURL(new Blob([String(text)], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = '조박사-답변.md'; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  restoreUpdateDrafts(); setMobileSidebar(false);
  let savedView; try { savedView = localStorage.getItem(roomViewKey); } catch (_) { /* Use the default view. */ }
  let restoredId;
  try { restoredId = localStorage.getItem(lastRoomKey); } catch (_) {}
  setView(savedView === 'work' ? 'work' : 'room');
  openRoom(/^[a-f0-9-]{36}$/.test(restoredId) ? restoredId : null);
  connectRoomList();
  renderRun(null); refresh(); loadModelOptions();
  setInterval(() => { if (!document.hidden) refresh(); }, 2000);
})();

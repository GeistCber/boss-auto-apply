(() => {
  'use strict';

  const S = window.BossShared;
  const K = S.STORAGE_KEYS;
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const isFull = new URLSearchParams(location.search).get('full') === '1';

  const state = {
    config: S.normalizeConfig(null),
    run: S.emptyRunState(),
    history: S.normalizeHistory(null),
    scheduleState: {},
  };

  let hydrating = true;
  let saveTimer = null;
  let saveSequence = 0;
  let armedButton = null;
  let armedTimer = null;
  let logRenderKey = '';
  let feedbackTimer = null;
  let startingLimit = false;
  let incompatible = false;
  const roles = window.BossRoleEditor({ state, saveConfig, switchTab, dirty: () => saveTimer !== null });

  if (isFull) {
    document.body.classList.add('is-full');
    $('openFull').classList.add('hidden');
  }

  init().catch((error) => {
    setFeedback(`面板初始化失败：${error && error.message ? error.message : error}`, 'error');
  });

  async function init() {
    populateCities();
    renderSuggestionChips();
    bindEvents();
    await loadState();
    const worker = await send({ type:'PING' });
    incompatible = !worker?.backgroundWait || !S.BUILD || worker.build!==S.BUILD ||
      chrome.runtime.getManifest().version!==S.BUILD;
    roles.init();
    hydrateForm();
    $('includeClosing').dispatchEvent(new Event('change'));
    hydrating = false;
    updateDynamic();
    let day = S.todayKey(new Date());
    setInterval(() => {
      const now = S.todayKey(new Date());
      if (day !== now) { day = now; updateDynamic(); }
    }, 30000);
    if (incompatible) {
      setFeedback('后台与界面版本不一致，请到 edge://extensions/ 重新加载扩展。','error');
      return;
    }
    if (isFull) {
      globalThis.checkJobWorker().catch(() => {});
      setInterval(() => {
        if (state.run.active && state.run.source === 'until_limit') {
          globalThis.checkJobWorker().catch(() => {});
        }
      }, 15000);
    }
  }

  async function loadState() {
    const stored = await chrome.storage.local.get([K.config, K.runState, K.history, K.scheduleState, K.platformLimitDay]);
    state.platformLimitDay = stored[K.platformLimitDay];
    state.config = S.normalizeConfig(stored[K.config]);
    state.run = S.normalizeRunState(stored[K.runState]);
    state.history = S.normalizeHistory(stored[K.history]);
    state.scheduleState = stored[K.scheduleState] && typeof stored[K.scheduleState] === 'object'
      ? stored[K.scheduleState]
      : {};
    if (!Number.isFinite(state.scheduleState.dueAt)) {
      state.scheduleState.dueAt = S.nextOccurrence(state.config.schedule.time, new Date()).getTime();
    }
  }

  async function refreshState() {
    const stored = await chrome.storage.local.get([K.runState, K.history, K.scheduleState, K.platformLimitDay]);
    state.platformLimitDay = stored[K.platformLimitDay];
    state.run = S.normalizeRunState(stored[K.runState]);
    state.history = S.normalizeHistory(stored[K.history]);
    if (stored[K.scheduleState] && typeof stored[K.scheduleState] === 'object') {
      state.scheduleState = stored[K.scheduleState];
    }
    updateDynamic();
  }

  function populateCities() {
    const select = $('citySelect');
    const previous = select.value;
    select.textContent = '';
    for (const city of S.CITIES) {
      const option = document.createElement('option');
      option.value = city.name;
      option.textContent = `${city.name}（${city.code}）`;
      select.appendChild(option);
    }
    const custom = document.createElement('option');
    custom.value = '__custom__';
    custom.textContent = '自定义城市（手动填编码）';
    select.appendChild(custom);
    if (previous) select.value = previous;
  }

  function toggleToken(input, tag) {
    if (!input) return;
    const list = S.parseKeywords(input.value);
    const key = S.norm(tag);
    const index = list.findIndex((item) => S.norm(item) === key);
    if (index >= 0) list.splice(index, 1);
    else list.push(tag);
    input.value = list.join(', ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function renderSuggestionChips() {
    const build = (container, targetResolver) => {
      container.textContent = '';
      for (const tag of S.TAG_SUGGESTIONS) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip';
        button.dataset.tag = tag;
        button.textContent = tag;
        button.addEventListener('click', () => {
          if (hydrating) return;
          toggleToken(targetResolver(), tag);
          updateChipStates();
          scheduleSave(0);
        });
        container.appendChild(button);
      }
    };
    build($('tagChips'), () => $('tagsInclude'));
    build($('resumeChips'), () => {
      const rules = getResumeRowElements();
      if (!rules.length) return null;
      return rules[rules.length - 1].querySelector('[data-role="resume-tags"]');
    });
  }

  function getResumeRowElements() {
    return Array.from($('resumeRules').querySelectorAll('.resume-row'));
  }

  function updateChipStates() {
    const tagSet = new Set(S.parseKeywords($('tagsInclude').value).map(S.norm));
    for (const chip of $('tagChips').querySelectorAll('.chip')) {
      chip.classList.toggle('is-on', tagSet.has(S.norm(chip.dataset.tag || '')));
    }
    const rows = getResumeRowElements();
    const lastInput = rows.length ? rows[rows.length - 1].querySelector('[data-role="resume-tags"]') : null;
    const resumeSet = new Set(S.parseKeywords(lastInput ? lastInput.value : '').map(S.norm));
    for (const chip of $('resumeChips').querySelectorAll('.chip')) {
      chip.classList.toggle('is-on', resumeSet.has(S.norm(chip.dataset.tag || '')));
    }
  }

  function addResumeRule(rule) {
    const container = $('resumeRules');
    const row = document.createElement('div');
    row.className = 'resume-row';

    const tagsField = document.createElement('div');
    tagsField.className = 'field';
    const tagsLabel = document.createElement('label');
    tagsLabel.textContent = '简历标签（任一命中）';
    const tagsInput = document.createElement('input');
    tagsInput.type = 'text';
    tagsInput.dataset.role = 'resume-tags';
    tagsInput.placeholder = '如：CAD, 机械制图';
    tagsInput.value = rule && Array.isArray(rule.tags) ? rule.tags.join(', ') : '';
    tagsField.append(tagsLabel, tagsInput);

    const nameField = document.createElement('div');
    nameField.className = 'field';
    const nameLabel = document.createElement('label');
    nameLabel.textContent = 'BOSS 里的简历名称';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.dataset.role = 'resume-name';
    nameInput.placeholder = '如：CAD方向简历';
    nameInput.value = rule && rule.resumeName ? rule.resumeName : '';
    nameField.append(nameLabel, nameInput);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-resume';
    remove.title = '移除这一组';
    remove.setAttribute('aria-label', '移除这一组简历方案');
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      const rows = getResumeRowElements();
      if (rows.length <= 1) {
        row.querySelectorAll('input').forEach((input) => { input.value = ''; });
      } else {
        row.remove();
      }
      updateChipStates();
      scheduleSave(0);
    });

    row.append(tagsField, nameField, remove);
    container.appendChild(row);
    updateChipStates();
  }

  function hydrateForm() {
    hydrating = true;
    const cfg = state.config;
    populateCities();
    $('quickMode').checked = cfg.quickMode;
    $('quickTarget').value = String(cfg.quickTarget);
    document.querySelectorAll('[name="degree"]').forEach(el => { el.checked = cfg.degrees.includes(el.value); });
    updateMode();
    const knownCity = Object.prototype.hasOwnProperty.call(S.CITY_MAP, cfg.search.city);
    if (knownCity) {
      $('citySelect').value = cfg.search.city;
      $('customCityInput').classList.add('hidden');
      $('customCityInput').value = '';
    } else {
      $('citySelect').value = '__custom__';
      $('customCityInput').classList.remove('hidden');
      $('customCityInput').value = cfg.search.city === '自定义城市' ? '' : cfg.search.city;
    }
    $('cityCodeInput').value = cfg.search.cityCode;
    const extraNames = (cfg.search.cities || [])
      .filter((item) => !(item.city === cfg.search.city && item.cityCode === cfg.search.cityCode))
      .map((item) => item.city || item.cityCode);
    $('extraCities').value = extraNames.join(', ');
    $('searchKeywords').value = cfg.search.keywords.join(', ');
    $('districts').value = cfg.filters.location.districts.join(', ');
    $('excludeDistricts').value = cfg.filters.location.excludeDistricts.join(', ');
    $('addressInclude').value = cfg.filters.location.addressInclude.join(', ');
    $('addressExclude').value = cfg.filters.location.addressExclude.join(', ');
    $('tagsMode').value = cfg.filters.tags.mode;
    $('tagsInclude').value = cfg.filters.tags.include.join(', ');
    $('tagsExclude').value = cfg.filters.tags.exclude.join(', ');
    $('contentMode').value = cfg.filters.content.mode;
    $('contentInclude').value = cfg.filters.content.include.join(', ');
    $('contentExclude').value = cfg.filters.content.exclude.join(', ');

    $('resumeRules').textContent = '';
    for (const rule of cfg.filters.resume.rules) addResumeRule(rule);
    if (!getResumeRowElements().length) addResumeRule({ tags: [], resumeName: '' });
    $('fallbackResumeName').value = cfg.filters.resume.fallbackResumeName;
    $('requireResumeMatch').checked = Boolean(cfg.filters.resume.requireMatch);
    $('useNewestResume').checked = Boolean(cfg.filters.resume.useNewest);
    $('greetingMode').value = cfg.greeting.mode;
    $('includeClosing').checked = cfg.greeting.includeClosing;
    $('autoFollow').checked = cfg.autoFollow;
    $('autoFollow').disabled = cfg.greeting.mode !== 'auto';

    $('enabled').checked = Boolean(cfg.enabled);
    $('scheduleTime').value = cfg.schedule.time;
    $('dailyMax').value = String(cfg.limits.dailyMax);
    $('dryRunMax').value = String(cfg.limits.dryRunMax);
    $('minSeconds').value = String(cfg.delays.minSeconds);
    $('maxSeconds').value = String(cfg.delays.maxSeconds);
    $('consecutiveFailures').value = String(cfg.limits.consecutiveFailures);
    $('maxScrollAttempts').value = String(cfg.limits.maxScrollAttempts);
    $('pageSeconds').value = String(cfg.delays.pageSeconds);
    $('detailSeconds').value = String(cfg.delays.detailSeconds);
    $('skipHeadhunter').checked = Boolean(cfg.filters.skipHeadhunter);
    $('activeWithinDays').value = String(cfg.filters.activeWithinDays);
    updateChipStates();
    hydrating = false;
  }

  function collectResumeRules() {
    const rows = getResumeRowElements();
    const rules = rows.map((row) => ({
      tags: row.querySelector('[data-role="resume-tags"]').value,
      resumeName: row.querySelector('[data-role="resume-name"]').value,
    }));
    return rules.length ? rules : [{ tags: '', resumeName: '' }];
  }

  function collectConfig() {
    const prev = state.config;
    const cityValue = $('citySelect').value;
    const city = cityValue === '__custom__'
      ? ($('customCityInput').value.trim() || '自定义城市')
      : cityValue;
    const primaryCode = $('cityCodeInput').value.trim();
    const extraNames = S.parseKeywords($('extraCities').value);
    const extraLocations = extraNames.map((name) => ({ city: name, cityCode: S.CITY_MAP[name] || '' }));
    return S.normalizeConfig({
      roleBook: roles.book(),
      enabled: $('enabled').checked,
      quickMode: $('quickMode').checked,
      quickTarget: $('quickTarget').value,
      degrees: [...document.querySelectorAll('[name="degree"]:checked')].map(el => el.value),
      greeting: { mode: $('greetingMode').value, includeClosing: $('includeClosing').checked },
      autoFollow: $('autoFollow').checked && $('greetingMode').value === 'auto',
      schedule: { time: $('scheduleTime').value },
      search: {
        city,
        cityCode: primaryCode,
        cities: [{ city, cityCode: primaryCode }, ...extraLocations],
        keywords: $('searchKeywords').value,
      },
      filters: {
        tags: { include: $('tagsInclude').value, exclude: $('tagsExclude').value, mode: $('tagsMode').value },
        content: { include: $('contentInclude').value, exclude: $('contentExclude').value, mode: $('contentMode').value },
        location: {
          districts: $('districts').value,
          excludeDistricts: $('excludeDistricts').value,
          addressInclude: $('addressInclude').value,
          addressExclude: $('addressExclude').value,
        },
        resume: {
          rules: collectResumeRules(),
          fallbackResumeName: $('fallbackResumeName').value,
          requireMatch: $('requireResumeMatch').checked,
          useNewest: $('useNewestResume').checked,
        },
        skipHeadhunter: $('skipHeadhunter').checked,
        activeWithinDays: $('activeWithinDays').value,
      },
      limits: {
        dailyMax: $('dailyMax').value,
        dryRunMax: $('dryRunMax').value,
        consecutiveFailures: $('consecutiveFailures').value,
        maxScrollAttempts: $('maxScrollAttempts').value,
      },
      delays: {
        minSeconds: $('minSeconds').value,
        maxSeconds: $('maxSeconds').value,
        pageSeconds: $('pageSeconds').value,
        detailSeconds: $('detailSeconds').value,
      },
    });
  }

  function handleCityChange() {
    const value = $('citySelect').value;
    if (value === '__custom__') {
      $('customCityInput').classList.remove('hidden');
      if (!S.CITY_MAP[state.config.search.city] && state.config.search.city !== '自定义城市') {
        $('customCityInput').value = state.config.search.city;
      }
      if (S.CITY_MAP[state.config.search.city]) $('cityCodeInput').value = '';
    } else {
      $('customCityInput').classList.add('hidden');
      $('cityCodeInput').value = S.CITY_MAP[value] || '';
    }
  }

  function updateMode() {
    const quick = $('quickMode').checked;
    $('untilLimitBtn').hidden = !quick || state.run.active;
    $('startBtn').className = quick ? 'btn btn-soft' : 'btn btn-primary';
    $('startBtn').textContent = quick ? '投 ' + $('quickTarget').value + ' 个' : '开始详细投递';
    $('dryBtn').textContent = quick ? '仅筛选' : '仅试运行';
    $('quickSteps').hidden = $('quickRules').hidden = !quick;
    $('detailHint').hidden = quick;
    for (const id of ['addressInclude', 'addressExclude', 'contentInclude', 'contentExclude', 'contentMode']) {
      $(id).closest('.field, .mini-select').hidden = quick;
    }
    $('contentInclude').closest('.card').hidden = quick;
  }

  function onFormChanged(event) {
    if (hydrating) return;
    if (event.target.closest('#singleBox, #singleResult, #listActions, #tab-roles')) return;
    if (event.target === $('quickMode')) updateMode();
    if (event.target === $('greetingMode')) {
      $('autoFollow').disabled = $('greetingMode').value !== 'auto';
      if ($('autoFollow').disabled) $('autoFollow').checked = false;
    }
    if (event.target === $('citySelect')) handleCityChange();
    if (event.target && event.target.closest && event.target.closest('#resumeRules')) updateChipStates();
    updateChipStates();
    scheduleSave(350);
  }

  function scheduleSave(delay) {
    if (hydrating) return;
    clearTimeout(saveTimer);
    setSaveStatus('正在保存…', false);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveConfig().catch(() => setSaveStatus('保存失败，请重试', false));
    }, typeof delay === 'number' ? delay : 350);
  }

  async function saveConfig() {
    if (hydrating) return state.config;
    state.config = collectConfig();
    const seq = ++saveSequence;
    await chrome.storage.local.set({ [K.config]: state.config });
    let response = null;
    try {
      response = await chrome.runtime.sendMessage({ type: 'CONFIG_UPDATED' });
    } catch (_error) {
      response = null;
    }
    if (response && response.ok && Number.isFinite(response.dueAt)) {
      state.scheduleState = { ...state.scheduleState, dueAt: response.dueAt };
    }
    if (seq === saveSequence) {
      const now = new Date();
      setSaveStatus(`已自动保存 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`, true);
    }
    updateScheduleDisplay();
    updateHero();
    return state.config;
  }

  function setSaveStatus(text, saved) {
    const el = $('saveStatus');
    el.textContent = text;
    el.classList.toggle('is-saved', Boolean(saved));
  }

  function setFeedback(message, kind) {
    const el = $('feedback');
    el.textContent = message || '';
    el.classList.remove('is-error', 'is-success');
    if (kind === 'error') el.classList.add('is-error');
    if (kind === 'success') el.classList.add('is-success');
    clearTimeout(feedbackTimer);
    if (message && kind !== 'error') {
      feedbackTimer = setTimeout(() => {
        if (el.textContent === message) {
          el.textContent = '';
          el.classList.remove('is-error', 'is-success');
        }
      }, 7000);
    }
  }

  function switchTab(name) {
    if (!roles.canLeave(name)) return;
    for (const button of document.querySelectorAll('.tab')) {
      const active = button.dataset.tab === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const panel of document.querySelectorAll('.tab-panel')) {
      panel.classList.toggle('is-active', panel.id === `tab-${name}`);
    }
    if (name === 'logs') {
      const list = $('logList');
      list.scrollTop = list.scrollHeight;
    }
  }

  function bindEvents() {
    $('probeCard').hidden=!isFull;
    $('probeList').addEventListener('click',()=>probeList(false));
    $('probeAll').addEventListener('click',()=>probeList(true));
    $('probeStop').addEventListener('click',()=>{cancelProbe=true;});
    $('openStudio').addEventListener('click',async()=>{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      const target=tab?.url?.startsWith('https://') && !/(^|\.)zhipin\.com$/i.test(new URL(tab.url).hostname)
        ? '?tab='+tab.id : '';
      await chrome.tabs.create({url:chrome.runtime.getURL('studio/index.html'+target)});
    });
    $('reloadOnly').addEventListener('click', () => reloadIdle().catch(e=>setFeedback(e.message,'error')));
    $('auditOnly').addEventListener('click', () => reviewMissing(false));
    $('auditMissing').addEventListener('click', () => armThenRun('auditMissing', () => reviewMissing(true)));
    $('reloadContinue').addEventListener('click', () => reloadContinue().catch(error => setFeedback(error.message, 'error')));
    $('applyList').addEventListener('click', () => startRun(false, true));
    $('exportCandidates').addEventListener('click', () => {
      const rows = (state.run.pool || state.run.candidates || []).map(candidateFields);
      if (rows.length) downloadCsv('BOSS候选职位', ['职位名','公司','区域','经验','学历','技能标签'], rows);
    });
    $('checkReceipt').addEventListener('click', () => checkReceipt(state.history.records.at(-1)));
    $('singleBox').addEventListener('toggle', () => {
      if (!$('singleBox').open) return;
      $('singleQuery').replaceChildren(...S.buildQueue(state.config).queries.map(q => new Option(q.label, q.url)));
    });
    $('previewOne').addEventListener('click', async () => {
      const match = $('singleUrl').value.trim().match(/^https:\/\/www\.zhipin\.com\/job_detail\/([\w~-]+)\.html(?:[?#].*)?$/i);
      if (!match) return setFeedback('请粘贴完整的 BOSS 职位链接。', 'error');
      const result = await send({ type: 'PREVIEW_ONE', url: $('singleQuery').value, jobId: match[1] });
      if (!result?.ok) setFeedback(result?.message || '请重新加载扩展后再核对。', 'error');
    });
    for (const button of document.querySelectorAll('.tab')) {
      button.addEventListener('click', () => switchTab(button.dataset.tab));
    }
    $('openFull').addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?full=1') });
    });
    $('untilLimitBtn').addEventListener('click', startUntilLimit);
    $('startBtn').addEventListener('click', () => { startRun(false); });
    $('dryBtn').addEventListener('click', () => { startRun(true); });
    $('stopBtn').addEventListener('click', () => { stopRun(); });
    $('addResumeRule').addEventListener('click', () => {
      addResumeRule({ tags: [], resumeName: '' });
      const rows = getResumeRowElements();
      const last = rows[rows.length - 1];
      if (last) last.querySelector('[data-role="resume-tags"]').focus();
      scheduleSave(0);
    });
    app.addEventListener('input', onFormChanged);
    app.addEventListener('change', onFormChanged);
    $('exportHistory').addEventListener('click', exportHistoryCsv);
    $('resetToday').addEventListener('click', () => armThenRun('resetToday', resetToday));
    $('clearHistory').addEventListener('click', () => armThenRun('clearHistory', clearHistory));

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      let changed = false;
      if (changes[K.platformLimitDay]) {
        state.platformLimitDay = changes[K.platformLimitDay].newValue;
        changed = true;
      }
      if (changes[K.config]?.newValue && !hydrating) {
        const incoming = S.normalizeConfig(changes[K.config].newValue);
        if (JSON.stringify(incoming) !== JSON.stringify(state.config)) {
          const conflict=saveTimer !== null;
          clearTimeout(saveTimer);
          saveTimer=null;
          state.config=incoming;
          roles.sync(incoming.roleBook);
          hydrateForm();
          if(conflict) setFeedback('另一窗口已修改设置，已加载最新保存值，请核对后再启动。','error');
          changed = true;
        }
      }
      if (changes[K.runState]) {
        state.run = S.normalizeRunState(changes[K.runState].newValue);
        changed = true;
      }
      if (changes[K.history]) {
        state.history = S.normalizeHistory(changes[K.history].newValue);
        changed = true;
      }
      if (changes[K.scheduleState] && changes[K.scheduleState].newValue) {
        state.scheduleState = changes[K.scheduleState].newValue;
        changed = true;
      }
      if (changed) updateDynamic();
    });
  }

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      return { ok: false, message: `无法连接后台：${error && error.message ? error.message : error}` };
    }
  }

  async function startUntilLimit() {
    if (!roles.canLeave()) return;
    if (hydrating || startingLimit || state.run.active || !$('quickMode').checked) return;
    const cfg = collectConfig();
    const validation = S.validateConfigForRun(S.quickConfig(cfg));
    if (!validation.ok || !cfg.degrees.length) {
      switchTab('filters');
      return setFeedback(validation.message || '请至少选择一种学历。', 'error');
    }
    // 第一次异步操作就把启动请求交给后台，以便点击后立即关闭面板。
    const pendingConfig = saveTimer !== null ? cfg : null;
    clearTimeout(saveTimer);
    saveTimer = null;
    startingLimit = true;
    updateHero();
    try {
      const result = await send({ type: 'START_UNTIL_LIMIT', pendingConfig });
      if (!result?.ok) {
        if (pendingConfig) scheduleSave(0);
        return setFeedback(result?.message || '启动失败，请检查扩展。', 'error');
      }
      if (pendingConfig) {
        state.config = cfg;
        setSaveStatus('已自动保存', true);
      }
      switchTab('logs');
      setFeedback('已启动连续投递，可关闭面板。', 'success');
      await refreshState();
    } finally {
      startingLimit = false;
      updateHero();
    }
  }

  async function startRun(dryRun, onlyList = false) {
    if (!roles.canLeave()) return;
    const previewId = state.run.runId;
    if (onlyList || $('quickMode').checked) {
      const goal = Number($('quickTarget').value);
      if (!Number.isInteger(goal) || goal < 1 || goal > 500 || !document.querySelector('[name="degree"]:checked')) {
        switchTab('filters');
        return setFeedback('请填写 1–500 的整数目标并至少选择一种学历。', 'error');
      }
    }
    clearTimeout(saveTimer);
    saveTimer = null;
    let cfg;
    try {
      cfg = await saveConfig();
    } catch (error) {
      setFeedback(`保存设置失败：${error && error.message ? error.message : error}`, 'error');
      return;
    }
    const validation = S.validateConfigForRun(cfg.quickMode ? S.quickConfig(cfg) : cfg);
    if (!validation.ok) {
      setFeedback(validation.message, 'error');
      switchTab('filters');
      return;
    }
    setFeedback(dryRun ? '正在启动试运行…' : '正在打开 BOSS 并启动投递…', 'success');
    const response = await send(onlyList ?
      { type: 'APPLY_LIST', previewId, links: $('legacyLinks').value } :
      { type: cfg.quickMode ? 'START_QUICK' : 'START_RUN', dryRun: Boolean(dryRun) });
    if (!response || !response.ok) {
      setFeedback((response && response.message) || '启动失败，请稍后重试。', 'error');
      await refreshState();
      return;
    }
    if (cfg.quickMode) switchTab('logs');
    setFeedback(
      dryRun
        ? '试运行已启动：只做筛选和记录，不会点击“立即沟通”。'
        : '投递已启动：可以关闭本弹窗，后台会继续执行。',
      'success',
    );
    setTimeout(refreshState, 250);
  }

  let cancelProbe=false;
  async function probeList(all=false) {
    const button=$('probeList'),status=$('probeResult');
    if(!isFull || button.disabled || incompatible)return;
    cancelProbe=false;
    button.disabled=$('probeAll').disabled=true;
    $('probeStop').hidden=false;
    $('probeRows').replaceChildren();
    $('probeDetails').hidden=true;
    let page,target,completed=0,total=0,failures=0,scanned=0;
    const matches=new Set(), prior=new Set(), identified=new Set();
    const show=(msg)=>{
      status.textContent=msg;
      if(all) document.title='BOSS 自动投递助手 v'+S.BUILD+' · 只读 '+completed+'/'+total+
        ' · 卡片 '+scanned+' · 去重后 '+identified.size+' · 已处理 '+prior.size+
        ' · 符合 '+matches.size+' · 异常 '+failures+' · '+msg.slice(0,40);
    };
    const guard=()=>{
      if(cancelProbe||state.run.active)throw Error('已停止检测');
    };
    try{
      if(state.run.active || (saveTimer!==null && JSON.stringify(collectConfig())!==JSON.stringify(state.config)))
        throw Error('请等当前任务结束且设置已保存。');
      const cfg=S.quickConfig(state.config), check=S.validateConfigForRun(cfg);
      if(!check.ok || !cfg.degrees.length) throw Error(check.message||'请先选择学历。');
      const queue=S.buildQueue(cfg).queries;
      const preferred=queue.find(q=>q.url===state.run.queue?.[state.run.queueIndex]?.url)||queue[0];
      const targets=all?queue:[preferred];
      total=targets.length;
      const materials=(await MaterialVault.list()).filter(m=>m.kind==='text'&&m.auto&&m.enabled&&m.platform!=='form');
      const seen=Object.fromEntries(Object.entries(state.history.seen).map(([k,v])=>[k,{status:v.status}]));
      const panel=await chrome.tabs.getCurrent();
      for(const item of targets){
        guard();
        if(page){
          for(let n=0;n<cfg.delays.minSeconds;n++){
            await send({type:'WAIT_FOR_UI',ms:1000});
            guard();
          }
          const old=await chrome.tabs.get(page.id);
          if(old.active||old.windowId!==panel.windowId||old.pendingUrl||S.requiresVerification(old.url)||
             !S.urlMatchesJobQuery(old.url,target.url))throw Error('工作页状态变化，已停止检测');
        }
        target=item;
        if(!S.isBossJobUrl(target.url)||S.requiresVerification(target.url))throw Error('搜索地址无效');
        show('正在检查 '+target.label+' …');
        if(!page)page=await chrome.tabs.create({windowId:panel.windowId,active:false,url:'about:blank'});
        await chrome.tabs.update(page.id,{active:false,url:target.url,autoDiscardable:false});
        const started=Date.now();
        let last='',summary='';
        while(Date.now()-started<18000){
        await send({type:'WAIT_FOR_UI',ms:600});
        guard();
        const tab=await chrome.tabs.get(page.id);
        if(tab.active || tab.windowId!==page.windowId || state.run.active)throw Error('页面或任务状态已改变，已停止自检。');
        if(S.requiresVerification(tab.url)||/登录|验证|异常|限制/.test(tab.title||''))throw Error('请先在原站处理登录或验证。');
        if(tab.status!=='complete'||tab.pendingUrl)continue;
        if(!S.urlMatchesJobQuery(tab.url,target.url)){
          if(Date.now()-started<2300)continue;
          throw Error('未进入目标搜索页，请在原站核对跳转。');
        }
        const report=await Promise.race([
          chrome.tabs.sendMessage(tab.id,{type:'LIST_PROBE',url:target.url,keyword:target.keyword,cfg,materials,seen}).catch(()=>null),
          new Promise(resolve=>setTimeout(resolve,1800,null))
        ]);
        if(report?.blocked)throw Error('平台提示登录、限制或验证，已停止自检。');
        if(!report || (!report.identified && !report.empty)){last='';continue;}
        const key=JSON.stringify(report);
        if(key!==last || (report.empty&&Date.now()-started<2400)){last=key;continue;}
        scanned+=report.cards;
        for(const id of report.ids)identified.add(id);
        for(const id of report.matchedIds)matches.add(id);
        for(const id of report.previousIds)prior.add(id);
        summary=target.label+' · '+(report.empty?'页面明确显示无职位':
          '卡片 '+report.cards+'，可核实 '+report.identified+'，历史已处理 '+report.previous+'，符合条件 '+report.qualified)+
          ' · '+((Date.now()-started)/1000).toFixed(1)+' 秒';
        break;
        }
        if(!summary){
          failures++;
          summary=target.label+' · 列表未就绪或无法识别，请核实原站。';
        }
        completed++;
        if(all){
          const row=document.createElement('li');
          row.textContent=summary;
          $('probeRows').append(row);
          $('probeDetails').hidden=false;
        }
        show(summary);
        if(failures>=2)throw Error('多组列表无法识别，暂停检查');
      }
      if(all)show('检测结束 · 共 '+completed+' 组，异常 '+failures+' 组，去重后 '+identified.size+' 个岗位，历史已处理 '+prior.size+'，符合 '+matches.size+'。未投递。');
    }catch(error){
      show(error.message+'（'+completed+'/'+total+'）');
    }finally{
      if(page){
        const t=await chrome.tabs.get(page.id).catch(()=>null);
        if(t&&!t.active&&t.windowId===page.windowId&&!t.pendingUrl&&S.urlMatchesJobQuery(t.url,target.url))
          await chrome.tabs.remove(t.id).catch(()=>{});
      }
      button.disabled=$('probeAll').disabled=false;
      $('probeStop').hidden=true;
    }
  }

  async function reloadIdle() {
    if (!isFull || state.run.active) return;
    const self = await chrome.tabs.getCurrent();
    const stored = await chrome.storage.local.get([K.runState,K.history]);
    if (stored[K.runState]?.active || stored[K.history]?.records.some(r => r.follow?.state === 'checking' &&
        /正在补发|正在发送岗位固定话术/.test(r.follow.note))) return setFeedback('请等待当前操作结束。','error');
    await chrome.storage.local.set({reloadTicket:{mode:'panel', windowId:self.windowId, createdAt:Date.now(),
      chatId:(await chrome.storage.session.get('followTabId')).followTabId}});
    chrome.runtime.reload();
  }

  async function reviewMissing(supplement) {
    if (state.run.active) return;
    const records = S.unverifiedRows(state.history, state.run);
    if (!records.length) return;
    $('auditNote').textContent = '正在后台核对 ' + records.length + ' 条记录…';
    $('auditMissing').disabled = $('auditOnly').disabled = true;
    const result = await send({type:'REVIEW_UNCONFIRMED', runId:state.run.runId,
      keys:records.map(r=>[r.at,r.key]), supplement});
    await refreshState();
    $('auditNote').textContent = result?.message || '未能完成核对，请查看本轮结果。';
  }

  async function reloadContinue() {
    const run = state.run;
    if (!isFull || (!run.active && !S.interruptedByReminder(run)) || run.source !== 'until_limit' || run.stopRequested) return;
    const self = await chrome.tabs.getCurrent();
    const work = await chrome.tabs.get(run.tabId);
    if (work.windowId !== self.windowId || S.requiresVerification(work.url)) {
      return setFeedback('请在任务所在窗口核对状态，未执行更新。', 'error');
    }
    const result = run.active ? await send({type:'STOP_RUN'}) : {ok:true};
    if (!result?.ok) return setFeedback('未能安全暂停，取消更新。', 'error');
    const end = Date.now() + 25000;
    while (Date.now() < end) {
      await send({type:'WAIT_FOR_UI',ms:500});
      const data = await chrome.storage.local.get([K.config,K.runState,K.history]);
      if (data[K.runState]?.active) continue;
      if (data[K.history]?.records.some(r => r.follow?.state === 'checking' &&
          /正在补发|正在发送岗位固定话术/.test(r.follow.note))) continue;
      const ticket = {runId:run.runId,batchId:run.batchId,windowId:self.windowId,
        chatId:(await chrome.storage.session.get('followTabId')).followTabId,createdAt:Date.now()};
      if (!S.canResumeAfterReload(ticket, data[K.runState], data[K.config], Date.now())) break;
      await chrome.storage.local.set({reloadTicket:ticket});
      chrome.runtime.reload();
      return;
    }
    setFeedback('任务未安全停止或条件有变化，未执行自动续投。', 'error');
  }

  async function stopRun() {
    const response = await send({ type: 'STOP_RUN' });
    if (!response || !response.ok) {
      setFeedback((response && response.message) || '停止失败。', 'error');
      return;
    }
    setFeedback('已发送停止指令，当前步骤完成后停止。', 'success');
    setTimeout(refreshState, 300);
  }

  function clearArmed() {
    if (armedButton) {
      armedButton.textContent = armedButton.dataset.label || armedButton.textContent;
      delete armedButton.dataset.armed;
      delete armedButton.dataset.label;
    }
    armedButton = null;
    clearTimeout(armedTimer);
    armedTimer = null;
  }

  function armThenRun(buttonId, action) {
    const button = $(buttonId);
    if (button.dataset.armed === '1') {
      clearArmed();
      action().catch((error) => setFeedback(error && error.message ? error.message : String(error), 'error'));
      return;
    }
    clearArmed();
    button.dataset.armed = '1';
    button.dataset.label = button.textContent;
    button.textContent = '再点一次确认';
    armedButton = button;
    armedTimer = setTimeout(clearArmed, 4000);
  }

  async function resetToday() {
    const response = await send({ type: 'RESET_TODAY' });
    if (!response || !response.ok) {
      setFeedback((response && response.message) || '重置失败。', 'error');
      return;
    }
    setFeedback('今日统计已重置；已投递去重记录保持不变。', 'success');
    await refreshState();
  }

  async function clearHistory() {
    const response = await send({ type: 'CLEAR_HISTORY' });
    if (!response || !response.ok) {
      setFeedback((response && response.message) || '清空失败。', 'error');
      return;
    }
    setFeedback('历史记录和去重名单已清空。', 'success');
    await refreshState();
  }

  function exportHistoryCsv() {
    const records = (state.history.records || []).slice().sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    if (!records.length) {
      setFeedback('还没有可导出的投递记录。', 'error');
      switchTab('logs');
      return;
    }
    const headers = ['投递时间', '日期', '职位', '公司', '薪资', '区域', '工作地址', '使用简历', '命中岗位标签', '命中简历标签', '职位链接', '反馈', '简历状态', '话术方向', '话术状态', '交流词'];
    const rows = records.map((record) => [
      record.at ? new Date(record.at).toLocaleString('zh-CN', { hour12: false }) : '',
      record.date || '',
      record.title || '',
      record.company || '',
      record.salary || '',
      record.area || '',
      record.address || '',
      record.resumeName || '',
      Array.isArray(record.matchedTags) ? record.matchedTags.join(' / ') : '',
      Array.isArray(record.matchedResumeTags) ? record.matchedResumeTags.join(' / ') : '',
      record.url || '',
      record.message || '',
      record.resumeStatus || '',
      record.greetingLabel || '',
      record.greetingStatus || '',
      record.greetingText || '',
    ]);
    downloadCsv('BOSS投递记录', headers, rows);
  }

  function downloadCsv(label, headers, rows) {
    const escapeCell = value => S.csvEscape(/^\s*[=+@-]/.test(value) ? "'" + value : value);
    const csv = `\ufeff${[headers, ...rows].map((row) => row.map(escapeCell).join(',')).join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${label}_${S.todayKey(new Date())}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback(`已导出 ${rows.length} 条记录。`, 'success');
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatDateTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatNextRun() {
    if (!state.config.enabled) return '未开启';
    const ts = state.scheduleState.dueAt;
    if (!Number.isFinite(ts)) return '待计算';
    const due = new Date(ts);
    const now = new Date();
    if (ts <= now.getTime()) return '即将触发';
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startDue = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
    const dayDiff = Math.round((startDue - startToday) / 86400000);
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(due.getHours())}:${pad(due.getMinutes())}`;
    if (dayDiff === 0) return `今天 ${hm}`;
    if (dayDiff === 1) return `明天 ${hm}`;
    return `${pad(due.getMonth() + 1)}-${pad(due.getDate())} ${hm}`;
  }

  function updateScheduleDisplay() {
    $('nextRun').textContent = formatNextRun();
  }

  function updateHero() {
    roles.summary();
    const today = S.todayKey(new Date());
    const daily = S.displayedDay(state.history,state.run,today);
    const cfg = state.config;
    const max = cfg.limits.dailyMax;
    const reserved = daily.reservations?.length || 0;
    $('todayApplied').textContent = String(S.quotaUsed(daily) - reserved);
    $('todayApplied').title = reserved ? '另有 ' + reserved + ' 次点击结果待核实，已预留名额' : '';
    $('todayTarget').textContent = max > 0 ? String(max) : '不限';
    $('todayMatched').textContent = String(daily.matched || 0);
    $('todaySkipped').textContent = String(daily.skipped || 0);
    $('todayFailed').textContent = String(daily.failed || 0);
    let percent = 0;
    if (max > 0) percent = Math.min(100, S.quotaUsed(daily) / max * 100);
    else if ((daily.applied || 0) > 0) percent = 6;
    $('progressBar').style.width = `${percent}%`;
    updateScheduleDisplay();

    const run = state.run;
    $('maintenance').hidden = !isFull || (!run.active && !S.interruptedByReminder(run)) || run.stopRequested || run.source !== 'until_limit';
    $('idleUpdate').hidden = !isFull || run.active;
    if (isFull) {
      const group = run.queue?.length ? (run.queueIndex + 1) + '/' + run.queue.length : '0/0';
      const sent = state.history.records.filter(r => (r.batchId || r.runId) === (run.batchId || run.runId));
      const verified = sent.filter(r => r.verifiedAt).length;
      const review = sent.filter(r => !r.verifiedAt && r.follow?.state === 'review').length;
      const unverified = sent.filter(r => !r.verifiedAt);
      const outstanding = unverified.filter(r => !r.follow?.greetingClaimed && S.followActive(r)).length;
      const attachments = sent.filter(r => r.resumeStatus === '会话中已看到本人发送的简历').length;
      document.title = 'BOSS 自动投递助手 v' + chrome.runtime.getManifest().version + ' · 今日 ' + (S.quotaUsed(daily)-reserved) + '/' + max +
        (reserved ? ' · 预留 ' + reserved : '') + ' · ' +
        (run.active ? '运行 ' + group : (run.reason || '空闲')) + ' · 扫描 ' + run.counts.scanned +
        ' · 沟通 ' + run.counts.applied + ' · 回执 ' + verified + ' · 待补发 ' + outstanding + ' · 待核实 ' + review +
        ' · 附件 ' + attachments + ' · 失败 ' + run.counts.failed +
        (unverified.length ? ' · ' + (unverified.at(-1).follow?.note || '等待回执') : '');
      if (!run.active && run.reason === 'consecutive_failures') {
        document.title += ' · ' + run.logs.filter(x => x.level === 'error').slice(-3).map(x => x.text.split('｜').at(-1)).join(' / ');
      }
      if (run.active && Date.now() - run.heartbeatAt >= 15000) {
        const title = document.title;
        chrome.tabs.get(run.tabId).then(tab => {
          if (title !== document.title) return;
          const url = tab.pendingUrl || tab.url;
          const page = S.requiresVerification(url) ? '等待验证' :
            S.urlMatchesJobQuery(url, run.queue[run.queueIndex]?.url) ? '目标页' : '页面已变化';
          document.title += ' · ' + page + ' ' + (tab.discarded ? '已休眠' : tab.status) +
            ' · 上次进度 ' + formatTime(run.heartbeatAt);
        }).catch(() => {});
      }
    }
    const badge = $('runBadge');
    const dot = $('runDot');
    const startBtn = $('startBtn');
    const limitBtn = $('untilLimitBtn');
    const quick = $('quickMode').checked;
    limitBtn.hidden = !quick || run.active;
    const blocked = S.platformBlocked(state.platformLimitDay, run);
    limitBtn.disabled = incompatible || hydrating || run.active || startingLimit || blocked;
    limitBtn.textContent = blocked ? '今日平台已达上限' : startingLimit ? '正在启动…' : '一键投到上限';
    if (quick) startBtn.textContent = '投 ' + cfg.quickTarget + ' 个';
    $('quickSteps').textContent = run.active ? '停止搜索后，已投岗位仍可完成首条话术。' :
      '投递并发送固定开场白 · 后续用手机沟通' + (max ? ' · 今日上限 ' + max + ' 个' : ' · 本地不限量');
    const dryBtn = $('dryBtn');
    const stopBtn = $('stopBtn');
    startBtn.hidden = dryBtn.hidden = run.active;
    badge.className = 'badge';
    dot.className = 'dot';
    if (run.active) {
      badge.classList.add('badge-running');
      badge.textContent = run.source === 'until_limit' ? '投到上限中' : run.dryRun ? '试运行中' : '运行中';
      dot.classList.add('is-running');
      startBtn.disabled = true;
      dryBtn.disabled = true;
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      $('runMessage').textContent = run.current || '正在运行…';
      $('runCounts').textContent = S.summarizeRun(run);
    } else {
      startBtn.disabled = incompatible || startingLimit || hydrating || blocked;
      if (blocked) $('quickSteps').textContent = '已达到平台上限，今天仍可筛选和核对已有会话。';
      dryBtn.disabled = incompatible || startingLimit || hydrating;
      stopBtn.hidden = true;
      if (run.startedAt) {
        const okReasons = ['search_exhausted', 'dry_run_done', 'stopped', 'daily_limit_local', 'goal_met'];
        const success = okReasons.includes(run.reason) || (run.dryRun && run.reason === 'dry_run_done');
        badge.classList.add(run.reason === 'platform_limit' || run.reason === 'challenge' || run.reason === 'login_required' || run.reason === 'consecutive_failures' || run.reason === 'script_error' ? 'badge-warn' : (success ? 'badge-success' : 'badge-idle'));
        badge.textContent = run.dryRun && run.reason === 'dry_run_done' ? '试运行完成' : (run.reason === 'stopped' ? '已停止' : '已结束');
        dot.classList.add(run.reason === 'script_error' || run.reason === 'consecutive_failures' ? 'is-error' : 'is-done');
        $('runMessage').textContent = run.message || run.current || '任务已结束';
        $('runCounts').textContent = S.summarizeRun(run);
      } else {
        badge.classList.add('badge-idle');
        badge.textContent = '空闲';
        dot.classList.add('is-idle');
        $('runMessage').textContent = '等待开始';
        $('runCounts').textContent = '';
      }
    }
  }

  function preview(text, label) {
    const box = document.createElement('details');
    const title = document.createElement('summary');
    title.textContent = label;
    const body = document.createElement('p');
    body.textContent = text;
    body.className = 'greeting-body';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-line';
    copy.textContent = '复制话术';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = '已复制';
      } catch {
        const selection = window.getSelection();
        selection.selectAllChildren(body);
        copy.textContent = '请按 Ctrl+C 复制';
      }
    });
    box.append(title, body, copy);
    return box;
  }

  async function checkReceipt(record) {
    if (!record) return;
    const result = await send({ type: 'CHECK_RECEIPT', key: record.key, at: record.at });
    setFeedback(result?.message || '无法核验，请检查消息页。', result?.ok ? 'success' : 'error');
  }

  let followKey = '';
  // 仅展示首条话术处理状态。
  function byAttention(a, b) {
    const rank = r => r.verifiedAt ? 1 : 0;
    return rank(a) - rank(b) || b.at - a.at;
  }

  function renderFollow() {
    const entries = state.history.records.filter(r => r.batchId === state.run.batchId && r.follow?.initialOnly && !r.verifiedAt && (S.followActive(r) || r.follow.state === 'review')).sort(byAttention);
    const key = JSON.stringify([state.run.active, entries.map(r => [r.at, r.follow.state, r.follow.note])]);
    if (key === followKey) return;
    followKey = key;
    const host = $('followList');
    host.replaceChildren();
    host.hidden = !entries.length;
    if (!entries.length) return;
    const heading = document.createElement('h2');
    heading.textContent = '首条话术处理 · ' + entries.length;
    host.append(heading);
    for (const record of entries) {
      const line = document.createElement('div');
      line.className = record.follow.state === 'review' ? 'follow-row needs-check' : 'follow-row';
      const status = document.createElement('p');
      status.textContent = (record.follow.state === 'review' ? '待核实 · ' : '') + record.follow.note;
      line.append(record.company + ' · ' + record.title, status);
      for (const [action, label] of [['stop', '停止补发']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.className = 'btn btn-line';
        button.disabled = state.run.active;
        button.addEventListener('click', async () => {
          const result = await send({ type: 'FOLLOW_CONTROL', action, at: record.at, key: record.key });
          if (!result?.ok) setFeedback(result?.message || '请刷新后再试', 'error');
        });
        line.append(button);
      }
      host.append(line);
    }
  }

  let pendingKey = '';
  function renderPending() {
    renderFollow();
    const latest = state.history.records.at(-1);
    $('receiptCard').hidden = !latest?.greetingText;
    if (latest?.greetingText) {
      $('receiptJob').textContent = latest.company + ' · ' + latest.title;
      $('receiptStatus').textContent = [latest.greetingStatus, latest.resumeStatus,
        !S.followActive(latest) && latest.follow?.state !== 'review' && latest.follow?.note].filter(Boolean).join('｜');
      $('checkReceipt').disabled = state.run.active;
    }
    const pending = state.history.records.filter(record => record.greetingStatus === '待补发' && !S.followActive(record)).reverse();
    const key = state.run.active + ':' + pending.map(record => record.at).join(',');
    if (pendingKey === key) return;
    pendingKey = key;
    $('pendingList').hidden = !pending.length;
    $('pendingTitle').textContent = '专属话术待补发 · ' + pending.length + ' 条';
    $('pendingItems').replaceChildren();
    for (const record of pending) {
      const item = preview(record.greetingText, [record.company, record.title, record.greetingLabel].filter(Boolean).join(' · '));
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'btn btn-soft';
      done.textContent = state.run.active ? '任务结束后可标记' : '标记已处理';
      done.disabled = state.run.active;
      done.addEventListener('click', async () => {
        const result = await send({ type: 'GREETING_DONE', key: record.key, at: record.at });
        if (!result?.ok) setFeedback('未能更新，请在任务结束后重试。', 'error');
      });
      const verify = document.createElement('button');
      verify.type = 'button';
      verify.className = 'btn btn-line';
      verify.textContent = '核验这条';
      verify.disabled = state.run.active;
      verify.addEventListener('click', () => checkReceipt(record));
      item.append(verify, done);
      $('pendingItems').append(item);
    }
  }

  function candidateFields(row) {
    return [row.title, row.company, row.area, row.experience, row.education, row.skills.join(' / ')];
  }

  function renderCandidates(run) {
    $('candidatePanel').hidden = !run.quick;
    if (!run.quick) return;
    const items = run.pool || run.candidates || [];
    $('candidateTitle').textContent = run.pool ? '指定列表 · ' + items.length : '候选职位 · ' + run.counts.matched;
    $('listActions').hidden = run.active || !items.length || (!run.dryRun && !run.pool) || run.reason === 'goal_met';
    $('legacyLabel').hidden = !items.some(row => !row.jobId);
    $('applyList').textContent = run.pool ? '仅重试本列表未沟通岗位' : '只投本列表';
    $('applyList').disabled = S.platformBlocked(state.platformLimitDay, run);
    $('exportCandidates').disabled = !items.length;
    $('candidateHint').textContent = (run.dryRun ? '仅筛选，未发消息。' : '沟通与附件状态见下方日志。') +
      (run.counts.matched > items.length ? '显示最近 200 条。' : '') + '未注明的字段显示为 —。';
    const rows = document.createDocumentFragment();
    for (const item of items) {
      const tr = document.createElement('tr');
      for (const field of candidateFields(item)) {
        const td = document.createElement('td');
        td.textContent = field || '—';
        tr.append(td);
      }
      rows.append(tr);
    }
    $('candidateRows').replaceChildren(rows);
  }

  let batchKey = '';
  function renderBatch(run) {
    const missing = S.unverifiedRows(state.history,run);
    $('auditOnly').disabled = $('auditMissing').disabled = run.active || !missing.length;
    const rows = run.quick && !run.dryRun ? state.history.records.filter(r => (r.batchId || r.runId) === (run.batchId || run.runId)) : [];
    const key = JSON.stringify([run.runId, rows.map(r => [r.key, !!r.verifiedAt, r.greetingStatus, r.resumeStatus, r.follow?.state,r.auditNote])]);
    if (key === batchKey) return;
    batchKey = key;
    $('batchReceipt').hidden = !rows.length;
    const verified = rows.filter(r => r.verifiedAt).length;
    const attachments = rows.filter(r => r.resumeStatus === '会话中已看到本人发送的简历').length;
    const review = rows.filter(r => !r.verifiedAt && r.follow?.state === 'review').length;
    $('batchSummary').textContent = '已沟通 ' + rows.length + ' · 话术有回执 ' + verified +
      ' · 暂无回执 ' + (rows.length - verified) + ' · 已核实附件 ' + attachments +
      ' · 话术待核实 ' + review;
    $('batchRows').replaceChildren(...rows.sort(byAttention).map(r => {
      const row = document.createElement('div');
      const review = !r.verifiedAt && r.follow?.state === 'review';
      if (review || !r.verifiedAt) row.className = 'needs-check';
      row.textContent = [r.company, r.title, r.greetingStatus, r.resumeStatus,
        r.material ? '资料 · '+r.material.name+' / v'+r.material.revision : '',
        !r.verifiedAt && r.auditNote ? r.auditNote : review ? r.follow.note : ''].filter(Boolean).join('｜');
      return row;
    }));
  }

  function renderLogs() {
    renderPending();
    const run = state.run;
    renderBatch(run);
    const logs = Array.isArray(run.logs) ? run.logs : [];
    const key = `${run.runId || 'none'}:${logs.length}:${logs.at(-1)?.t}:${run.active}:${run.finishedAt || 0}`;
    $('logCount').textContent = String(logs.length);
    if (key === logRenderKey) return;
    logRenderKey = key;
    renderCandidates(run);
    const single = $('singleResult');
    single.replaceChildren();
    single.hidden = run.active || !run.dryRun || run.reason !== 'single_ready' || !run.single;
    $('previewOne').disabled = Boolean(run.active);
    if (!single.hidden) {
      const item = logs.find(row => row.preview);
      const label = document.createElement('label');
      label.className = 'check-row';
      const follow = document.createElement('input');
      follow.type = 'checkbox';
      follow.id = 'followOne';
      follow.disabled = !run.single.contact || run.configSnapshot?.greeting?.mode !== 'auto';
      label.append(follow, follow.disabled ? '未识别招聘方称呼或非自动模式，补发不可用' :
        '仅此岗自动补发一次固定开场白，后续用手机沟通');
      const button = document.createElement('button');
      button.id = 'applyOne';
      button.disabled = S.platformBlocked(state.platformLimitDay, run);
      button.className = 'btn btn-line';
      button.textContent = '只投这一岗';
      button.addEventListener('click', () => armThenRun('applyOne', async () => {
        const result = await send({ type: 'APPLY_ONE', previewId: run.runId, autoFollow: follow.checked });
        if (!result?.ok) setFeedback(result?.message || '未能启动单岗任务。', 'error');
      }));
      single.append(document.createTextNode(run.single.company + ' · ' + run.single.title),
        preview(item?.preview || '', '查看本次交流词'), label, button);
    }

    const summary = $('lastRunSummary');
    if (!run.startedAt) {
      summary.textContent = '暂无运行记录。保存筛选条件后，先点“仅试运行”检查匹配结果。';
    } else {
      const sourceLabel = run.source === 'until_limit' ? '投到上限' : run.pool ? '限定列表' : run.quick ? '快速筛选' : run.source === 'single' ? '单岗' : run.source === 'schedule' ? '每日定时' : run.source === 'os-task' ? '系统任务' : '手动';
      summary.textContent = `${formatDateTime(run.startedAt)} · ${run.dryRun ? '试运行' : '投递'} · ${sourceLabel}｜${run.message || run.current || '已结束'}`;
    }

    const list = $('logList');
    list.textContent = '';
    if (!logs.length) {
      const empty = document.createElement('div');
      empty.className = 'log-empty';
      empty.textContent = '还没有日志。运行时会实时显示匹配、跳过、成功和停止原因；这里不会保存招聘者的聊天内容。';
      list.appendChild(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    let diagnostics;
    for (const log of logs.slice(-S.MAX_LOGS)) {
      const row = document.createElement('div');
      row.className = `log-row level-${log.level || 'info'}`;
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = formatTime(log.t || Date.now());
      const text = document.createElement('span');
      text.className = 'log-text';
      text.textContent = log.text || '';
      if (log.preview) text.append(preview(log.preview, '查看交流词 · ' + log.preview.length + ' 字符'));
      row.append(time, text);
      if (log.level === 'diag') {
        if (!diagnostics) {
          diagnostics = document.createElement('details');
          diagnostics.className = 'log-diagnostics';
          const summary = document.createElement('summary');
          summary.textContent = '页面诊断';
          diagnostics.append(summary);
          fragment.append(diagnostics);
        }
        diagnostics.append(row);
      } else {
        diagnostics = null;
        fragment.append(row);
      }
    }
    list.appendChild(fragment);
    list.scrollTop = list.scrollHeight;
  }

  function updateDynamic() {
    updateHero();
    renderLogs();
    if (incompatible) {
      for (const id of ['untilLimitBtn','startBtn','dryBtn','applyList','previewOne','applyOne','auditMissing','reloadContinue']) {
        if ($(id)) $(id).disabled=true;
      }
      document.title+=' · 需重载';
    }
  }
})();

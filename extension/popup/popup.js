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
    hydrateForm();
    hydrating = false;
    updateDynamic();
  }

  async function loadState() {
    const stored = await chrome.storage.local.get([K.config, K.runState, K.history, K.scheduleState]);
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
    const stored = await chrome.storage.local.get([K.runState, K.history, K.scheduleState]);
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
      enabled: $('enabled').checked,
      greeting: { mode: $('greetingMode').value, includeClosing: $('includeClosing').checked },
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

  function onFormChanged(event) {
    if (hydrating) return;
    if (event.target.closest('#singleBox')) return;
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

  async function startRun(dryRun) {
    clearTimeout(saveTimer);
    saveTimer = null;
    let cfg;
    try {
      cfg = await saveConfig();
    } catch (error) {
      setFeedback(`保存设置失败：${error && error.message ? error.message : error}`, 'error');
      return;
    }
    const validation = S.validateConfigForRun(cfg);
    if (!validation.ok) {
      setFeedback(validation.message, 'error');
      switchTab('filters');
      return;
    }
    setFeedback(dryRun ? '正在启动试运行…' : '正在打开 BOSS 并启动投递…', 'success');
    const response = await send({ type: 'START_RUN', dryRun: Boolean(dryRun) });
    if (!response || !response.ok) {
      setFeedback((response && response.message) || '启动失败，请稍后重试。', 'error');
      await refreshState();
      return;
    }
    setFeedback(
      dryRun
        ? '试运行已启动：只做筛选和记录，不会点击“立即沟通”。'
        : '投递已启动：可以关闭本弹窗，后台会继续执行。',
      'success',
    );
    setTimeout(refreshState, 250);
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
    const csv = `\ufeff${[headers, ...rows].map((row) => row.map(S.csvEscape).join(',')).join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `BOSS投递记录_${S.todayKey(new Date())}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback(`已导出 ${records.length} 条成功投递记录。`, 'success');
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
    const today = S.todayKey(new Date());
    const daily = state.history.daily[today] || S.freshDaily();
    const cfg = state.config;
    const max = cfg.limits.dailyMax;
    $('todayApplied').textContent = String(daily.applied || 0);
    $('todayTarget').textContent = max > 0 ? String(max) : '不限';
    $('todayMatched').textContent = String(daily.matched || 0);
    $('todaySkipped').textContent = String(daily.skipped || 0);
    $('todayFailed').textContent = String(daily.failed || 0);
    let percent = 0;
    if (max > 0) percent = Math.min(100, ((daily.applied || 0) / max) * 100);
    else if ((daily.applied || 0) > 0) percent = 6;
    $('progressBar').style.width = `${percent}%`;
    updateScheduleDisplay();

    const run = state.run;
    const badge = $('runBadge');
    const dot = $('runDot');
    const startBtn = $('startBtn');
    const dryBtn = $('dryBtn');
    const stopBtn = $('stopBtn');
    badge.className = 'badge';
    dot.className = 'dot';
    if (run.active) {
      badge.classList.add('badge-running');
      badge.textContent = run.dryRun ? '试运行中' : '运行中';
      dot.classList.add('is-running');
      startBtn.disabled = true;
      dryBtn.disabled = true;
      stopBtn.hidden = false;
      stopBtn.disabled = false;
      $('runMessage').textContent = run.current || '正在运行…';
      $('runCounts').textContent = S.summarizeRun(run);
    } else {
      startBtn.disabled = false;
      dryBtn.disabled = false;
      stopBtn.hidden = true;
      if (run.startedAt) {
        const okReasons = ['search_exhausted', 'dry_run_done', 'stopped', 'daily_limit_local'];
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

  let pendingKey = '';
  function renderPending() {
    const latest = state.history.records.at(-1);
    $('receiptCard').hidden = !latest?.greetingText;
    if (latest?.greetingText) {
      $('receiptJob').textContent = latest.company + ' · ' + latest.title;
      $('receiptStatus').textContent = latest.greetingStatus + '｜' + latest.resumeStatus;
      $('checkReceipt').disabled = state.run.active;
    }
    const pending = state.history.records.filter(record => record.greetingStatus === '待补发').reverse();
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

  function renderLogs() {
    renderPending();
    const run = state.run;
    const logs = Array.isArray(run.logs) ? run.logs : [];
    const key = `${run.runId || 'none'}:${logs.length}:${logs.at(-1)?.t}:${run.active}:${run.finishedAt || 0}`;
    $('logCount').textContent = String(logs.length);
    if (key === logRenderKey) return;
    logRenderKey = key;
    const single = $('singleResult');
    single.replaceChildren();
    single.hidden = run.active || !run.dryRun || run.reason !== 'single_ready' || !run.single;
    $('previewOne').disabled = Boolean(run.active);
    if (!single.hidden) {
      const item = logs.find(row => row.preview);
      const button = document.createElement('button');
      button.id = 'applyOne';
      button.className = 'btn btn-line';
      button.textContent = '只投这一岗';
      button.addEventListener('click', () => armThenRun('applyOne', async () => {
        const result = await send({ type: 'APPLY_ONE', previewId: run.runId });
        if (!result?.ok) setFeedback(result?.message || '未能启动单岗任务。', 'error');
      }));
      single.append(document.createTextNode(run.single.company + ' · ' + run.single.title),
        preview(item?.preview || '', '查看本次交流词'), button);
    }

    const summary = $('lastRunSummary');
    if (!run.startedAt) {
      summary.textContent = '暂无运行记录。保存筛选条件后，先点“仅试运行”检查匹配结果。';
    } else {
      const sourceLabel = run.source === 'single' ? '单岗' : run.source === 'schedule' ? '每日定时' : run.source === 'os-task' ? '系统任务' : '手动';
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
  }
})();

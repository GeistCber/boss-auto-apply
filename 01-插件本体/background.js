/* BOSS 自动投递助手 — MV3 Service Worker */
importScripts('lib/edition.js', 'lib/profiles.js', 'lib/shared.js', 'lib/materials.js', 'lib/vault.js', 'lib/follow.js', 'lib/watchdog.js');

const S = self.BossShared;
const K = S.STORAGE_KEYS;
const ALARM_TICK = 'boss-auto-apply-tick';
const STALE_MS = 120000;

let opChain = Promise.resolve();
function enqueue(fn) {
  const next = opChain.then(fn, fn);
  opChain = next.then(() => undefined, () => undefined);
  return next;
}

async function storageGet(keys) {
  return (await chrome.storage.local.get(keys)) || {};
}

async function storageSet(values) {
  await chrome.storage.local.set(values);
}

async function ensureTickAlarm() {
  try {
    const existing = await chrome.alarms.get(ALARM_TICK);
    if (!existing) {
      await chrome.alarms.create(ALARM_TICK, { delayInMinutes: 1, periodInMinutes: 1 });
    }
  } catch (_error) {
    // 测试环境或扩展刚重载时偶尔还不可用，下一次初始化会补建。
  }
}

async function initialize() {
  const stored = await storageGet([K.config, K.runState, K.history, K.scheduleState, K.meta, K.platformLimitDay]);
  const writes = {};
  const now = new Date();
  // 旧版本把平台上限存放在最后一次运行中。升级时保留当天的停止状态。
  if (stored[K.platformLimitDay] !== S.todayKey(now) && S.platformBlocked(null, stored[K.runState], now)) {
    writes[K.platformLimitDay] = S.todayKey(now);
  }
  const cfg = S.normalizeConfig(stored[K.config]);
  if (!stored[K.config]) writes[K.config] = cfg;
  if (!stored[K.runState] || typeof stored[K.runState] !== 'object') writes[K.runState] = S.emptyRunState();
  if (!stored[K.history] || typeof stored[K.history] !== 'object') writes[K.history] = S.normalizeHistory(null);
  if (!stored[K.meta] || typeof stored[K.meta] !== 'object') writes[K.meta] = {};
  if (
    !stored[K.scheduleState] ||
    typeof stored[K.scheduleState] !== 'object' ||
    !Number.isFinite(stored[K.scheduleState].dueAt)
  ) {
    writes[K.scheduleState] = {
      dueAt: S.nextOccurrence(cfg.schedule.time, new Date()).getTime(),
      lastAttemptAt: 0,
      lastAttemptDate: '',
      lastResult: '',
      lastError: '',
    };
  }
  if (Object.keys(writes).length) await storageSet(writes);
  await ensureTickAlarm();
}

async function finalizeRunFromBackground(reason, message, finishedAt) {
  const now = finishedAt || Date.now();
  const stored = await storageGet([K.runState]);
  const run = S.normalizeRunState(stored[K.runState]);
  if (!run.active) return run;
  run.active = false;
  run.stopRequested = false;
  run.navigating = false;
  run.finishedAt = now;
  run.reason = reason;
  run.message = message;
  run.current = message;
  run.logs.push(S.makeLog('warn', `后台停止：${message}`));
  if (run.logs.length > S.MAX_LOGS) run.logs.splice(0, run.logs.length - S.MAX_LOGS);
  await storageSet({ [K.runState]: run });
  return run;
}

async function recoverStaleRun(now) {
  const stored = await storageGet([K.runState]);
  const run = S.normalizeRunState(stored[K.runState]);
  if (!run.active) return run;
  const lastBeat = Number(run.heartbeatAt) || Number(run.startedAt) || 0;
  if (now - lastBeat > STALE_MS) {
    const label=run.queue[run.queueIndex]?.label;
    const reason=run.navigating && label && run.queryOwner?.index!==run.queueIndex
      ? '切换到「'+label+'」后未收到新页面响应，已暂停。请先检查工作页。'
      : '任务心跳超时，已自动安全停止。';
    return finalizeRunFromBackground('heartbeat_timeout', reason, now);
  }
  return run;
}

async function setScheduleNext(cfg, now, extra) {
  const next = {
    dueAt: S.nextOccurrence(cfg.schedule.time, new Date(now)).getTime(),
    lastAttemptAt: now,
    lastAttemptDate: S.todayKey(new Date(now)),
    lastResult: 'started',
    lastError: '',
    ...(extra || {}),
  };
  await storageSet({ [K.scheduleState]: next });
  return next;
}

async function startRunInternal(options) {
  if (S.BUILD !== chrome.runtime.getManifest().version) {
    return {ok:false,code:'VERSION_MISMATCH',message:'扩展未完整更新，请在扩展管理页重新加载。'};
  }
  const source = options.source || 'manual';
  const dryRun = Boolean(options.dryRun);
  const preferredTabId = Number.isInteger(options.preferredTabId) ? options.preferredTabId : null;
  const isAuto = source === 'schedule' || source === 'os-task';
  const untilLimit = source === 'until_limit';
  const quick = untilLimit || source === 'quick' || source === 'list';
  const stored = await storageGet([K.config, K.runState, K.history, K.scheduleState, K.meta, K.platformLimitDay]);
  const cfg = S.normalizeConfig(options.pendingConfig || stored[K.config]);
  if (untilLimit && !cfg.quickMode) return { ok: false, message: '请打开快速筛选后再启动。' };
  const now = Date.now();
  const today = S.todayKey(new Date(now));

  const oldRun = S.normalizeRunState(stored[K.runState]);
  if (!dryRun && S.platformBlocked(stored[K.platformLimitDay], oldRun, new Date(now))) {
    const message = 'BOSS 已提示今日沟通达到上限，今天仅可筛选和核对已有会话。';
    if (isAuto) await setScheduleNext(cfg, now, {lastResult:'skipped_limit',lastError:message});
    return {ok:false,code:'DAILY_LIMIT',message};
  }
  if (oldRun.active && now - (Number(oldRun.heartbeatAt) || Number(oldRun.startedAt) || 0) <= STALE_MS) {
    if (isAuto) await setScheduleNext(cfg, now, { lastResult: 'skipped_active' });
    return { ok: false, code: 'ALREADY_RUNNING', message: '已有投递任务正在运行。' };
  }
  if (oldRun.active) {
    await finalizeRunFromBackground('heartbeat_timeout', '上一次任务心跳超时，已自动安全停止。', now);
  }

  const validation = S.validateConfigForRun(quick ? S.quickConfig(cfg) : cfg);
  if (!validation.ok) {
    if (isAuto) await setScheduleNext(cfg, now, { lastResult: 'config_invalid', lastError: validation.message });
    return { ok: false, code: 'CONFIG_INVALID', message: validation.message };
  }

  const history = S.normalizeHistory(stored[K.history]);
  // 仅筛选也会替换 runState，在此之前保留上次未确认点击的名额。
  const pendingTimeout = S.reserveTimeout(oldRun,history,today);
  if (pendingTimeout) await storageSet({[K.history]:history});
  const daily = history.daily[today] || S.freshDaily();
  if (!dryRun && S.todayKey(new Date(oldRun.finishedAt)) === today && S.interruptedByReminder(oldRun)) {
    S.reconcileQuota(daily, S.parseQuotaNotice(oldRun.message));
    history.daily[today] = daily;
    await storageSet({[K.history]: history});
  }
  if (!dryRun && cfg.limits.dailyMax > 0 && S.quotaUsed(daily) >= cfg.limits.dailyMax) {
    const message = `今日已达到设定上限 ${cfg.limits.dailyMax} 次。`;
    if (isAuto) await setScheduleNext(cfg, now, { lastResult: 'daily_limit_local', lastError: message });
    return { ok: false, code: 'DAILY_LIMIT', message };
  }

  let queue = S.buildQueue(quick ? S.quickConfig(cfg) : cfg).queries;
  let materials;
  try {
    materials = (await MaterialVault.list()).filter(m => m.kind==='text' && m.enabled && m.auto && m.platform!=='form')
      .map(m=>({...ApplicationKit.validate(m),id:m.id,revision:m.revision}));
  } catch {
    return {ok:false,message:'资料库暂不可用，请在资料中心检查后重试。'};
  }
  if (!dryRun && (source==='single' || source==='list') &&
      JSON.stringify(materials)!==JSON.stringify(oldRun.materials||[])) {
    return {ok:false,message:'文字资料已更改，请重新预览后再投递。'};
  }
  let pool = null;
  let batchId;
  let completedIds = [];
  if (quick && !cfg.degrees.length) return { ok: false, message: '请至少选择一项学历。' };
  if (source === 'list') {
    // 仅定量、节奏等运行参数可以在预览后调整，收件范围和文字须与预览时一致。
    if (!oldRun.configSnapshot || !S.sameSelection(oldRun.configSnapshot,cfg)) {
      return {ok:false,code:'STALE_SELECTION',message:'筛选、话术或简历设置已变化，请重新仅筛选。'};
    }
    pool = S.candidatePool(oldRun, options.previewId, options.links, queue);
    if (!pool) return { ok: false, message: '候选列表、链接或搜索条件已变化，未启动投递。' };
    if (oldRun.pool) {
      batchId = oldRun.batchId || oldRun.runId;
      completedIds = [...new Set(history.records.filter(r => (r.batchId || r.runId) === batchId &&
        pool.some(row => row.jobId === r.jobId)).map(r => r.jobId))];
      if (completedIds.length < oldRun.counts.applied) return { ok: false, message: '历史记录不完整，不自动重试。' };
      if (completedIds.length >= Math.min(pool.length, cfg.quickTarget)) return { ok: false, message: '本列表已达目标。' };
    }
    queue = queue.filter(q => pool.some(row => row.searchUrl === q.url && !completedIds.includes(row.jobId)));
  }
  let single = null;
  if (source === 'single') {
    if (dryRun) {
      const selected = queue.find(q => q.url === options.url);
      if (!selected || !/^[a-zA-Z0-9_~-]{4,100}$/.test(options.jobId || '')) {
        return { ok: false, message: '请选择已保存的搜索条件并填写有效职位链接。' };
      }
      single = { jobId: options.jobId, url: selected.url };
    } else {
      if (!oldRun.dryRun || oldRun.runId !== options.previewId || oldRun.reason !== 'single_ready' ||
          !oldRun.single?.title || !oldRun.single.company || !oldRun.single.greeting ||
          JSON.stringify(S.normalizeConfig(oldRun.configSnapshot)) !== JSON.stringify(cfg)) {
        return { ok: false, message: '单岗预览已失效，请重新核对。' };
      }
      single = oldRun.single;
    }
    queue = queue.filter(q => q.url === single.url).slice(0, 1);
  }
  if (!queue.length) {
    return { ok: false, code: 'CONFIG_INVALID', message: '没有可用的搜索关键词。' };
  }

  const meta = stored[K.meta] && typeof stored[K.meta] === 'object' ? { ...stored[K.meta] } : {};
  const queueKey = queue.map((item) => item.url).join('|');
  let startIndex = 0;
  if (meta.resumeKey === queueKey && Number.isInteger(meta.resumeIndex) && meta.resumeIndex >= 0 && meta.resumeIndex < queue.length) {
    startIndex = meta.resumeIndex;
  } else if (Array.isArray(oldRun.queue) && oldRun.queue.map((item) => item.url).join('|') === queueKey &&
    Number.isInteger(oldRun.queueIndex) && oldRun.queueIndex >= 0 && oldRun.queueIndex < queue.length &&
    oldRun.reason !== 'search_exhausted') {
    startIndex = oldRun.queueIndex;
  }
  const continuing = untilLimit && oldRun.source === 'until_limit' &&
    (['stopped','consecutive_failures','list_unavailable','page_redirected'].includes(oldRun.reason) || S.interruptedNavigation(oldRun) || S.interruptedByReminder(oldRun) ||
      S.interruptedByMismatch(oldRun) || pendingTimeout) &&
    oldRun.queue.map(item => item.url).join('|') === queueKey &&
    S.todayKey(new Date(oldRun.startedAt)) === today &&
    JSON.stringify(S.quickConfig(oldRun.configSnapshot)) === JSON.stringify(S.quickConfig(cfg));
  if (pool || quick) startIndex = continuing ? oldRun.queueIndex : 0;
  if (continuing) batchId = oldRun.batchId || oldRun.runId;
  if (!single && !pool) {
    meta.resumeKey = queueKey;
    meta.resumeIndex = startIndex;
  }
  let tab = null;
  if (preferredTabId != null) {
    try {
      tab = await chrome.tabs.get(preferredTabId);
    } catch (_error) {
      tab = null;
    }
  }
  if (!tab && Number.isInteger(meta.workerTabId)) {
    try {
      tab = await chrome.tabs.get(meta.workerTabId);
      // 复核时用户可能已把工作页切到聊天，不能覆盖正在沟通的页面。
      if (!S.isBossJobUrl(tab.url) || (!single && (tab.active || tab.discarded || tab.frozen || tab.pendingUrl ||
          (Number.isInteger(options.windowId) && tab.windowId !== options.windowId)))) tab = null;
    } catch (_error) {
      tab = null;
    }
  }
  if (!tab) {
    tab = await chrome.tabs.create({ windowId: options.windowId, url: 'about:blank', active: !!single });
  }
  meta.workerTabId = tab.id;
  const runId = `r${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const firstTarget = queue[startIndex] || queue[0];
  const firstUrl = S.appendRunToken(firstTarget.url, runId);
  const runState = {
    ...S.emptyRunState(),
    active: true,
    workerBuild: S.BUILD,
    single,
    quick,
    pool,
    batchId: batchId || runId,
    materials: continuing ? (oldRun.materials || []) : materials,
    completedIds,
    goal: quick && !dryRun && !untilLimit ? Math.min(cfg.quickTarget, pool?.length || cfg.quickTarget) : 0,
    autoFollow: !dryRun && (quick || (cfg.greeting.mode === 'auto' &&
      (single ? options.autoFollow === true : cfg.autoFollow))),
    runId,
    source,
    dryRun,
    startedAt: now,
    heartbeatAt: now,
    tabId: tab.id,
    windowId: tab.windowId,
    queue,
    queueIndex: startIndex,
    counts: continuing ? oldRun.counts : { scanned: completedIds.length, matched: completedIds.length, applied: completedIds.length, skipped: 0, failed: 0 },
    candidates: continuing ? oldRun.candidates : [],
    configSnapshot: quick ? S.quickConfig(cfg) : cfg,
    current: `准备打开搜索：${firstTarget.label || firstTarget.keyword}`,
    message: '',
    reason: '',
    logs: [
      ...(continuing ? [S.makeLog('info', '继续上次停止的任务，保留沟通记录，当前搜索从列表顶部重新核对。')] : []),
      S.makeLog('info', `${dryRun ? '开始试运行' : '开始投递'}（${untilLimit ? '投到上限' : quick ? '后台快速匹配' : single ? '仅指定职位' : source === 'manual' ? '手动' : source === 'schedule' ? '每日定时' : '系统任务'}）`),
    ],
  };
  const writes = { [K.runState]: runState, [K.meta]: meta };
  if (untilLimit && options.pendingConfig) {
    writes[K.config] = cfg;
    const before = S.normalizeConfig(stored[K.config]);
    if (before.schedule.time !== cfg.schedule.time || before.enabled !== cfg.enabled) {
      writes[K.scheduleState] = {
        ...stored[K.scheduleState], dueAt: S.nextOccurrence(cfg.schedule.time, new Date(now)).getTime(),
      };
    }
  }
  if (isAuto) {
    writes[K.scheduleState] = {
      dueAt: S.nextOccurrence(cfg.schedule.time, new Date(now)).getTime(),
      lastAttemptAt: now,
      lastAttemptDate: today,
      lastResult: 'started',
      lastError: '',
    };
  }
  await storageSet(writes);

  try {
    await chrome.tabs.update(tab.id, {
      url: firstUrl,
      active: !!single,
      autoDiscardable: false,
    });
  } catch (error) {
    await finalizeRunFromBackground('tab_error', `无法打开投递页面：${error.message || error}`);
    return { ok: false, code: 'TAB_ERROR', message: `无法打开投递页面：${error.message || error}` };
  }
  return { ok: true, runId, tabId: tab.id, keyword: firstTarget.keyword };
}

async function runTickInternal() {
  const stored = await storageGet([K.config, K.runState, K.scheduleState, K.history]);
  const cfg = S.normalizeConfig(stored[K.config]);
  const now = Date.now();
  const today = S.todayKey(new Date(now));
  await recoverStaleRun(now);
  if (!cfg.enabled) return { ok: true, skipped: 'disabled' };

  let schedule = stored[K.scheduleState] && typeof stored[K.scheduleState] === 'object'
    ? { ...stored[K.scheduleState] }
    : {};
  if (!Number.isFinite(schedule.dueAt)) {
    schedule.dueAt = S.nextOccurrence(cfg.schedule.time, new Date(now)).getTime();
    await storageSet({ [K.scheduleState]: schedule });
    return { ok: true, skipped: 'initialized' };
  }
  if (now < schedule.dueAt) return { ok: true, skipped: 'not_due' };

  const latestRun = S.normalizeRunState((await storageGet([K.runState]))[K.runState]);
  if (latestRun.active) {
    await setScheduleNext(cfg, now, { lastResult: 'skipped_active' });
    return { ok: true, skipped: 'already_running' };
  }

  const result = await startRunInternal({ source: 'schedule', dryRun: false });
  if (!result.ok && result.code === 'CONFIG_INVALID') {
    await notify(
      '自动投递未启动',
      `筛选条件还不完整：${result.message}`,
      'boss-schedule-config',
    );
  } else if (!result.ok && result.code === 'DAILY_LIMIT') {
    await setScheduleNext(cfg, now, { lastResult: 'daily_limit_local', lastError: result.message });
  }
  return result;
}

function tick() {
  return enqueue(() => runTickInternal());
}

async function notify(title, message, id) {
  try {
    await chrome.notifications.create(id || `boss-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: String(title).slice(0, 60),
      message: String(message).slice(0, 220),
      priority: 2,
    });
  } catch (_error) {
    // 某些环境禁用通知时不影响投递。
  }
}

async function handleMessage(message, sender) {
  await ready;
  const type = message && message.type;
  if (type === 'AUDIT_INACTIVE') {
    const id = sender.tab?.id;
    if (!Number.isInteger(id) || (await chrome.storage.session.get('followTabId')).followTabId !== id) return false;
    const t = await chrome.tabs.get(id);
    return !t.active && !t.pendingUrl && !t.frozen && t.url === 'https://www.zhipin.com/web/geek/chat';
  }
  if (type === 'REVIEW_UNCONFIRMED') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return {ok:false};
    return enqueue(() => BossFollow.review(message, sender.tab?.windowId));
  }
  // 后台页面的短定时器可能被浏览器合并至一分钟，改由扩展调度等待。
  if (type === 'WAIT_FOR_UI' && sender.tab && sender.id === chrome.runtime.id) {
    await new Promise(resolve => setTimeout(resolve, Math.max(50, Math.min(1000, Number(message.ms) || 250))));
    return { ok: true };
  }
  if (type === 'APPLY_LIST') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return enqueue(() => startRunInternal({ source: 'list', dryRun: false,
      previewId: message.previewId, links: message.links }));
  }
  if (type === 'START_UNTIL_LIMIT') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return enqueue(() => startRunInternal({
      source: 'until_limit', dryRun: false, pendingConfig: message.pendingConfig,
      windowId: sender.tab?.windowId,
    }));
  }
  if (type === 'START_QUICK') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return enqueue(() => startRunInternal({ source: 'quick', dryRun: message.dryRun !== false }));
  }
  if (type === 'FOLLOW_SLOT') {
    return enqueue(() => BossFollow.slot(sender, message.runId));
  }
  if (type === 'RECOVER_DETAIL' && sender.id === chrome.runtime.id && sender.tab && message.runId) {
    return enqueue(async () => ({ok:await globalThis.recoverDetailPage(sender,message.runId)}));
  }
  if (type === 'CLAIM_QUERY') {
    return enqueue(async () => {
      const run = S.normalizeRunState((await storageGet(K.runState))[K.runState]);
      if (!run.active || run.runId !== message.runId || run.queueIndex !== message.index ||
          run.tabId !== sender.tab?.id || !sender.documentId) return { ok: false };
      const owner = run.queryOwner;
      if (owner?.index === run.queueIndex && owner.documentId !== sender.documentId) {
        return { ok: false };
      }
      if (message.build!==S.BUILD || run.workerBuild!==S.BUILD) {
        await finalizeRunFromBackground('version_mismatch','职位页与后台版本不一致，请重新加载扩展。');
        return {ok:false};
      }
      run.queryOwner = { index: run.queueIndex, documentId: sender.documentId };
      await storageSet({ [K.runState]: run });
      return { ok: true, run };
    });
  }
  if (type === 'PREVIEW_ONE' || type === 'APPLY_ONE') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return enqueue(() => startRunInternal({ source: 'single', dryRun: type === 'PREVIEW_ONE',
      jobId: message.jobId, url: message.url, previewId: message.previewId, autoFollow: message.autoFollow }));
  }
  if (type === 'FOLLOW_CONTROL') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return BossFollow.control(message);
  }
  if (type === 'FOLLOW_WAKE') {
    return BossFollow.wakeFromChat(sender.tab?.id);
  }
  if (type === 'START_RUN') {
    return enqueue(() => startRunInternal({ source: 'manual', dryRun: Boolean(message.dryRun) }));
  }
  if (type === 'STOP_RUN') {
    const stored = await storageGet([K.runState]);
    const run = S.normalizeRunState(stored[K.runState]);
    if (!run.active) return { ok: false, code: 'NOT_RUNNING', message: '当前没有运行中的任务。' };
    run.stopRequested = true;
    run.current = '正在停止…';
    run.logs.push(S.makeLog('warn', '收到停止请求，将在当前步骤结束后停止。'));
    if (run.logs.length > S.MAX_LOGS) run.logs.splice(0, run.logs.length - S.MAX_LOGS);
    await storageSet({ [K.runState]: run });
    if (Number.isInteger(run.tabId)) {
      chrome.tabs.sendMessage(run.tabId, { type: 'STOP_REQUESTED' }).catch(() => {});
    }
    return { ok: true };
  }
  if (type === 'CONFIG_UPDATED') {
    return enqueue(async () => {
      const stored = await storageGet([K.config, K.scheduleState]);
      const cfg = S.normalizeConfig(stored[K.config]);
      const now = Date.now();
      const prev = stored[K.scheduleState] && typeof stored[K.scheduleState] === 'object' ? stored[K.scheduleState] : {};
      const next = {
        ...prev,
        dueAt: S.nextOccurrence(cfg.schedule.time, new Date(now)).getTime(),
        lastError: '',
      };
      await storageSet({ [K.scheduleState]: next });
      await ensureTickAlarm();
      return { ok: true, dueAt: next.dueAt };
    });
  }
  if (type === 'AUTO_RUN_REQUEST') {
    const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
    return enqueue(async () => {
      const stored = await storageGet([K.config, K.scheduleState, K.runState, K.history]);
      const cfg = S.normalizeConfig(stored[K.config]);
      if (!cfg.enabled) return { ok: false, code: 'DISABLED', message: '每日自动投递未开启。' };
      const now = Date.now();
      const today = S.todayKey(new Date(now));
      const schedule = stored[K.scheduleState] || {};
      if (schedule.lastAttemptDate === today) {
        return { ok: false, code: 'TODAY_DONE', message: '今天已经执行过自动任务。' };
      }
      if (!Number.isFinite(schedule.dueAt) || now < schedule.dueAt) {
        return { ok: false, code: 'NOT_DUE', message: '还没有到设定的自动运行时间。' };
      }
      const history = S.normalizeHistory(stored[K.history]);
      const daily = history.daily[today] || S.freshDaily();
      if (cfg.limits.dailyMax > 0 && S.quotaUsed(daily) >= cfg.limits.dailyMax) {
        return { ok: false, code: 'DAILY_LIMIT', message: '今日已达到设定上限。' };
      }
      return startRunInternal({ source: 'os-task', dryRun: false, preferredTabId: tabId });
    });
  }
  if (type === 'RESET_TODAY') {
    const run = S.normalizeRunState((await storageGet([K.runState]))[K.runState]);
    if (run.active) return { ok: false, code: 'RUNNING', message: '运行中不能重置今日统计，请先停止任务。' };
    const stored = await storageGet([K.history]);
    const history = S.normalizeHistory(stored[K.history]);
    S.resetToday(history, S.todayKey(new Date()));
    await storageSet({ [K.history]: history });
    return { ok: true };
  }
  if (type === 'CHECK_RECEIPT') {
    if (!sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html'))) return { ok: false };
    return enqueue(async () => {
      const data = await storageGet([K.runState, K.history]);
      if (data[K.runState]?.active) return { ok: false, message: '请在任务结束后核验。' };
      const history = S.normalizeHistory(data[K.history]);
      const record = history.records.find(item => item.at === message.at && item.key === message.key);
      if (!record?.greetingText) return { ok: false, message: '未找到交流词记录。' };
      const tabs = await chrome.tabs.query({ url: 'https://www.zhipin.com/web/geek/chat*', currentWindow: true });
      if (tabs.length !== 1) return { ok: false, message: '请在本窗口仅打开一个 BOSS 消息页，选中对应会话。' };
      const { company, title, greetingText } = record;
      const result = await chrome.tabs.sendMessage(tabs[0].id, { type: 'CHECK_CHAT', company, title, greetingText,
        at:record.at,contact:record.follow?.contact||record.contact })
        .catch(() => null);
      if (!result) return { ok: false, message: '公司、职位或招聘方未匹配，请选中目标会话再核对。' };
      if (result.blocked && !record.resumeName) record.resumeStatus = '发简历按钮不可用，请在双方回复后核对';
      if (result.available && record.resumeStatus?.startsWith('发简历按钮不可用')) {
        record.resumeStatus = '发简历按钮已开放，附件发送情况待核对';
      }
      if (result.receipt) {
        record.greetingStatus = '会话核验：' + result.receipt;
        record.verifiedAt = Date.now();
        if (record.follow) Object.assign(record.follow,{state:'done',greetingClaimed:true,note:'已核实首条话术，后续由本人处理'});
      } else if (result.match) {
        record.greetingStatus = '会话已有相同文字，送达未核实';
      }
      await storageSet({ [K.history]: history });
      const status = result.match ? record.greetingStatus : '未发现相同文字，请手动核对，未发送消息';
      return { ok: true, message: status + '｜' + record.resumeStatus };
    });
  }
  if (type === 'GREETING_DONE') {
    return enqueue(async () => {
      const data = await storageGet([K.runState, K.history]);
      if (data[K.runState]?.active) return { ok: false };
      const history = S.normalizeHistory(data[K.history]);
      const record = history.records.find(item => item.at === message.at && item.key === message.key);
      if (record?.greetingStatus !== '待补发' || S.followActive(record)) return { ok: false };
      record.greetingStatus = '手动标记已处理';
      await storageSet({ [K.history]: history });
      return { ok: true };
    });
  }
  if (type === 'CLEAR_HISTORY') {
    const run = S.normalizeRunState((await storageGet([K.runState]))[K.runState]);
    if (run.active) return { ok: false, code: 'RUNNING', message: '运行中不能清空历史，请先停止任务。' };
    await storageSet({ [K.history]: S.clearHistory() });
    return { ok: true };
  }
  if (type === 'RUN_TICK') {
    return tick();
  }
  if (type === 'PING') {
    return { ok: true, backgroundWait: true, build:S.BUILD };
  }
  return { ok: false, code: 'UNKNOWN_MESSAGE' };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) => sendResponse({ ok: false, code: 'BACKGROUND_ERROR', message: error && error.message ? error.message : String(error) }));
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && (alarm.name === ALARM_TICK || String(alarm.name).startsWith('boss-test-tick'))) {
    ready.then(() => globalThis.checkJobWorker()).catch(() => {}).then(tick).catch(() => {});
    BossFollow.wake();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ready.then(async () => {
    const stored = await storageGet([K.runState, K.meta]);
    const run = S.normalizeRunState(stored[K.runState]);
    if (run.active && run.tabId === tabId) {
      await finalizeRunFromBackground('tab_closed', '投递标签页已关闭，任务停止。');
    }
    const meta = stored[K.meta] && typeof stored[K.meta] === 'object' ? { ...stored[K.meta] } : {};
    if (meta.workerTabId === tabId) {
      delete meta.workerTabId;
      await storageSet({ [K.meta]: meta });
    }
  }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  ready.then(async () => {
    const stored = await storageGet([K.runState]);
    const run = S.normalizeRunState(stored[K.runState]);
    if (!run.active || run.tabId !== tabId) return;
    const url = changeInfo.url || (tab && tab.url) || '';
    if (!url || !/^https?:/i.test(url)) return;
    if (S.requiresVerification(url)) {
      await finalizeRunFromBackground('challenge', 'BOSS 要求登录或完成安全验证，请手动处理后重新运行。');
      return;
    }
    const target = run.queue[run.queueIndex] || {};
    if (changeInfo.status === 'complete' && run.navigating && target.url && !S.urlMatchesJobQuery(url,target.url)) {
      // 允许站点的正常中间跳转。只判断仍停在原处且没有执行文档接手的工作页。
      setTimeout(()=>enqueue(async()=>{
        const live=await chrome.tabs.get(tabId).catch(()=>null);
        if (!live || live.pendingUrl || live.status!=='complete' || live.url!==url ||
            S.urlMatchesJobQuery(live.url,target.url)) return;
        const current=(await storageGet(K.runState))[K.runState];
        if (!current?.active || current.stopRequested || !current.navigating ||
            current.tabId!==tabId || current.runId!==run.runId || current.queueIndex!==run.queueIndex ||
            current.queryOwner?.index===current.queueIndex) return;
        const blocked=S.requiresVerification(live.url)||/登录|验证|异常|限制/.test(live.title||'');
        await finalizeRunFromBackground(blocked?'challenge':'page_redirected',
          '「'+target.label+'」未进入目标职位列表，已暂停。请检查工作页的登录、验证或跳转提示。');
      }).catch(()=>{}),2200);
      return;
    }
    if (changeInfo.status === 'complete' && !run.navigating && target.url && !S.urlMatchesJobQuery(url, target.url)) {
      if (!S.isBossJobUrl(url)) {
        await finalizeRunFromBackground('navigated_away', '投递页已离开职位列表，任务已停止。');
      }
    }
  }).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[K.runState]) return;
  const oldRun = changes[K.runState].oldValue;
  const newRun = changes[K.runState].newValue;
  if (newRun && !newRun.single && !newRun.pool && newRun.active && Array.isArray(newRun.queue) && newRun.queue.length) {
    const nextIndex = Number.isInteger(newRun.queueIndex) ? newRun.queueIndex : 0;
    const prevIndex = oldRun && Number.isInteger(oldRun.queueIndex) ? oldRun.queueIndex : -1;
    if (!oldRun || oldRun.runId !== newRun.runId || prevIndex !== nextIndex) {
      const queueKey = newRun.queue.map((item) => item.url).join('|');
      storageGet([K.meta]).then(async (stored) => {
        const meta = stored[K.meta] && typeof stored[K.meta] === 'object' ? { ...stored[K.meta] } : {};
        if (meta.resumeKey !== queueKey || meta.resumeIndex !== nextIndex) {
          meta.resumeKey = queueKey;
          meta.resumeIndex = nextIndex;
          await storageSet({ [K.meta]: meta });
        }
      }).catch(() => {});
    }
  }
  if (oldRun && oldRun.active && newRun && !newRun.active && newRun.reason === 'search_exhausted') {
    storageGet([K.meta]).then(async (stored) => {
      const meta = stored[K.meta] && typeof stored[K.meta] === 'object' ? { ...stored[K.meta] } : {};
      if (meta.resumeIndex !== 0) {
        meta.resumeIndex = 0;
        await storageSet({ [K.meta]: meta });
      }
    }).catch(() => {});
  }
  if (!oldRun || !oldRun.active || !newRun || newRun.active) return;
  if (newRun.autoFollow && !newRun.dryRun && newRun.counts?.applied) BossFollow.wake();
  const run = S.normalizeRunState(newRun);
  if (Number.isInteger(run.tabId)) {
    chrome.tabs.update(run.tabId, { autoDiscardable: true }).catch(() => {});
  }
  const title = run.dryRun ? 'BOSS 试运行结束' : 'BOSS 自动投递结束';
  const reason = run.message || run.reason || '任务已结束';
  notify(title, `${reason}｜${S.summarizeRun(run)}`, `boss-finished-${run.runId || Date.now()}`);
});

const ready = initialize();

// 只接续由面板明确请求、同日同条件且刚刚停稳的任务，常规开机或更新不会投递。
async function restorePanelAfterUpdate() {
  const data = await storageGet(['reloadTicket', K.runState, K.config]);
  const ticket = data.reloadTicket;
  if (!ticket) return;
  await chrome.storage.local.remove('reloadTicket');
  const run = data[K.runState];
  if (ticket.mode === 'panel') {
    if (run?.active || Date.now() < ticket.createdAt || Date.now() - ticket.createdAt > 60000) return;
    const win = await chrome.windows.get(ticket.windowId);
    const page = await chrome.tabs.create({windowId:win.id, active:false, url:chrome.runtime.getURL('popup/popup.html?full=1')});
    if (win.state === 'minimized' && !win.focused && (await chrome.windows.get(win.id)).state === 'minimized') {
      await chrome.tabs.update(page.id, {active:true});
    }
    if (Number.isInteger(ticket.chatId)) {
      const chat = await chrome.tabs.get(ticket.chatId).catch(()=>null);
      if (chat?.windowId === win.id && !chat.active && chat.url === 'https://www.zhipin.com/web/geek/chat') {
        await chrome.storage.session.set({followTabId:chat.id});
        await chrome.tabs.reload(chat.id);
      }
    }
    return;
  }
  if (!S.canResumeAfterReload(ticket, run, data[K.config], Date.now())) return;
  const win = await chrome.windows.get(ticket.windowId);
  const work = await chrome.tabs.get(run.tabId);
  if (work.windowId !== win.id || !S.urlMatchesJobQuery(work.url, run.queue[run.queueIndex].url) ||
      S.requiresVerification(work.url) || new URL(work.url).searchParams.get('bossRun') !== run.runId) return;
  const panel = await chrome.tabs.create({windowId:win.id,active:false,url:chrome.runtime.getURL('popup/popup.html?full=1')});
  if (win.state === 'minimized' && !win.focused && (await chrome.windows.get(win.id)).state === 'minimized') {
    await chrome.tabs.update(panel.id,{active:true});
  }
  // 重新使用本次扩展创建的会话标签，避免多个消息页竞争新通知。
  if (ticket.chatId) {
    const chat = await chrome.tabs.get(ticket.chatId).catch(() => null);
    if (chat && !chat.active && chat.windowId === win.id && chat.url === 'https://www.zhipin.com/web/geek/chat') {
      await chrome.storage.session.set({followTabId:chat.id});
      await chrome.tabs.reload(chat.id);
    }
  }
  const latest = await storageGet([K.runState, K.config]);
  if (S.canResumeAfterReload(ticket, latest[K.runState], latest[K.config], Date.now())) {
    await startRunInternal({source:'until_limit', dryRun:false});
  }
}
ready.then(() => enqueue(restorePanelAfterUpdate)).catch(() => {});

chrome.runtime.onStartup.addListener(() => {
  ready.then(() => tick()).catch(() => {});
  BossFollow.wake();
});

chrome.runtime.onInstalled.addListener(() => {
  ready.then(() => ensureTickAlarm()).catch(() => {});
});

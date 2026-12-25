/* BOSS 自动投递助手 — 职位列表页内容脚本（仅在已登录的 BOSS 页面内运行） */
(function () {
  'use strict';

  if (window.__bossAutoApplyLoaded) return;
  window.__bossAutoApplyLoaded = true;

  const S = globalThis.BossShared;
  if (!S) return;
  const K = S.STORAGE_KEYS;

  const CARD_SELECTORS = [
    '.job-card-wrapper',
    '.job-card-wrap',
    '.job-card-box',
    '.job-list-box .job-card-body',
    '.rec-job-list .job-card-wrapper',
  ];
  const DETAIL_SELECTORS = [
    '.job-detail-container',
    '.job-detail-box',
    '.job-detail',
    '.job-detail-body',
    '[class*="job-detail-container"]',
    '[class*="job-detail-box"]',
    '[class*="job-detail"]',
  ];
  const BUTTON_LIKE_SELECTOR = 'button, a, [role="button"], .btn, [class*="btn"]';
  const DIALOG_SELECTORS = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    '.dialog-wrap',
    '.dialog-container',
    '.dialog-content',
    '.dialog',
    '.boss-dialog',
    '.boss-popup',
    '.boss-login-dialog',
    '.boss-login-dialog-content',
    '.boss-login-dialog-body',
    '.zp-dialog',
    '.ui-dialog',
    '.modal',
    '.modal-wrap',
    '.modal-dialog',
    '[class*="dialog-wrap"]',
    '[class*="dialog-container"]',
    '[class*="dialog-box"]',
    '[class*="dialog-content"]',
    '[class*="login-dialog"]',
    '[class*="dialog" i]',
    '[class*="modal" i]',
    '[class*="popup" i]',
    '[class*="modal-wrap"]',
    '[class*="modal-dialog"]',
  ];
  const TOAST_SELECTORS = [
    '.toast',
    '.ui-toast',
    '.el-message',
    '.message-box',
    '[class*="toast"]',
    '[class*="message-box"]',
  ];

  const LIMIT_RE = /今日(?:沟通|投递|打招呼|联系|发起).{0,12}(?:上限|已达|用完)|(?:沟通|投递|打招呼|联系).{0,6}(?:人数|次数)?.{0,4}(?:已达|达到|超过).{0,4}上限|今日.{0,6}(?:已达上限|达到上限|上限)|剩余\s*0\s*次|明天再来|沟通机会.{0,4}(?:用完|为\s*0)|今日沟通人数已达上限/i;
  const CHALLENGE_RE = /安全验证|身份验证|人机验证|滑动验证|请完成.{0,6}验证|验证码|访问过于频繁|操作过于频繁|访问频繁|操作频繁|账号存在风险|账户存在风险|当前操作存在风险|账号异常|账户异常|环境异常|异常访问|请稍后再试|请求过于频繁/i;
  const LOGIN_RE = /请先登录|登录已失效|请重新登录|扫码登录|验证码登录|登录后.{0,8}(?:沟通|查看|投递|继续)|BOSS直聘直接谈|登录立即与BOSS沟通|首次验证通过即注册|微信登录\s*\/?\s*注册/i;
  const SOFT_WARN_RE = /工作经历不匹配|工作经历.{0,8}不匹配|经历.{0,8}不匹配|学历.{0,8}不匹配|背景.{0,8}不匹配|得到回复的概率较低|建议您选择其他职位沟通/;

  let activeRunId = null;
  let runLocal = null;
  let stopping = false;
  let processing = false;
  let heartbeatTimer = null;
  let layoutDiagnosticsLogged = false;
  const processedKeys = new Set();
  const IS_TOP = (() => { try { return window.top === window; } catch (_error) { return true; } })();

  const sleep = (ms) => document.hidden && (activeRunId || new URL(getEffectiveHref()).searchParams.has('bossRun'))
    ? chrome.runtime.sendMessage({ type: 'WAIT_FOR_UI', ms })
    : new Promise(resolve => setTimeout(resolve, ms));

  function getTopHref() {
    try { return window.top.location.href; } catch (_error) { return location.href; }
  }

  function getEffectiveHref() {
    if (!location.href || location.protocol === 'about:') return getTopHref();
    return location.href;
  }

  function getSearchDocuments() {
    const docs = [];
    const seen = new Set();
    const visit = (win) => {
      try {
        const doc = win.document;
        if (!doc || seen.has(doc)) return;
        seen.add(doc);
        docs.push(doc);
        for (const frame of doc.querySelectorAll('iframe, frame')) {
          try {
            if (frame.contentWindow) visit(frame.contentWindow);
          } catch (_error) {
            // 跨域 frame 跳过。
          }
        }
      } catch (_error) {
        // 当前 window 不可访问时跳过。
      }
    };
    try { visit(window.top || window); } catch (_error) { /* ignore */ }
    try { visit(window); } catch (_error) { /* ignore */ }
    return docs.length ? docs : [document];
  }

  function hasRunnableChildFrame() {
    for (const frame of document.querySelectorAll('iframe')) {
      let rect;
      try { rect = frame.getBoundingClientRect(); } catch (_error) { continue; }
      if (rect.width < 400 || rect.height < 300) continue;
      try {
        if (!S.isBossJobUrl(frame.contentWindow.location.href)) continue;
      } catch { continue; }
      try {
        const style = window.getComputedStyle(frame);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      } catch (_error) {
        // 忽略样式读取失败。
      }
      return true;
    }
    return false;
  }

  function isPrimaryJobFrame() {
    if (IS_TOP) return true;
    try {
      const frames = Array.from(window.top.document.querySelectorAll('iframe'))
        .filter((frame) => {
          const rect = frame.getBoundingClientRect();
          return rect.width > 200 && rect.height > 200;
        })
        .sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return rb.width * rb.height - ra.width * ra.height;
        });
      return !frames.length || frames[0].contentWindow === window;
    } catch (_error) {
      return true;
    }
  }

  function navigateTo(url) {
    if (!IS_TOP) {
      try {
        window.top.location.href = url;
        return;
      } catch (_error) {
        // 跨域父页面不允许导航时退回到当前 frame 内跳转。
      }
    }
    location.href = url;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'LIST_PROBE' && _sender.id === chrome.runtime.id &&
        _sender.url?.startsWith(chrome.runtime.getURL('popup/popup.html')) &&
        isPrimaryJobFrame() && S.urlMatchesJobQuery(getEffectiveHref(),message.url)) {
      const block=detectGlobalBlock();
      if (block) {sendResponse({blocked:block.code});return false;}
      const cards=getJobCards();
      if (!cards.length && !explicitEmptyList()) return false;
      const screen=S.createQuickScreen(message.cfg,message.materials);
      const seen=new Set();
      const report={cards:cards.length,identified:0,qualified:0,previous:0,empty:!cards.length,
        ids:[],matchedIds:[],previousIds:[]};
      for(const card of cards) {
        const info=extractCardInfo(card,true);
        if(!info.jobId||!info.company||!info.title||seen.has(info.jobId))continue;
        seen.add(info.jobId);
        report.identified++;
        // 只给扩展面板返回本轮内存去重用的标识，不返回职位正文、姓名或链接。
        const id=S.fnv1a(S.jobKey(info));
        report.ids.push(id);
        if(message.seen[S.jobKey(info)]){report.previous++;report.previousIds.push(id);}
        if(!screen(info,message.seen,message.keyword).reject){report.qualified++;report.matchedIds.push(id);}
      }
      sendResponse(report);
      return false;
    }
    if (message && message.type === 'STOP_REQUESTED') {
      stopping = true;
      sendResponse({ ok: true });
      return false;
    }
    if (message && message.type === 'PING') {
      sendResponse({ ok: true, activeRunId });
      return false;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[K.runState] || !changes[K.runState].newValue) return;
    const next = changes[K.runState].newValue;
    if (activeRunId && next.runId === activeRunId && (next.stopRequested || !next.active)) {
      stopping = true;
    }
  });

  boot().catch((error) => {
    console.warn('[BOSS 自动投递] 启动检查失败：', error && error.message ? error.message : error);
  });

  async function boot() {
    if (IS_TOP) {
      const topHref = getTopHref();
      if (!S.isBossJobUrl(topHref)) return;
      const params = new URL(topHref).searchParams;
      if (params.get('bossAutoApply') === '1') {
        await triggerAutoRun();
        return;
      }
      // 已登录后的 BOSS 新布局把职位列表放在同源大 iframe 里：顶层等待子 frame 接管，
      // 避免顶层和 iframe 同时对同一个 runId 处理而造成重复点击。
      const topHasContent = Boolean(document.querySelector('a[href*="/job_detail/"]')) ||
        clean(document.body ? document.body.innerText : '').length > 300;
      if (hasRunnableChildFrame() && !getJobCards().length) return;
      if (!topHasContent) {
        for (let i = 0; i < 20; i += 1) {
          if (getJobCards().length) break;
          if (hasRunnableChildFrame()) return;
          await sleep(250);
        }
      }
    } else {
      // about:blank / srcdoc 的辅助 frame 不处理任务，只让真正加载了 BOSS 职位页的 iframe 接管。
      if (!location.href || location.protocol === 'about:') return;
      const effectiveNow = getEffectiveHref();
      if (!S.isBossJobUrl(effectiveNow)) return;
      if (!isPrimaryJobFrame()) return;
    }

    const effectiveHref = getEffectiveHref();
    const stored = await chrome.storage.local.get(K.runState);
    let run = S.normalizeRunState(stored[K.runState]);
    if (!run.active) return;
    const target = run.queue[run.queueIndex];
    if (!target || !S.urlMatchesJobQuery(effectiveHref, target.url)) return;
    const claim = await chrome.runtime.sendMessage({ type: 'CLAIM_QUERY', build:S.BUILD, runId: run.runId, index: run.queueIndex });
    if (!claim?.ok) return;
    run = claim.run;
    if (!S.BUILD || run.workerBuild!==S.BUILD || chrome.runtime.getManifest().version!==S.BUILD) {
      activeRunId=run.runId;
      runLocal=run;
      await finishRun('version_mismatch','后台仍运行旧版，请在扩展管理页重新加载后再启动。');
      activeRunId=null;
      runLocal=null;
      return;
    }
    if (run.stopRequested) {
      activeRunId = run.runId;
      runLocal = run;
      stopping = true;
      await finishRun('stopped', '已手动停止任务。');
      activeRunId = null;
      runLocal = null;
      return;
    }
    startProcessing(run);
  }

  async function triggerAutoRun() {
    const clean = new URL(location.href);
    clean.searchParams.delete('bossAutoApply');
    let response = null;
    try {
      response = await chrome.runtime.sendMessage({ type: 'AUTO_RUN_REQUEST' });
    } catch (_error) {
      response = null;
    }
    if (!response || !response.ok) {
      try {
        history.replaceState(history.state, '', clean.href);
      } catch (_error) {
        // 留给下次刷新时由后台再次判定。
      }
    }
  }

  function startProcessing(run) {
    if (processing) return;
    processing = true;
    activeRunId = run.runId;
    runLocal = run;
    stopping = Boolean(run.stopRequested);
    heartbeatTimer = setInterval(heartbeat, 3000);
    processCurrentQuery(run)
      .catch(async (error) => {
        const detail = error && error.message ? error.message : String(error);
        console.warn('[BOSS 自动投递] 运行异常：', error);
        await finishRun('script_error', `脚本异常：${detail}`);
      })
      .finally(() => {
        processing = false;
        activeRunId = null;
        runLocal = null;
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      });
  }

  async function heartbeat() {
    if (!activeRunId) return;
    try {
      const stored = await chrome.storage.local.get(K.runState);
      const latest = S.normalizeRunState(stored[K.runState]);
      if (!latest.active || latest.runId !== activeRunId) {
        stopping = true;
        return;
      }
      if (latest.stopRequested) stopping = true;
      if (!stopping && Date.now() - latest.heartbeatAt > 10000) await patchRun(() => {});
    } catch (_error) {
      // 存储短暂不可用不终止任务，下一轮心跳会重试。
    }
  }

  async function getRun() {
    const stored = await chrome.storage.local.get(K.runState);
    return S.normalizeRunState(stored[K.runState]);
  }

  // 心跳与计数共用一个写入队列，避免迟到的心跳覆盖日志或投递计数。
  let writes = Promise.resolve();
  function patchRun(mutator, withHistory=false) {
    const next = writes.then(() => updateRun(mutator,withHistory));
    writes = next.catch(() => {});
    return next;
  }

  async function updateRun(mutator,withHistory) {
    const stored = await chrome.storage.local.get(withHistory?[K.runState,K.history]:K.runState);
    const run = S.normalizeRunState(stored[K.runState]);
    if (!activeRunId || !run.active || run.runId !== activeRunId ||
        run.queryOwner?.documentId !== runLocal?.queryOwner?.documentId) return null;
    const history=withHistory?S.normalizeHistory(stored[K.history]):null;
    mutator(run,history);
    run.heartbeatAt = Date.now();
    if (run.logs.length > S.MAX_LOGS) run.logs.splice(0, run.logs.length - S.MAX_LOGS);
    const changes = { [K.runState]: run };
    if (history) changes[K.history]=S.pruneHistory(history,Date.now());
    if (!run.active && !run.dryRun && run.reason === 'platform_limit') {
      changes[K.platformLimitDay] = S.todayKey(new Date(run.finishedAt));
    }
    await chrome.storage.local.set(changes);
    runLocal = run;
    if (run.stopRequested) stopping = true;
    return run;
  }

  async function appendLog(level, text) {
    return patchRun((run) => {
      run.logs.push(S.makeLog(level, text));
    });
  }

  async function finishRun(code, message) {
    const result = await patchRun((run,history) => {
      run.active = false;
      run.stopRequested = false;
      run.navigating = false;
      run.finishedAt = Date.now();
      run.reason = code;
      run.message = message;
      run.current = message;
      if (code==='unconfirmed') S.reserveTimeout(run, history, S.todayKey(new Date(run.finishedAt)));
      const level = ['stopped', 'search_exhausted', 'dry_run_done'].includes(code) ? 'success' : 'warn';
      run.logs.push(S.makeLog(level, message));
    },code==='unconfirmed');
    stopping = true;
    return result;
  }

  async function shouldStop() {
    if (stopping) return true;
    const run = await getRun();
    if (!run.active || run.runId !== activeRunId || run.stopRequested ||
        run.tabId!==runLocal?.tabId || run.queueIndex!==runLocal?.queueIndex ||
        run.queryOwner?.documentId!==runLocal?.queryOwner?.documentId) {
      stopping = true;
      return true;
    }
    return false;
  }

  async function interruptibleSleep(ms) {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      if (stopping) return;
      if (Date.now() - (runLocal ? runLocal.heartbeatAt || 0 : 0) > 8000) {
        const latest = await getRun();
        if (!latest.active || latest.runId !== activeRunId || latest.stopRequested) {
          stopping = true;
          return;
        }
        if (runLocal) runLocal.heartbeatAt = latest.heartbeatAt;
      }
      await sleep(Math.min(250, Math.max(0, end - Date.now())));
    }
  }

  function randomInt(min, max) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Math.floor(lo + Math.random() * (hi - lo + 1));
  }

  async function getHistory() {
    const stored = await chrome.storage.local.get(K.history);
    return S.normalizeHistory(stored[K.history]);
  }

  async function setHistory(history) {
    await chrome.storage.local.set({ [K.history]: history });
  }

  async function mutateHistory(mutator) {
    const history = await getHistory();
    mutator(history);
    S.pruneHistory(history, Date.now());
    await setHistory(history);
    return history;
  }

  async function processCurrentQuery(initialRun) {
    const storedConfig = await chrome.storage.local.get(K.config);
    const cfg = S.normalizeConfig(initialRun.configSnapshot || storedConfig[K.config]);
    cfg.roleBook.materials = initialRun.materials || [];
    const screenCard=initialRun.quick ? S.createQuickScreen(cfg,initialRun.materials) : null;
    const previewed=new Set((initialRun.candidates||[]).map(row=>row.jobId).filter(Boolean));
    const target = initialRun.queue[initialRun.queueIndex];
    const restricted = initialRun.source === 'list';
    const allowed = restricted ? initialRun.pool?.filter(row =>
      row.searchUrl === target?.url && !initialRun.completedIds?.includes(row.jobId)) : null;
    if (restricted && (!allowed?.length || !initialRun.quick || !initialRun.goal)) {
      await finishRun('invalid_pool', '指定列表不可用，未联系其他职位。');
      return;
    }
    if (!target) {
      await finishRun('config_invalid', '没有可用的搜索任务。');
      return;
    }
    await patchRun((run) => {
      run.navigating = false;
      const targetLabel = target.label || `${target.city ? `${target.city} · ` : ''}${target.keyword}`;
      run.current = `正在处理：${targetLabel}`;
      run.logs.push(S.makeLog('info', `进入搜索：${targetLabel}`));
    });

    if (!initialRun.quick && !layoutDiagnosticsLogged) {
      layoutDiagnosticsLogged = true;
      try {
        const diagnostics = collectLayoutDiagnostics();
        await patchRun((run) => {
          for (const chunk of diagnostics) run.logs.push({ t: Date.now(), level: 'diag', text: chunk });
        });
      } catch (_error) {
        // 诊断失败不影响正常流程。
      }
    }

    let consecutiveFailures = 0;
    let listReady = false;
    let blankSince = 0;
    let emptySince = 0;
    const listWait = Math.max(10000, Math.min(30000, cfg.delays.pageSeconds * 4000));
    let missingPanels = 0;
    let scrollMisses = 0;
    const cardCache = new WeakMap();
    let lastSlot = Date.now();

    while (true) {
      if (stopping) {
        await finishRun('stopped', '已手动停止任务。');
        return;
      }
      const snapshot = await chrome.storage.local.get([K.runState, K.history]);
      const currentRun = S.normalizeRunState(snapshot[K.runState]);
      if (!currentRun.active || currentRun.stopRequested || currentRun.runId !== activeRunId) {
        await finishRun('stopped', '已手动停止任务。');
        return;
      }
      const today = S.todayKey(new Date());
      if (!currentRun.dryRun && today !== S.todayKey(new Date(currentRun.startedAt))) {
        await finishRun('day_ended', '已跨过本地午夜，停止本轮投递，未自动使用次日名额。');
        return;
      }
      const history = snapshot[K.history] || S.clearHistory();
      const daily = history.daily[today] || S.freshDaily();
      if (currentRun.goal && currentRun.counts.applied >= currentRun.goal) {
        await finishRun('goal_met', '本轮已建立 ' + currentRun.goal + ' 次沟通，达到目标，停止搜索。');
        return;
      }
      if (!currentRun.dryRun && cfg.limits.dailyMax > 0 && S.quotaUsed(daily) >= cfg.limits.dailyMax) {
        await finishRun('daily_limit_local', `已达到本地每日上限 ${cfg.limits.dailyMax} 次，本轮已停止。`);
        return;
      }
      if (currentRun.dryRun && currentRun.counts.scanned >= cfg.limits.dryRunMax) {
        await finishRun('dry_run_done', `试运行已扫描 ${cfg.limits.dryRunMax} 个职位，未发起任何沟通。`);
        return;
      }
      const block = detectGlobalBlock();
      if (block) {
        await finishRun(block.code, block.message);
        return;
      }

      if (!S.urlMatchesJobQuery(getEffectiveHref(), target.url)) {
        await finishRun('query_changed', '搜索词或城市已变化，停止当前任务。');
        return;
      }
      if (currentRun.autoFollow && !currentRun.single && Date.now() - lastSlot > 30000) {
        await followSlot();
        lastSlot = Date.now();
        continue;
      }
      const cards = getJobCards();
      const single = currentRun.single;
      // 空壳页、占位卡和明确的零结果不是同一种状态。仅对已确认加载的列表翻页。
      if (!listReady) {
        const usable = cards.some(card => {
          const info = extractCardInfo(card, currentRun.quick);
          return !!(info.title && info.jobId && info.company);
        });
        const now = Date.now();
        const empty = !cards.length && explicitEmptyList();
        if (!empty) emptySince=0;
        else if (!emptySince) emptySince=now;
        if (usable) listReady = true;
        else if (empty && now-emptySince >= 1100) {
          if (single) {
            await finishRun('single_missing','平台明确显示没有相关职位。');
            return;
          }
          await appendLog('info','平台确认本组暂无职位：'+target.label);
        } else {
          if (!blankSince) {
            blankSince = Date.now();
            await patchRun(run => { run.current = '等待职位列表：' + target.label; });
          }
          if (Date.now() - blankSince >= listWait) {
            const links = document.querySelectorAll('a[href*="/job_detail/"]').length;
            await finishRun('list_unavailable', '「' + target.label + '」未读到可核实的职位列表，已暂停。' +
              '卡片 ' + cards.length + '，职位链接 ' + links + '。请检查工作页加载、登录或验证状态，恢复后从本组继续。');
            return;
          }
          await sleep(350);
          continue;
        }
      }
      if (currentRun.source === 'single' && (!single?.jobId || single.url !== target.url)) {
        await finishRun('single_invalid', '单岗目标缺失，已停止。');
        return;
      }
      let picked = null;
      const batch = [];
      const remaining = currentRun.dryRun ? cfg.limits.dryRunMax - currentRun.counts.scanned : Infinity;
      for (const card of cards) {
        if (batch.length >= Math.min(60, remaining)) break;
        const identity = card.querySelector('a[href*="/job_detail/"]')?.href;
        if (identity && cardCache.get(card) === identity) continue;
        const info = extractCardInfo(card, currentRun.quick);
        if (restricted && !allowed.some(row => S.poolMatches(row, info))) continue;
        if (single && info.jobId !== single.jobId) continue;
        if (!info.title) continue;
        if (identity && info.jobId) cardCache.set(card, identity);
        const key = S.jobKey(info);
        if (!key || processedKeys.has(key)) continue;
        processedKeys.add(key);
        if (currentRun.quick) {
          const {reject,evaluation,greeting}=currentRun.dryRun && previewed.has(info.jobId)
            ? {reject:'本轮其他搜索已列入候选'} : screenCard(info,history.seen,target.keyword);
          if (reject || currentRun.dryRun) {
            batch.push({ info, key, reject, greeting });
            continue;
          }
          picked = { card, info, key, greeting, evaluation };
          break;
        }
        picked = { card, info, key };
        break;
      }

      if (batch.length) {
        await recordCards(batch, currentRun.dryRun);
        if (!picked || stopping) continue;
      }
      if (picked) {
        scrollMisses = 0;
        const outcome = await processCard(picked.card, picked.info, picked.key, cfg, Boolean(currentRun.dryRun), history.seen, picked);
        if (outcome.stop) {
          await finishRun(outcome.stop.code, outcome.stop.message);
          return;
        }
        if (outcome.returnToList) {
          // 仅返回同一搜索组，已写入去重的岗位不会再次沟通。
          const saved = await patchRun(r => {
            if (r.stopRequested) return;
            r.mismatchRestart = r.queueIndex;
            r.navigating = true;
            r.queryOwner = null;
            r.current = '正在返回职位列表，已跳过经历不匹配的岗位';
          });
          if (!saved || saved.stopRequested) {
            await finishRun('stopped','已停止任务。');
            return;
          }
          navigateTo(S.appendRunToken(target.url,activeRunId));
          return;
        }
        if (single) {
          const ready = currentRun.dryRun && runLocal.single?.greeting;
          await finishRun(ready ? 'single_ready' : outcome.applied ? 'single_done' : 'single_skipped',
            ready ? '已核对指定职位，未发起沟通。' : outcome.applied ? '指定职位已建立沟通，单岗任务结束。' : '指定职位未提交，详见日志。');
          return;
        }
        missingPanels = outcome.noPanel ? missingPanels + 1 : 0;
        if (outcome.failure) {
          consecutiveFailures += 1;
          if (consecutiveFailures >= cfg.limits.consecutiveFailures) {
            if (initialRun.source === 'until_limit' && !initialRun.dryRun &&
                missingPanels === consecutiveFailures && !detectGlobalBlock() &&
                !findUnknownBlockingDialog(getOverlayState()) && !await shouldStop()) {
              const recovered = await chrome.runtime.sendMessage({ type:'RECOVER_DETAIL', runId:activeRunId }).catch(() => null);
              if (recovered?.ok) return;
            }
            await finishRun('consecutive_failures', `连续 ${consecutiveFailures} 次失败，已安全停止，请查看日志。`);
            return;
          }
        } else {
          consecutiveFailures = 0;
        }
        if (outcome.applied) {
          if (currentRun.goal && runLocal.counts.applied >= currentRun.goal) continue;
          const reachedLimit = cfg.limits.dailyMax && S.quotaUsed(daily) + 1 >= cfg.limits.dailyMax;
          if (!reachedLimit) {
            const until = Date.now() + randomInt(cfg.delays.minSeconds * 1000, cfg.delays.maxSeconds * 1000);
            if (currentRun.autoFollow) {
              await followSlot();
              lastSlot = Date.now();
            }
            await interruptibleSleep(until - Date.now());
            if (currentRun.autoFollow && !stopping) await followSlot();
          }
        } else if (!outcome.prefiltered && !currentRun.dryRun && !currentRun.quick) {
          await interruptibleSleep(randomInt(450, 1100));
        }
        continue;
      }

      if (single && (cards.length || Date.now() - currentRun.startedAt > 12000)) {
        await finishRun('single_missing', '当前搜索列表中未找到指定职位，未联系其他岗位。');
        return;
      }
      if (single) {
        await sleep(300);
        continue;
      }
      const listDone = !listReady || (restricted && allowed.every(row => processedKeys.has(S.jobKey(row)))) ||
        listExhausted();
      const grown = !listDone && await loadMore(cfg);
      if (grown) {
        scrollMisses = 0;
        if (stopping) {
          await finishRun('stopped', '已手动停止任务。');
          return;
        }
        continue;
      }
      scrollMisses += 1;
      if (listDone || scrollMisses >= cfg.limits.maxScrollAttempts) {
        const queueIndex = currentRun.queueIndex;
        const nextIndex = queueIndex + 1;
        if (nextIndex < currentRun.queue.length) {
          const next = currentRun.queue[nextIndex];
          const nextUrl = S.appendRunToken(next.url, activeRunId);
          await patchRun((run) => {
            run.queueIndex = nextIndex;
            run.navigating = true;
            run.current = `切换搜索：${next.label || next.keyword}`;
            run.logs.push(S.makeLog('info', `「${target.label || target.keyword}」已处理完，切换搜索「${next.label || next.keyword}」`));
          });
          navigateTo(nextUrl);
          return;
        }
        await finishRun(
          'search_exhausted',
          currentRun.dryRun
            ? '试运行完成：所有搜索词已扫描，未发起任何沟通。'
            : currentRun.goal ? (restricted ? '指定列表已结束' : '所有搜索词已扫描完') +
              '，已沟通 ' + currentRun.counts.applied + '/' + currentRun.goal + '，还差 ' +
              (currentRun.goal - currentRun.counts.applied) + ' 个。' : '所有搜索词已扫描完，暂无更多符合条件的新职位。',
        );
        return;
      }
      await interruptibleSleep(700);
    }
  }

  async function followSlot() {
    if (!stopping) await chrome.runtime.sendMessage({ type: 'FOLLOW_SLOT', runId: activeRunId });
  }

  function addCandidate(run, info, greeting) {
    if (!run.quick) return;
    run.candidates ||= [];
    run.candidates.push({ jobId: info.jobId, searchUrl: run.queue[run.queueIndex].url,
      title: info.title, company: info.company, area: info.area,
      experience: info.experience, education: info.education, skills: info.tags, direction: greeting.label,
      material: greeting.material });
    if (run.candidates.length > 200) run.candidates.shift();
  }

  async function recordCards(batch, dry) {
    const skipped = batch.filter(row => row.reject);
    await patchRun(run => {
      run.counts.scanned += batch.length;
      run.counts.skipped += skipped.length;
      run.counts.matched += batch.length - skipped.length;
      for (const { info, reject, greeting } of batch) {
        if (!reject) addCandidate(run, info, greeting);
        run.logs.push(S.makeLog(reject ? 'skip' : 'match',
          (reject ? '跳过' : '[仅筛选]') + '：' + formatJob(info) + '｜' + (reject || greeting.label)));
      }
      run.current = '已扫描 ' + run.counts.scanned + ' 个职位，匹配 ' + run.counts.matched + ' 个';
    });
    if (!dry && skipped.length) await mutateHistory(history => {
      S.incrementDaily(history, S.todayKey(new Date()), 'skipped', skipped.length);
      for (const { info, key } of skipped) {
        if (info.alreadyContacted && !history.seen[key]) S.markSeen(history, key, 'exists', Date.now(), info);
      }
    });
  }

  function formatJob(job) {
    const title = clean(job.title) || '未知职位';
    const company = clean(job.company);
    const area = clean(job.area);
    return `${title}${company ? ` · ${company}` : ''}${area ? ` · ${area}` : ''}`;
  }

  async function recordSkipped(job, key, reason, options) {
    const opts = options || {};
    const dry = Boolean(runLocal && runLocal.dryRun);
    await patchRun((run) => {
      run.counts.skipped += 1;
      run.logs.push(S.makeLog('skip', `跳过：${formatJob(job)}｜${reason}`));
      run.current = `跳过：${job.title || '职位'}`;
    });
    if (dry) return;
    await mutateHistory((history) => {
      S.incrementDaily(history, S.todayKey(new Date()), 'skipped');
      if (opts.seenStatus) S.markSeen(history, key, opts.seenStatus, Date.now(), job);
    });
  }

  async function recordMatched(job, evaluation, greeting) {
    const dry = Boolean(runLocal && runLocal.dryRun);
    const resume = evaluation.profile && evaluation.profile.resumeName ? `｜简历：${evaluation.profile.resumeName}` : '';
    await patchRun((run) => {
      run.counts.matched += 1;
      addCandidate(run, job, greeting);
      const reason = greeting ? greeting.label + '（' + greeting.hits.join('、') + '）' : '未命中明确方向';
      const log = S.makeLog('match', `${run.dryRun ? '[试运行·匹配]' : '匹配'}：${formatJob(job)}${resume}｜话术：${reason}`);
      if (greeting) log.preview = greeting.text;
      run.logs.push(log);
      run.current = `${run.dryRun ? '试运行匹配' : '匹配'}：${job.title || '职位'}`;
    });
    if (dry) return;
    await mutateHistory((history) => {
      S.incrementDaily(history, S.todayKey(new Date()), 'matched');
    });
  }

  async function recordApplied(job, key, evaluation, message, delivery) {
    const greeting = delivery.greeting;
    const greetingStatus = !greeting ? '无明确方向' : delivery.filled ? '已填写并点击提交，送达未核实' : '待补发';
    const resumeStatus = delivery.resume ? '已选择 ' + delivery.resume : '未见简历选择，附件未核实';
    const now = Date.now();
    const today = S.todayKey(new Date(now));
    const resume = evaluation.profile && evaluation.profile.resumeName ? evaluation.profile.resumeName : '';
    // 成功数、投递历史与去重标记一次写入，避免重载时只有计数没有记录。
    await patchRun((run,history) => {
      run.counts.applied += 1;
      run.logs.push(S.makeLog('success', `沟通成功：${formatJob(job)}｜${resumeStatus}｜${greeting?.label || '话术'}：${greetingStatus}`));
      run.current = `已建立沟通：${job.title || '职位'}`;
      S.incrementDaily(history, today, 'applied');
      if (delivery.quota) S.reconcileQuota(history.daily[today], delivery.quota);
      S.addRecord(history, {
        runId: activeRunId,
        batchId: runLocal.batchId || activeRunId,
        at: now,
        date: today,
        key,
        jobId: job.jobId || '',
        title: clean(job.title),
        company: clean(job.company),
        salary: clean(job.salary),
        area: clean(job.area),
        address: clean(job.address),
        url: job.href || '',
        resumeName: delivery.resume || '',
        configuredResume: resume,
        contact: job.contact || '',
        resumeStatus,
        greetingLabel: greeting?.label || '',
        material: greeting?.material,
        greetingText: greeting?.text || '',
        greetingStatus,
        ...(runLocal.autoFollow && job.contact && greeting && job.jobId ? {
          follow: {
            contact: job.contact,
            initialOnly: true,
            state: 'queued',
            note: '等待核对目标会话',
            greetingClaimed: delivery.filled,
            resumeClaimed: Boolean(delivery.resume),
          },
        } : {}),
        matchedTags: evaluation.matchedTags || [],
        matchedResumeTags: (evaluation.profile && evaluation.profile.matchedTags) || [],
        message: message || '',
      });
      S.markSeen(history, key, 'applied', now, job);
    },true);
  }

  async function recordUnavailable(job, key, reason) {
    await patchRun((run) => {
      run.counts.skipped += 1;
      run.logs.push(S.makeLog('skip', `跳过：${formatJob(job)}｜${reason}`));
      run.current = `跳过：${job.title || '职位'}`;
    });
    await mutateHistory((history) => {
      S.incrementDaily(history, S.todayKey(new Date()), 'skipped');
      S.markSeen(history, key, 'unavailable', Date.now(), job);
    });
  }

  async function recordFailed(job, reason) {
    await patchRun((run) => {
      run.counts.failed += 1;
      run.logs.push(S.makeLog('error', `失败：${formatJob(job)}｜${reason}`));
      run.current = `失败：${job.title || '职位'}`;
    });
    if (runLocal?.dryRun) return;
    await mutateHistory((history) => {
      S.incrementDaily(history, S.todayKey(new Date()), 'failed');
    });
  }

  async function releasePending(key) {
    await mutateHistory(history => {
      if (history.seen[key]?.status === 'pending') delete history.seen[key];
    });
  }

  function inspectGreeting(root, job, cfg) {
    if (!root || cfg.greeting.mode === 'preview') return {};
    const fields = [...root.querySelectorAll('textarea, input[type="text"], [contenteditable="true"]')]
      .filter(field => isVisible(field) && /打招呼|招呼语|问候语|自我介绍|开场白|greeting/i.test([
        field.placeholder, field.getAttribute('aria-label'), field.dataset.placeholder,
        field.name, field.className, field.closest('label')?.textContent,
      ].join(' ')));
    if (!fields.length) return {};
    const field = fields[0];
    if (fields.length !== 1 || field.disabled || field.readOnly || (field.value ?? field.innerText).trim()) {
      return { error: '招呼框不可用、不唯一或已有草稿，已保留原内容。' };
    }
    const limit = field.getAttribute('maxlength') ?? field.dataset.maxlength;
    const choose = runLocal.quick ? S.quickGreeting : S.chooseGreeting;
    const greeting = choose(job, cfg.greeting.includeClosing, limit == null ? Infinity : Number(limit), cfg.roleBook);
    if (!greeting) return { error: '话术方向不明确或字数限制过短，请手动确认。' };
    return { field, greeting };
  }

  function greetingIntact({ field, greeting }) {
    return isVisible(field) && (field.value ?? field.innerText) === greeting.text;
  }

  async function fillGreeting(entry) {
    const { field, greeting } = entry;
    if (!isVisible(field) || (field.value ?? field.innerText).trim()) return false;
    const view = field.ownerDocument.defaultView;
    if (field.isContentEditable) field.innerText = greeting.text;
    else {
      const proto = field.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, greeting.text);
    }
    field.dispatchEvent(new view.Event('input', { bubbles: true }));
    field.dispatchEvent(new view.Event('change', { bubbles: true }));
    await sleep(100);
    return greetingIntact(entry);
  }

  async function processCard(card, info, key, cfg, dryRun, seen, picked) {
    await patchRun((run) => {
      run.counts.scanned += 1;
      run.current = `查看：${formatJob(info)}`;
    });

    const pre = !picked.evaluation && S.getPrefilterReject(
      { ...info, cardText: info.rawText },
      cfg,
      seen,
    );
    if (pre) {
      await recordSkipped(info, key, pre, { seenStatus: info.alreadyContacted ? 'exists' : '' });
      return { failure: false, applied: false, prefiltered: true };
    }

    const previous = getDetailInfo();
    const previousSig = previous ? previous.signature : '';
    if (runLocal.quick && (!card.isConnected || !S.poolMatches(info, extractCardInfo(card, true)))) {
      await recordSkipped(info, key, '卡片已更新，未点击');
      return { applied: false };
    }
    if (stopping || !card.isConnected) return { failure: false, applied: false };
    safeClick(card);
    let detail = await waitForDetail(info, previousSig, Math.min(2200, cfg.delays.detailSeconds * 1000));
    if (!detail) {
      const block = detectGlobalBlock();
      if (block) return { stop: block };
      const refreshed = card.isConnected ? card : getJobCards().find(node =>
        node.querySelector('a[href*="/job_detail/"]')?.pathname === '/job_detail/' + info.jobId + '.html');
      if (!stopping && refreshed && S.poolMatches(info, extractCardInfo(refreshed, runLocal.quick))) {
        const inner = refreshed.querySelector('.job-card-body, .job-info');
        if (!matchesDetail(info, getDetailInfo())) safeClick(inner || refreshed);
        detail = await waitForDetail(info, previousSig, cfg.delays.detailSeconds * 1000);
      }
    }
    if (stopping) return { stop: { code: 'stopped', message: '已停止任务。' } };
    if (!detail) {
      const block = detectGlobalBlock();
      if (block) return { stop: block };
      const fresh = getDetailInfo();
      if (matchesDetail(info, fresh) && (fresh.alreadyContacted || (runLocal.quick && !fresh.contact && fresh.action.kind === 'immediate'))) {
        await recordSkipped(info, key, fresh.alreadyContacted ? '已建立沟通' : '该职位未显示可唯一核对的招聘方称呼');
        return { applied: false };
      }
      const reason = !fresh ? '未加载详情面板' : !matchesDetail(info, fresh) ? '详情与卡片不一致' :
        fresh.action.kind === 'none' ? '详情无可用沟通入口' : '无法确认已切换到目标岗位';
      await recordFailed(info, reason);
      return { failure: true, applied: false, noPanel: !fresh };
    }

    const mergedTitle = detail.title && (!info.title || S.norm(detail.title).includes(S.norm(info.title)))
      ? detail.title
      : (info.title || detail.title);
    const tags = [];
    for (const tag of [...(info.tags || []), ...(detail.tags || [])]) {
      const t = clean(tag);
      if (t && !tags.includes(t)) tags.push(t);
    }
    const job = {
      ...info,
      ...detail,
      title: mergedTitle,
      tags,
      content: detail.content || '',
      address: detail.address || '',
      activeText: detail.activeText || info.activeText || '',
      isHeadhunter: Boolean(info.isHeadhunter || detail.isHeadhunter),
      alreadyContacted: Boolean(info.alreadyContacted || detail.alreadyContacted),
      cardText: info.rawText,
    };

    const evaluation = picked.evaluation || S.evaluateJob(job, cfg);
    const unrelated = S.unrelatedSearchHit(job, runLocal.queue[runLocal.queueIndex].keyword);
    if (!evaluation.pass || unrelated) {
      const reason = evaluation.reasons[0] || unrelated || '不符合筛选条件';
      await recordSkipped(job, key, reason, { seenStatus: job.alreadyContacted ? 'exists' : '' });
      return { failure: false, applied: false };
    }

    const greeting = picked.greeting || S.chooseGreeting(job, cfg.greeting.includeClosing, Infinity, cfg.roleBook);
    if (cfg.roleBook.materials.length && !greeting) {
      await recordSkipped(job,key,'岗位或文字资料不唯一，未发起沟通');
      return {applied:false};
    }
    if (greeting?.resume) evaluation.profile = {...evaluation.profile,resumeName:greeting.resume};
    const delivery = { greeting, filled: false, resume: '' };
    const entry = inspectGreeting(getDetailContainer(), job, cfg);
    if (cfg.greeting.mode === 'strict' && !entry.field) {
      await recordSkipped(job, key, entry.error || '没有可预填的招呼框，按设置跳过');
      return { failure: false, applied: false };
    }
    if (entry.field) delivery.greeting = entry.greeting;
    if (runLocal.autoFollow && (!job.jobId || !job.company || !job.contact || !delivery.greeting)) {
      await recordSkipped(job, key, '发送首条话术需要可核对的职位、公司、招聘方和交流词');
      return { applied: false };
    }
    if (runLocal.single) {
      const wanted = runLocal.single;
      const identity = { title: job.title, company: job.company, greeting: delivery.greeting?.id, contact: job.contact };
      if (job.jobId !== wanted.jobId || !identity.company || !identity.greeting || entry.error ||
          detail.action.kind !== 'immediate' || (!dryRun && Object.keys(identity).some(k => identity[k] !== wanted[k]))) {
        await recordSkipped(job, key, entry.error || '职位、公司、话术或沟通状态未通过单岗核对');
        return { applied: false };
      }
      if (dryRun) await patchRun(run => Object.assign(run.single, identity));
    }
    await recordMatched(job, evaluation, delivery.greeting);
    if (dryRun) return { failure: false, applied: false };

    const action = detail.action && detail.action.kind ? detail.action : findActionState(getDetailContainer());
    if (action && action.kind === 'already') {
      await recordSkipped(job, key, '已沟通 / 继续沟通', { seenStatus: 'exists' });
      return { failure: false, applied: false };
    }
    if (!action || action.kind !== 'immediate' || !action.element) {
      await recordFailed(job, '未找到“立即沟通”按钮');
      return { failure: true, applied: false };
    }

    const stop = (message, code = 'manual_attention') => ({ stop: { code, message } });
    if (entry.error) return stop(entry.error);
    const target = runLocal.queue[runLocal.queueIndex];
    const ready = () => {
      const fresh = getDetailInfo();
      return !stopping && (!runLocal.goal || runLocal.counts.applied < runLocal.goal) &&
        S.todayKey(new Date()) === S.todayKey(new Date(runLocal.startedAt)) &&
        (runLocal.source !== 'list' || (!runLocal.completedIds.includes(job.jobId) && runLocal.pool?.some(row => S.poolMatches(row, job)))) &&
        S.urlMatchesJobQuery(getEffectiveHref(), target.url) &&
        matchesDetail(info, fresh) && fresh.content === detail.content && fresh.address === detail.address &&
        fresh.detailId === detail.detailId && fresh.detailCompany === detail.detailCompany && fresh.contact === detail.contact &&
        fresh.tags.join('|') === detail.tags.join('|') &&
        fresh.action.kind === 'immediate' && fresh.action.element === action.element &&
        !detectGlobalBlock() && !findUnknownBlockingDialog(getOverlayState()) && !findSuccessFeedback(getOverlayState());
    };
    if (S.todayKey(new Date()) !== S.todayKey(new Date(runLocal.startedAt))) return stop('已跨日，不使用次日名额。','day_ended');
    if (await shouldStop()) return stop('已停止任务。', 'stopped');
    if (!ready()) return stop('职位详情或页面状态变化，未点击沟通。');
    if (entry.field && !await fillGreeting(entry)) return stop('话术回读不一致，未点击沟通。');
    delivery.filled = Boolean(entry.field);
    // 先落盘再点击。标签页意外关闭或没有收到回执时，下一轮不会再次联系。
    await mutateHistory(history => S.markSeen(history, key, 'pending', Date.now(), job));
    if (await shouldStop() || !ready() || (entry.field && !greetingIntact(entry)) || !safeClick(action.element)) {
      await releasePending(key);
      return stop(stopping ? '已停止任务。' : '提交前页面发生变化，未点击沟通。', stopping ? 'stopped' : 'manual_attention');
    }

    const feedback = await handleApplyFeedback(job, evaluation.profile, cfg, delivery);
    if (delivery.quota && feedback.status !== 'applied') {
      await mutateHistory(h => S.reconcileQuota(S.ensureDaily(h, S.todayKey(new Date())), delivery.quota));
    }
    if (feedback.status === 'stop') {
      if (feedback.code === 'platform_limit' || feedback.beforeSelection) await releasePending(key);
      else feedback.message += ' 该职位已标为待核实，不自动重试。';
      return { failure: false, applied: false, stop: { code: feedback.code, message: feedback.message } };
    }
    if (feedback.status === 'unavailable') {
      await recordUnavailable(job, key, feedback.message);
      return { failure: false, applied: false, returnToList:feedback.returnToList };
    }
    if (feedback.status === 'failed') {
      await recordFailed(job, feedback.message);
      return stop(feedback.message + '，已标为待核实，不自动重试。', 'unconfirmed');
    }
    await recordApplied(job, key, evaluation, feedback.message || '', delivery);
    if (feedback.stopAfter) {
      return {
        failure: false,
        applied: true,
        stop: { code: 'manual_attention', message: feedback.message || '消息已发送，但需要手动关闭弹窗。' },
      };
    }
    return { failure: false, applied: true };
  }

  /* ------------------------- 页面与职位抽取 ------------------------- */

  function isVisible(element) {
    if (!element || !element.ownerDocument || !element.isConnected) return false;
    const view = element.ownerDocument.defaultView || window;
    const style = view.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function clean(value) {
    return S.cleanText(value);
  }

  function pickText(root, selectors, limit) {
    for (const selector of selectors) {
      let elements;
      try {
        elements = root.querySelectorAll(selector);
      } catch (_error) {
        continue;
      }
      for (const element of elements) {
        if (!isVisible(element)) continue;
        const text = clean(element.innerText || element.textContent);
        if (text) return text.slice(0, limit || 200);
      }
    }
    return '';
  }

  function domOrder(a, b) {
    if (a === b) return 0;
    const pos = a.compareDocumentPosition(b);
    return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  }

  function safeClick(element) {
    if (!element || !isVisible(element)) return false;
    try {
      element.scrollIntoView({ block: 'center', inline: 'center' });
    } catch (_error) {
      // 忽略不可滚动容器。
    }
    try {
      element.click();
      return true;
    } catch (_error) {
      return false;
    }
  }

  function classChain(element, depth) {
    const chain = [];
    let node = element;
    for (let i = 0; i < (depth || 5) && node; i += 1, node = node.parentElement) {
      const cls = (typeof node.className === 'string' ? node.className : '').split(/\s+/).filter(Boolean).slice(0, 3).join('.');
      chain.push(`${node.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`);
    }
    return chain.join(' < ');
  }

  function collectLayoutDiagnostics() {
    const out = [];
    const jobLinks = Array.from(document.querySelectorAll('a[href*="/job_detail/"]')).filter(isVisible);
    out.push(`DOM诊断: path=${location.pathname}; jobLinks=${jobLinks.length}; iframes=${document.querySelectorAll('iframe').length}; bodyText=${clean(document.body.innerText || '').length}`);
    for (const link of jobLinks.slice(0, 3)) {
      out.push(`LINK: ${clean(link.innerText).slice(0, 30)} | ${(link.getAttribute('href') || '').slice(0, 60)} | ${classChain(link, 6).slice(0, 240)}`);
    }
    const tokens = new Set();
    for (const element of document.querySelectorAll('[class]')) {
      if (tokens.size >= 70) break;
      const cls = typeof element.className === 'string' ? element.className : '';
      for (const token of cls.split(/\s+/)) {
        if (token && token.length < 45 && /job|card|detail|chat|btn|position|search|list/i.test(token)) tokens.add(token);
      }
    }
    out.push('CLASSES: ' + Array.from(tokens).slice(0, 55).join(' ').slice(0, 320));
    const applyEls = Array.from(document.querySelectorAll('button, a, [role="button"], div, span'))
      .filter((el) => isVisible(el) && clean(el.innerText || '') === '立即沟通')
      .slice(0, 3);
    for (const el of applyEls) out.push('APPLY: ' + classChain(el, 4).slice(0, 260));
    const descEl = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, span'))
      .find((el) => isVisible(el) && clean(el.innerText || '') === '职位描述');
    if (descEl) {
      out.push('DESC: ' + classChain(descEl, 4).slice(0, 260));
      const parent = descEl.parentElement;
      if (parent) out.push('DESC_CHILD: ' + Array.from(parent.children).slice(0, 6).map((el) => `${el.tagName.toLowerCase()}.${(typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`).join(' | ').slice(0, 260));
    }
    return out;
  }

  function getJobCards() {
    const raw = [];
    for (const selector of CARD_SELECTORS) {
      for (const element of document.querySelectorAll(selector)) {
        if (isVisible(element)) raw.push(element);
      }
    }
    if (!raw.length) {
      for (const link of document.querySelectorAll('a.job-name[href*="/job_detail/"], a[href*="/job_detail/"]')) {
        if (!isVisible(link)) continue;
        let node = link.parentElement;
        for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
          if (
            node.matches('li, .job-card-wrapper, .job-card-wrap, .job-card-box, [class*="job-card"]') &&
            clean(node.innerText || node.textContent).length > 15
          ) {
            raw.push(node);
            break;
          }
        }
      }
    }
    const unique = new Set(raw);
    const outermost = [...unique].filter((element) => {
      if (!isVisible(element)) return false;
      if (clean(element.innerText || element.textContent).length <= 10) return false;
      if (!element.querySelector('.job-name, .job-title, [class*="job-title"]')) return false;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (unique.has(parent)) return false;
      }
      return true;
    });
    return outermost.sort(domOrder);
  }

  function extractCardInfo(card, quick = false) {
    const title = pickText(card, ['.job-name', '.job-title', '.job-card-left .job-name', '[class*="job-name"]'], 100);
    const salary = quick ? '' : pickText(card, ['.job-salary', '.salary', '.salary-desc', '[class*="job-salary"]'], 40);
    const area = pickText(
      card,
      ['.job-area', '.job-area-wrapper', '.company-location', '[class*="job-area"]', '[class*="company-location"]'],
      100,
    );
    const company = pickText(
      card,
      ['.company-name', '.boss-name', '.company-info .name', '.company-text .name', '[class*="company-name"]'],
      100,
    );
    const tags = [];
    for (const element of card.querySelectorAll('.tag-list li, .job-tags span, .job-label-list span, .job-card-body .tag-list span, .job-info .info-desc li, .job-tag-list li')) {
      if (!isVisible(element)) continue;
      const text = clean(element.innerText || element.textContent);
      if (text && text.length <= 24 && !tags.includes(text)) tags.push(text);
    }
    const link = card.querySelector('a.job-name[href*="/job_detail/"], a[href*="/job_detail/"]') ||
      card.closest('a[href*="/job_detail/"]');
    let href = '';
    if (link) {
      href = link.getAttribute('href') || link.href || '';
      if (href) {
        try {
          href = new URL(href, location.origin).href;
        } catch (_error) {
          href = '';
        }
      }
    }
    let jobId = '';
    const match = href.match(/\/job_detail\/([^/?#]+)/);
    if (match) {
      jobId = decodeURIComponent(match[1]).replace(/\.html$/i, '');
    }
    if (!jobId) jobId = card.dataset.jobId || card.dataset.jobid || '';
    if (!jobId && link && link.dataset) {
      jobId = link.dataset.jobid || link.dataset.jobId || '';
    }
    const rawText = clean(card.innerText || card.textContent).slice(0, 1600);
    if (quick) {
      const q = S.cardQualifications(title, tags, rawText);
      return { quick:true, title, company, area, jobId, href: href.split(/[?#]/)[0], tags: q.skills,
        experience: q.experience, education: q.education, senior: q.senior,
        rawText: [q.education, q.experience].join(' '), alreadyContacted: /已沟通|继续沟通/.test(rawText) };
    }
    const className = typeof card.className === 'string' ? card.className : '';
    const activeMatch = rawText.match(/刚刚活跃|今日活跃|今天活跃|本周活跃|本月活跃|本年活跃|在线|\d+\s*(?:分钟|小时|天|周|个月|月|年)前活跃/);
    return {
      title,
      salary,
      area,
      company,
      tags,
      href,
      jobId,
      rawText,
      activeText: activeMatch ? activeMatch[0] : '',
      isHeadhunter: /猎头/.test(rawText) || /gold[-_]?hunter/i.test(className),
      alreadyContacted: /已沟通|继续沟通/.test(rawText),
    };
  }

  function getDetailContainer() {
    const candidates = [];
    for (const selector of DETAIL_SELECTORS) {
      for (const element of document.querySelectorAll(selector)) {
        if (!isVisible(element)) continue;
        if (element.closest('.job-card-wrapper, .job-card-wrap, .job-card-box, .job-list-box, .job-list')) continue;
        if (runLocal?.quick) {
          if (element.querySelector('.job-name, .job-detail-name, [class*="job-name"]') &&
              element.querySelector('.btn-startchat, .op-btn-chat, .btn-chat, [class*="startchat"], button, .btn')) return element;
          continue;
        }
        const text = clean(element.innerText || element.textContent);
        if (text.length < 15 || text.length > 30000) continue;
        candidates.push({ element, length: text.length });
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.length - a.length);
    return candidates[0].element;
  }

  function findActionState(root) {
    const inspect = (scope, allowDocument) => {
      if (!scope) return null;
      const candidates = [];
      const seen = new Set();
      for (const selector of ['.btn-startchat', '.op-btn-chat', '.btn-chat', '[class*="startchat"]', BUTTON_LIKE_SELECTOR]) {
        let elements;
        try {
          elements = allowDocument ? document.querySelectorAll(selector) : scope.querySelectorAll(selector);
        } catch (_error) {
          continue;
        }
        for (const element of elements) {
          if (seen.has(element) || !isVisible(element)) continue;
          if (!scope.contains(element) && !allowDocument) continue;
          if (element.closest('.job-card-wrapper, .job-card-wrap, .job-card-box, .job-list-box, [class*="similar-job"]')) continue;
          seen.add(element);
          candidates.push(element);
        }
      }
      let already = null;
      for (const element of candidates) {
        if (element.disabled || element.getAttribute('aria-disabled') === 'true') continue;
        const text = S.norm(element.innerText || element.textContent);
        if (!text || text.length > 16) continue;
        if (text === '立即沟通') {
          return { kind: 'immediate', element, text: clean(element.innerText || element.textContent) };
        }
        if (!already && (text === '继续沟通' || text === '已沟通')) {
          already = { kind: 'already', element, text: clean(element.innerText || element.textContent) };
        }
      }
      return already;
    };
    return inspect(root, false) || { kind: 'none', element: null, text: '' };
  }

  function getDetailInfo() {
    const root = getDetailContainer();
    if (!root) return null;
    if (runLocal?.quick) {
      // 这里只核对收件人和操作按钮，不提取职位正文、地址或活跃度。
      const title = pickText(root, ['.job-name', '.job-detail-name', '[class*="job-name"]'], 100);
      const detailCompany = pickText(root, ['.company-name', '.company-info .name'], 100);
      const action = findActionState(root);
      const detailId = action.element?.dataset.jobId || action.element?.dataset.jobid || root.dataset.jobId || root.dataset.jobid || '';
      const recruiter = [...root.querySelectorAll('.boss-info, .info-public, .boss-name, .boss-title, [class*="boss-"], [class*="recruiter"], [class*="job-publisher"]')]
        .filter(isVisible).map(el => el.innerText || '').filter(t => t.length < 240).join(' ');
      const names = [...root.querySelectorAll('.name, .boss-name, .info-public, .recruiter-name')]
        .filter(el => isVisible(el) && !el.closest('.company-info, .job-sec-text, .job-description'))
        .filter(el => /在线|活跃/.test(el.innerText) || el.closest('.boss-info, .boss-name, .recruiter-name, [class*="job-boss"]'))
        .map(el => el.innerText.split(/\s*\n/)[0]);
      const keys = [...new Set(names.map(S.displayContactKey).filter(Boolean))];
      const contact = S.contactKey(recruiter) || (keys.length === 1 ? keys[0] : '');
      return { title, detailCompany, detailId, action, contact, tags: [], alreadyContacted: action.kind === 'already',
        signature: [title, detailId, detailCompany, contact, action.kind].join('|') };
    }
    const text = clean(root.innerText || root.textContent);
    if (text.length < 15) return null;

    const title = pickText(root, ['.job-name', '.job-detail-name', '[class*="job-name"]'], 100);
    let content = '';
    // 优先读取标题为“职位描述 / 岗位职责”的区块，避免把公司介绍误当成岗位内容。
    for (const section of root.querySelectorAll('.job-detail-section, [class*="job-detail-section"], .job-detail-body, [class*="job-detail-body"]')) {
      if (!isVisible(section)) continue;
      const heading = clean(
        (section.querySelector('h1, h2, h3, h4, .job-sec-title, [class*="sec-title"], [class*="section-title"]') || {}).innerText || '',
      );
      if (!/职位描述|岗位职责|工作内容|职位详情|岗位描述/.test(heading)) continue;
      const body = section.querySelector('.job-sec-text, .job-description, [class*="job-sec-text"], [class*="job-description"], .desc, p.desc, .text');
      if (!body || !isVisible(body)) continue;
      const value = clean(body.innerText || body.textContent);
      if (value.length >= 15) {
        content = value.slice(0, 9000);
        break;
      }
    }
    const contentParts = [];
    if (!content) {
      for (const selector of [
        '.job-detail-body .desc',
        '.job-detail-box .desc',
        '.job-detail-body p.desc',
        'p.desc',
        '.job-sec-text',
        '.job-description',
        '.job-detail-section .job-sec-text',
        '[class*="job-sec-text"]',
        '[class*="job-description"]',
        '.job-detail-body .text',
      ]) {
        for (const element of root.querySelectorAll(selector)) {
          if (!isVisible(element)) continue;
          if (element.closest('.job-card-wrapper, .job-card-wrap, .job-card-box, .job-list-box')) continue;
          if (element.closest('[class*="company-info"], [class*="company-intro"], [class*="brand-info"], .job-company-info')) continue;
          const section = element.closest('.job-detail-section, [class*="job-detail-section"]');
          if (section) {
            const heading = clean(
              (section.querySelector('h1, h2, h3, h4, .job-sec-title, [class*="sec-title"], [class*="section-title"]') || {}).innerText || '',
            );
            if (/公司介绍|公司简介|企业介绍|工商信息|公司信息/.test(heading)) continue;
          }
          const value = clean(element.innerText || element.textContent);
          if (value.length >= 20) contentParts.push(value);
        }
      }
      if (contentParts.length) {
        content = Array.from(new Set(contentParts)).sort((a, b) => b.length - a.length)[0].slice(0, 9000);
      } else {
        const sectionMatch = text.match(/(?:职位描述|岗位职责|工作内容|职位详情)[：:\s]*([\s\S]{20,5000})/);
        content = sectionMatch ? sectionMatch[1].slice(0, 6000) : text.slice(0, 6000);
      }
    }

    let address = pickText(
      root,
      ['.location-address', '.job-address', '.company-address', '.work-address', '.job-location', '[class*="location-address"]', '[class*="job-address"]'],
      180,
    );
    if (!address) {
      const idx = text.search(/工作地址|上班地址|办公地址|工作地点/);
      if (idx >= 0) {
        address = text
          .slice(idx, idx + 200)
          .replace(/^(?:工作地址|上班地址|办公地址|工作地点)[：:\s]*/, '')
          .split(/公司介绍|公司信息|工商信息|职位描述|查看地图|竞争力分析/)[0]
          .trim()
          .slice(0, 160);
      }
    }

    const tags = [];
    for (const selector of [
      '.job-keyword-list li',
      '.job-tags span',
      '.job-tag-list span',
      '[class*="job-keyword"] li',
      '[class*="job-keyword"] span',
      '.tag-list li',
    ]) {
      for (const element of root.querySelectorAll(selector)) {
        if (!isVisible(element)) continue;
        const value = clean(element.innerText || element.textContent);
        if (value && value.length <= 24 && !tags.includes(value)) tags.push(value);
      }
    }

    let activeText = '';
    for (const selector of ['.boss-active-time', '.info-public', '.boss-active-time-desc', '[class*="active-time"]']) {
      const element = root.querySelector(selector);
      if (element && isVisible(element)) {
        const value = clean(element.innerText || element.textContent);
        if (value && value.length <= 32 && /活跃|在线|刚刚|今日|本周|本月|\d/.test(value)) {
          activeText = value;
          break;
        }
      }
    }
    if (!activeText) {
      const m = text.match(/刚刚活跃|今日活跃|今天活跃|本周活跃|本月活跃|本年活跃|在线|\d+\s*(?:分钟|小时|天|周|个月|月|年)前活跃/);
      if (m) activeText = m[0];
    }

    const header = text.slice(0, 500);
    const bossText = Array.from(root.querySelectorAll('.boss-info, .info-public, .boss-title, [class*="boss-title"], [class*="boss-info"]'))
      .filter(isVisible)
      .map((el) => clean(el.innerText || el.textContent))
      .join(' ')
      .slice(0, 300);
    const isHeadhunter = /猎头/.test(bossText) || /猎头顾问|猎头服务|猎头职位/.test(header);
    const contact = S.contactKey(bossText) || S.contactKey(root.innerText);
    const action = findActionState(root);
    return {
      text,
      contact,
      title,
      content,
      address,
      tags,
      activeText,
      isHeadhunter,
      companyIntro: pickText(root, ['.company-intro', '.company-description', '.company-info .desc'], 600),
      detailCompany: pickText(root, ['.company-name', '.company-info .name'], 100),
      detailId: action.element?.dataset.jobId || action.element?.dataset.jobid || root.dataset.jobId || root.dataset.jobid || '',
      alreadyContacted: action.kind === 'already',
      action,
      signature: `${S.fnv1a(text.slice(0, 2200))}:${text.length}`,
    };
  }

  function matchesDetail(info, detail) {
    if (!detail || !info.title || !detail.title) return false;
    if (detail.detailId && info.jobId && detail.detailId !== info.jobId) return false;
    if (detail.detailCompany && info.company && S.norm(detail.detailCompany) !== S.norm(info.company)) return false;
    return S.norm(detail.title) === S.norm(info.title);
  }

  async function waitForDetail(info, previousSig, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let stable = '';
    while (!stopping && Date.now() < deadline) {
      const detail = getDetailInfo();
      const matches = matchesDetail(info, detail) && (runLocal?.quick ? detail.contact && detail.action.kind !== 'none' : detail.text.length > 20) &&
        (detail.signature !== previousSig || (info.jobId && detail.detailId === info.jobId) ||
          (runLocal?.quick && info.company && [...getDetailContainer().querySelectorAll('.boss-info, .info-public, [class*="boss-"], .name')]
            .some(el => {
              const lines = (el.parentElement?.innerText || '').split('\n').filter(s => s.length < 120);
              return lines.some(line => S.norm(line.split('·')[0]) === S.norm(info.company));
            })) ||
          (info.company && detail.detailCompany && S.norm(info.company) === S.norm(detail.detailCompany)));
      if (matches && stable === detail.signature) return detail;
      stable = matches ? detail.signature : '';
      await sleep(180);
    }
    return null;
  }

  function findScrollContainer() {
    for (const selector of [
      '.job-list-container',
      '.job-list',
      '.job-list-wrapper',
      '.recommend-job-list',
      '.job-recommend-result',
      '.recommend-result-inner',
      '.page-job-inner',
      '.job-search-wrapper',
    ]) {
      const element = document.querySelector(selector);
      if (!element || !isVisible(element)) continue;
      if (element.scrollHeight > element.clientHeight + 20) return element;
    }
    const firstCard = getJobCards()[0];
    let node = firstCard ? firstCard.parentElement : null;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight + 20) {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll|overlay)/.test(style.overflowY || '')) return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function explicitEmptyList() {
    if (document.querySelector('a[href*="/job_detail/"]') || hasRunnableChildFrame() ||
        [...document.querySelectorAll('.job-list-box [aria-busy=true],.job-list-loading,.job-list-skeleton')].some(isVisible)) return false;
    return listExhausted() || [...document.querySelectorAll('.job-empty,.job-list-box .empty,.job-list-container .empty,.empty-state')].some(n =>
      isVisible(n) && /^(暂无相关职位|没有相关职位|未找到相关职位|没有找到匹配的职位)[~～！!。]*$/.test(S.norm(n.innerText)));
  }

  function listExhausted() {
    // 只有明确的结束提示且没有可翻页控件时才省略滚动重试。
    const selectors = '.job-list-container .empty, .job-list-box .empty, .job-list-container .no-more, ' +
      '.job-list-box .no-more, .job-list-container .no-more-text, .job-list-box .loading-wait, .job-empty, .job-list-end';
    const end = [...document.querySelectorAll(selectors)].some(node => isVisible(node) &&
      /^(?:暂时|已经|已)?(?:没有更多(?:职位|内容)?了?|暂无更多职位|已加载全部职位|到底了|没有找到相关职位)[~～！!。]*$/.test(S.norm(node.innerText)));
    return end && !findNextPageButton();
  }

  function findNextPageButton() {
    const candidates = [];
    const icon = document.querySelector('.ui-icon-arrow-right, [class*="page-next"] .ui-icon-arrow-right');
    if (icon) {
      const button = icon.closest('button, a, li, .page-next, [class*="page-next"], [class*="next"]');
      if (button) candidates.push(button);
    }
    for (const selector of ['.page-next', '[class*="page-next"]', 'button[aria-label*="下一页"]', 'a[title*="下一页"]']) {
      for (const element of document.querySelectorAll(selector)) candidates.push(element);
    }
    for (const element of candidates) {
      if (!isVisible(element)) continue;
      const className = typeof element.className === 'string' ? element.className : '';
      if (element.disabled || element.getAttribute('aria-disabled') === 'true' || /disabled|disable/i.test(className)) continue;
      return element;
    }
    return null;
  }

  async function loadMore(cfg) {
    const id = card => card.querySelector('a[href*="/job_detail/"]')?.pathname ||
      card.dataset.jobId || card.dataset.jobid || S.jobKey(extractCardInfo(card, runLocal?.quick));
    const before = new Set(getJobCards().map(id));
    const hasNew = () => getJobCards().some(card => !before.has(id(card)));

    const scroller = findScrollContainer();
    const isDocument = scroller === document.scrollingElement || scroller === document.documentElement || scroller === document.body;
    if (!isDocument && scroller) {
      try {
        scroller.scrollTo({ top: Math.max(0, scroller.scrollHeight - scroller.clientHeight - 100), behavior: 'auto' });
      } catch (_error) {
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - 100);
      }
      await interruptibleSleep(250);
      try {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'auto' });
      } catch (_error) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      try {
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      } catch (_error) {
        // 忽略。
      }
    } else {
      window.scrollTo(0, Math.max(0, document.documentElement.scrollHeight - window.innerHeight - 100));
      await interruptibleSleep(220);
      window.scrollTo(0, document.documentElement.scrollHeight);
    }
    try {
      window.dispatchEvent(new Event('scroll'));
    } catch (_error) {
      // 忽略。
    }

    const deadline = Date.now() + cfg.delays.pageSeconds * 1000;
    while (Date.now() < deadline) {
      if (stopping) return false;
      if (hasNew()) return true;
      await sleep(250);
    }

    if (stopping || hasNew()) return !stopping;
    const nextButton = findNextPageButton();
    if (nextButton) {
      safeClick(nextButton);
      const nextDeadline = Date.now() + cfg.delays.pageSeconds * 1000;
      while (Date.now() < nextDeadline) {
        if (stopping) return false;
        if (hasNew()) return true;
        await sleep(250);
      }
    }
    return false;
  }

  /* ------------------------- 弹窗、验证与简历选择 ------------------------- */

  function collectOverlays() {
    const result = [];
    const seen = new Set();
    const add = (element, isDialog) => {
      if (seen.has(element) || !isVisible(element)) return;
      const text = clean(element.innerText || element.textContent);
      if (text.length < 2 || text.length > 1200) return;
      seen.add(element);
      const rect = element.getBoundingClientRect();
      result.push({ element, text, isDialog, area: rect.width * rect.height });
    };
    const docs = getSearchDocuments();
    for (const doc of docs) {
      for (const selector of DIALOG_SELECTORS) {
        let elements;
        try {
          elements = doc.querySelectorAll(selector);
        } catch (_error) {
          continue;
        }
        for (const element of elements) add(element, true);
      }
      for (const selector of TOAST_SELECTORS) {
        let elements;
        try {
          elements = doc.querySelectorAll(selector);
        } catch (_error) {
          continue;
        }
        for (const element of elements) {
          if (seen.has(element)) continue;
          add(element, false);
        }
      }
    }
    result.sort((a, b) => a.text.length - b.text.length);
    return result;
  }

  function getOverlayState() {
    const all = collectOverlays();
    const dialogs = all.filter((item) => item.isDialog);
    return { all, dialogs, text: all.map((item) => item.text).join('\n') };
  }

  function clickableIn(root) {
    const output = [];
    const seen = new Set();
    const scopes = root && root.querySelectorAll ? [root] : [];
    const add = (element) => {
      if (seen.has(element) || !isVisible(element)) return;
      if (element.disabled || element.getAttribute('aria-disabled') === 'true') return;
      const className = typeof element.className === 'string' ? element.className : '';
      if (/disabled|disable/i.test(className)) return;
      const text = clean(element.innerText || element.textContent);
      if (!text || text.length > 40) return;
      seen.add(element);
      output.push({ element, text, normalized: S.norm(text), depth: 0 });
    };
    if (root && root.matches && root.matches(BUTTON_LIKE_SELECTOR)) add(root);
    for (const scope of scopes) {
      for (const element of scope.querySelectorAll(BUTTON_LIKE_SELECTOR)) add(element);
    }
    return output;
  }

  function findClickableByText(root, options) {
    const opts = options || {};
    const exact = (opts.exact || []).map(S.norm);
    const contains = (opts.contains || []).map(S.norm);
    const candidates = clickableIn(root);
    for (const wanted of exact) {
      const found = candidates.find((c) => c.normalized === wanted);
      if (found) return found.element;
    }
    for (const wanted of contains) {
      const hits = candidates
        .filter((c) => c.normalized.includes(wanted) && c.normalized.length <= wanted.length + 8)
        .sort((a, b) => a.normalized.length - b.normalized.length);
      if (hits.length) return hits[0].element;
    }
    return null;
  }

  function findClickableInOverlays(overlay, options, dialogOnly) {
    const items = (dialogOnly ? overlay.dialogs : overlay.all).slice().sort((a, b) => a.area - b.area || a.text.length - b.text.length);
    for (const item of items) {
      const button = findClickableByText(item.element, options);
      if (button) return button;
    }
    return null;
  }

  function findSuccessFeedback(overlay) {
    const text = overlay.text;
    const successText = /已向\s*BOSS\s*发送消息|已向BOSS发送|已发送.*消息|消息已发送|发送成功|沟通成功|已成功沟通|打招呼成功|已向对方发送/i.test(text);
    if (successText) return true;
    for (const item of overlay.dialogs) {
      const buttons = clickableIn(item.element).map((b) => b.normalized);
      if (buttons.includes(S.norm('留在此页')) && /去沟通|已发送|已向|成功/.test(item.text)) return true;
    }
    return false;
  }

  function findBlockInText(text) {
    const value = clean(text);
    if (!value) return null;
    if (LOGIN_RE.test(value)) {
      return { code: 'login_required', message: 'BOSS 提示需要登录，请在当前浏览器完成登录后重新运行。' };
    }
    if (LIMIT_RE.test(value)) {
      return { code: 'platform_limit', message: 'BOSS 提示今日沟通已达上限，本轮已停止。' };
    }
    if (CHALLENGE_RE.test(value)) {
      const hit = value.match(CHALLENGE_RE);
      return { code: 'challenge', message: `BOSS 要求验证或提示操作受限（${hit ? hit[0] : '安全验证'}），请手动处理后重新运行。` };
    }
    return null;
  }

  function detectGlobalBlock() {
    try {
      const url = getEffectiveHref();
      if (S.requiresVerification(url) || S.requiresVerification(getTopHref())) {
        return { code: 'challenge', message: 'BOSS 跳转到了登录或安全验证页，请手动处理后重新运行。' };
      }
    } catch (_error) {
      // 忽略 URL 异常。
    }
    const overlayBlock = findBlockInText(getOverlayState().text);
    if (overlayBlock) return overlayBlock;
    const bodyText = getSearchDocuments()
      .map((doc) => runLocal?.quick && doc.querySelector('a[href*="/job_detail/"]')
        ? [...doc.querySelectorAll('[role="alert"],.error-page,.security-check,.verify-wrap,.login-box,.empty-state,.job-empty,.risk-tip,.captcha,.warning,.page-tip')]
          .filter(isVisible).map(el => clean(el.innerText)).join(' ')
        : clean(doc.body ? doc.body.innerText : ''))
      .join('\n');
    if (!bodyText) return null;
    if (/今日沟通人数已达上限|今日.{0,8}(?:沟通|投递|打招呼).{0,8}(?:上限|已达上限|已用完)|今日.{0,8}已达上限|您的IP地址存在异常行为/.test(bodyText)) {
      if (/IP地址存在异常/.test(bodyText)) {
        return { code: 'challenge', message: 'BOSS 提示当前 IP 存在异常，请检查网络或手动完成验证后再运行。' };
      }
      return { code: 'platform_limit', message: 'BOSS 提示今日沟通已达上限，本轮已停止。' };
    }
    if (/账号存在风险|账户存在风险|当前操作存在风险|访问过于频繁|操作过于频繁|请完成安全验证/.test(bodyText)) {
      return { code: 'challenge', message: 'BOSS 提示账号或操作存在风险，请手动检查并完成安全验证后重新运行。' };
    }
    if (/请先登录|登录已失效|请重新登录/.test(bodyText)) {
      return { code: 'login_required', message: 'BOSS 登录状态已失效，请重新登录后重新运行。' };
    }
    return null;
  }

  function isBlockingDialog(item) {
    if (!item || !item.isDialog) return false;
    if (item.text.length < 8) return false;
    const buttons = clickableIn(item.element);
    return buttons.length > 0 && item.area >= 1600;
  }

  function findUnknownBlockingDialog(overlay) {
    const sorted = overlay.dialogs
      .filter(isBlockingDialog)
      .sort((a, b) => a.text.length - b.text.length);
    return sorted[0] || null;
  }

  function findResumeDialogRoot(overlay) {
    const candidates = overlay.dialogs
      .filter((item) => /选择简历|请选择.*简历|简历选择|投递简历|发送简历/.test(item.text))
      .filter((item) => {
        try {
          return Boolean(item.element.querySelector('button, a, [role="button"], .btn, [class*="btn"], input[type="radio"], label, li, .resume-item'));
        } catch (_error) {
          return false;
        }
      })
      .sort((a, b) => a.text.length - b.text.length);
    return candidates[0] || null;
  }

  async function chooseResume(rootItem, resumeName, resumeOptions, entry, job) {
    const root = rootItem.element;
    const target = S.norm(resumeName || '');
    const useNewest = Boolean(resumeOptions && resumeOptions.useNewest);
    let option = null;

    const optionCandidates = [];
    for (const element of root.querySelectorAll('label, li, [role="radio"], [role="option"], .resume-item, [class*="resume-item"], [class*="resume-card"], [class*="resume-option"], .radio, [class*="radio-item"]')) {
      if (!isVisible(element)) continue;
      const text = clean(element.innerText || element.textContent);
      if (text.length < 1 || text.length > 160) continue;
      optionCandidates.push({ element, text, normalized: S.norm(text) });
    }

    if (target) {
      const matches = optionCandidates.filter(candidate => candidate.normalized === target ||
        [...candidate.element.querySelectorAll('span, strong, .name')].some(el => isVisible(el) && S.norm(el.innerText) === target));
      const distinct = matches.filter(candidate => !matches.some(other =>
        candidate !== other && candidate.element.contains(other.element)));
      if (distinct.length === 1) option = distinct[0].element;
      if (distinct.length > 1) return { ok: false, beforeSelection: true, message: '存在多份同名简历，请手动确认。' };
      if (!option) {
        return { ok: false, beforeSelection: true, message: `简历选择弹窗中没有找到「${resumeName || '指定简历'}」，已安全停止，请检查简历名称是否与 BOSS 中一致。` };
      }
    } else {
      const uniqueOptions = [];
      const seen = new Set();
      for (const candidate of optionCandidates) {
        if (!seen.has(candidate.normalized)) {
          seen.add(candidate.normalized);
          uniqueOptions.push(candidate);
        }
      }
      const checked = root.querySelector('input[type="radio"]:checked');
      if (useNewest && uniqueOptions.length >= 1) {
        // BOSS 的简历列表按新到旧排列；第一项即最新简历。
        option = uniqueOptions[0].element;
      } else if (checked) {
        option = checked.closest('label, li, [role="radio"], .resume-item, [class*="resume-item"], [class*="resume-card"]') || checked;
      } else {
        const selected = optionCandidates.find((c) => /(^|\s)(active|selected|checked)(\s|$)/.test(
          typeof c.element.className === 'string' ? c.element.className : '',
        ));
        if (selected) option = selected.element;
        else if (uniqueOptions.length === 1) option = uniqueOptions[0].element;
        else if (uniqueOptions.length > 1) {
          return { ok: false, message: '出现了简历选择弹窗，但还没有填写要选择的“BOSS 简历名称”，已安全停止。' };
        }
      }
    }

    if (!option) {
      return { ok: false, message: '未能识别简历选择弹窗中的简历选项，已安全停止。' };
    }

    if (await shouldStop() || !matchesDetail(job, getDetailInfo()) || !safeClick(option)) {
      return { ok: false, message: '任务已停止或职位发生变化，未继续选择简历。' };
    }
    await sleep(260);
    const radio = option.matches('input[type="radio"]') ? option : option.querySelector('input[type="radio"]');
    if (root.isConnected && ((radio && !radio.checked) || option.getAttribute('aria-checked') === 'false')) {
      return { ok: false, message: '简历未选中，未提交。' };
    }

    const confirm = findClickableByText(root, {
      exact: ['确定', '确认', '发送', '投递', '发送简历', '立即投递', '开始沟通', '立即沟通', '投递简历', '确认发送'],
      contains: ['确认发送', '发送简历', '确认投递'],
    });
    const selectedText = clean(option.innerText || option.textContent);
    if (confirm) {
      if (await shouldStop() || !matchesDetail(job, getDetailInfo()) || detectGlobalBlock() ||
          (entry?.field && !greetingIntact(entry)) || !safeClick(confirm)) {
        return { ok: false, message: '简历确认前页面状态变化，未提交。' };
      }
      await sleep(350);
      return { ok: true, selectedText, log: `已在简历弹窗中选择「${selectedText || resumeName || '默认简历'}」并确认` };
    }
    await sleep(600);
    if (!rootItem.element.isConnected || !isVisible(rootItem.element)) {
      return { ok: true, selectedText, log: `已在简历弹窗中选择「${selectedText || resumeName || '默认简历'}」` };
    }
    return { ok: false, message: '选择了简历，但弹窗中没有找到可点击的确认按钮，已安全停止。' };
  }

  function closeSuccessDialog(overlay) {
    for (const item of overlay.dialogs.slice().sort((a, b) => a.area - b.area)) {
      const close = item.element.querySelector('.dialog-close, .icon-close, .close, [class*="close"], [aria-label*="关闭"], [title*="关闭"]');
      if (close && isVisible(close)) {
        safeClick(close);
        return true;
      }
    }
    return false;
  }

  async function handleApplyFeedback(job, profile, cfg, delivery) {
    const deadlineBase = Date.now() + cfg.delays.detailSeconds * 1000;
    let deadline = deadlineBase;
    let resumeTried = false;
    let sawRemind = false;
    const hardDeadline = deadlineBase + 12000;

    while (Date.now() < Math.min(deadline, hardDeadline)) {
      if (stopping) return { status: 'stop', code: 'stopped', message: '已手动停止任务。' };
      const overlay = getOverlayState();
      const text = overlay.text;

      const block = findBlockInText(text) || detectGlobalBlock();
      if (block) return { status: 'stop', ...block };
      const notice = overlay.dialogs.find(item => S.parseQuotaNotice(item.text) &&
        /^温馨提示\s*您?(今天|今日)已与\s*\d+\s*位\s*BOSS\s*沟通[,，]?\s*还剩\s*\d+\s*次沟通机会哦?[。！!]?\s*(好|好的|我知道了)$/i.test(item.text));
      if (notice) {
        delivery.quota = S.parseQuotaNotice(notice.text);
        if (!delivery.quota.remaining) return {status:'stop',code:'platform_limit',message:'平台沟通机会已用完。'};
        if (!delivery.acknowledged) {
          const ack = findClickableByText(notice.element, {exact:['好','好的','我知道了']});
          if (!ack || await shouldStop() || !safeClick(ack)) return {status:'stop',code:'manual_attention',message:'请核对平台余额提示。'};
          delivery.acknowledged = true;
          await appendLog('info', '平台提示剩余 ' + delivery.quota.remaining + ' 次，继续核对本次沟通结果。');
        }
        await sleep(250);
        continue;
      }

      if (findSuccessFeedback(overlay)) {
        const stay = findClickableInOverlays(overlay, { exact: ['留在此页', '留在此页面'] }, false);
        if (stay) {
          safeClick(stay);
          const until = Date.now() + 1800;
          while (Date.now() < until && isVisible(stay)) await sleep(150);
          if (isVisible(stay)) {
            return { status: 'applied', stopAfter: true, message: '沟通成功，但弹窗未关闭，请手动核实。' };
          }
          return { status: 'applied', message: '已向 BOSS 发送消息（留在此页）' };
        }
        if (closeSuccessDialog(overlay)) {
          await sleep(280);
          return { status: 'applied', message: '已向 BOSS 发送消息' };
        }
        return {
          status: 'applied',
          stopAfter: true,
          message: '消息已发送，但未找到“留在此页”或关闭按钮，已停止并保留成功记录。',
        };
      }

      if (SOFT_WARN_RE.test(text)) {
        // BOSS 的“工作经历/学历不匹配”提醒：点击“继续沟通”会跳到聊天页并离开职位列表，
        // 因此批量模式优先选择“选择其他职位/关闭/取消”来跳过当前职位，继续处理后面的职位。
        const roots = overlay.dialogs
          .filter((item) => SOFT_WARN_RE.test(item.text))
          .sort((a, b) => a.text.length - b.text.length);

        let dismissBtn = null;
        for (const root of roots) {
          dismissBtn = findClickableByText(root.element, {
            exact: ['选择其他职位', '换一个职位', '换一个', '取消', '关闭', '我知道了', '知道了'],
            contains: ['选择其他职位'],
          });
          if (dismissBtn) break;
        }
        if (dismissBtn) {
          safeClick(dismissBtn);
          await appendLog('skip', 'BOSS 提示经历/学历不匹配，已选择“选择其他职位”并跳过该职位');
          await sleep(350);
          return { status: 'unavailable', message: 'BOSS 提示经历/学历不匹配，已跳过该职位' };
        }
        let closeBtn = null;
        for (const root of roots) {
          try {
            for (const el of root.element.querySelectorAll('[class*="close"], [aria-label*="关闭"], [title*="关闭"]')) {
              if (isVisible(el)) { closeBtn = el; break; }
            }
          } catch (_error) {
            // 忽略单节点查询失败。
          }
          if (closeBtn) break;
        }
        if (closeBtn) {
          safeClick(closeBtn);
          await appendLog('skip', 'BOSS 提示经历/学历不匹配，已关闭提醒并跳过该职位');
          await sleep(350);
          return { status: 'unavailable', message: 'BOSS 提示经历/学历不匹配，已跳过该职位' };
        }
        await sleep(1000);
        const remaining = getOverlayState().text;
        if (!SOFT_WARN_RE.test(remaining)) {
          return { status: 'unavailable', message: 'BOSS 提示经历/学历不匹配，提醒已消失，跳过该职位' };
        }
        if (runLocal.source === 'until_limit' && runLocal.mismatchRestart !== runLocal.queueIndex &&
            S.isExperienceNotice(text) && S.isExperienceNotice(remaining) &&
            !detectGlobalBlock() && !await shouldStop()) {
          return {status:'unavailable',returnToList:true,message:'BOSS 提示工作经历不匹配，跳过并返回列表'};
        }
        return {
          status: 'stop',
          code: 'soft_warning_action_required',
          message: `BOSS 的匹配度提醒弹窗没有“选择其他职位/关闭”按钮，已安全停止：${text.slice(0, 90)}`,
        };
      }

      let entry = null;
      let greetingRoot = null;
      for (const { element } of overlay.dialogs) {
        const candidate = inspectGreeting(element, job, cfg);
        if (candidate.error) return { status: 'stop', code: 'greeting_check', message: candidate.error };
        if (candidate.field) {
          if (entry && entry.field !== candidate.field) {
            return { status: 'stop', code: 'greeting_check', message: '出现多个招呼框，已停止。' };
          }
          entry = candidate;
          if (!greetingRoot && clickableIn(element).length) greetingRoot = element;
        }
      }
      if (entry) {
        if (delivery.filled || !greetingRoot || await shouldStop() || !matchesDetail(job, getDetailInfo()) ||
            !await fillGreeting(entry)) {
          return { status: 'stop', code: 'greeting_check', message: '无法确认招呼框或内容，已停止。' };
        }
        delivery.greeting = entry.greeting;
        delivery.filled = true;
      }

      if (!resumeTried && /选择简历|请选择.*简历|简历选择|投递简历|发送简历/.test(text)) {
        const resumeRoot = findResumeDialogRoot(overlay);
        if (resumeRoot) {
          const chosen = await chooseResume(
            resumeRoot,
            profile && profile.resumeName ? profile.resumeName : '',
            cfg.filters.resume, entry, job,
          );
          if (!chosen.ok) {
            return { status: 'stop', code: 'resume_not_found', message: chosen.message, beforeSelection: chosen.beforeSelection };
          }
          delivery.resume = chosen.selectedText;
          resumeTried = true;
          await appendLog('info', chosen.log || '已在简历弹窗中选择简历');
          deadline = Math.max(deadline, Date.now() + 4000);
          await sleep(220);
          continue;
        }
      }
      if (resumeTried && /选择简历|请选择.*简历|简历选择/.test(text)) {
        return { status: 'stop', code: 'resume_not_selected', message: '简历选择弹窗仍未关闭，请手动确认后再运行。' };
      }

      if (entry) {
        const submit = findClickableByText(greetingRoot, {
          exact: ['确认发送', '发送', '发送招呼语', '立即沟通', '确认沟通', '打招呼', '开始沟通'],
        });
        if (!submit || await shouldStop() || !matchesDetail(job, getDetailInfo()) ||
            !greetingIntact(entry) || detectGlobalBlock() || !safeClick(submit)) {
          return { status: 'stop', code: 'greeting_check', message: '未确认话术提交按钮或内容，请手动检查。' };
        }
        await sleep(300);
        continue;
      }

      if (/开聊提醒|开聊提示/.test(text)) {
        if (sawRemind || await shouldStop() || !matchesDetail(job, getDetailInfo())) {
          return { status: 'stop', code: 'manual_attention', message: '开聊提醒重复或状态变化，已停止。' };
        }
        const confirm = findClickableInOverlays(overlay, {
          exact: ['留在此页', '继续沟通', '仍要沟通', '确认沟通', '确定', '确认', '我知道了', '好的'],
          contains: ['继续沟通'],
        }, true);
        if (!confirm) {
          return { status: 'stop', code: 'unknown_modal', message: `“开聊提醒”弹窗中没有找到确认按钮，已安全停止：${text.slice(0, 80)}` };
        }
        sawRemind = true;
        safeClick(confirm);
        await appendLog('info', '已确认“开聊提醒”提示');
        deadline = Math.max(deadline, Date.now() + 4000);
        await sleep(260);
        continue;
      }

      const unavailable = text.match(/职位已关闭|职位已下线|该职位已下线|职位不存在|已停止招聘|暂停招聘|暂不招聘|对方已关闭职位|已关闭该职位|无法继续沟通/);
      if (unavailable) {
        return { status: 'unavailable', message: `职位不可投：${unavailable[0]}` };
      }

      const unknown = findUnknownBlockingDialog(overlay);
      if (unknown) {
        return {
          status: 'stop',
          code: 'unknown_modal',
          message: `检测到未知弹窗，已安全停止：${unknown.text.slice(0, 100)}`,
        };
      }

      const current = getDetailInfo();
      if (matchesDetail(job, current) && current.action.kind === 'already') {
        return {
          status: 'applied',
          message: sawRemind ? '已确认开聊提醒并建立沟通' : '按钮已变为“继续沟通”，沟通已建立',
        };
      }
      await sleep(200);
    }

    // 首次反馈超时后只观察同一岗位，绝不再次点击沟通或确认提交。
    const extraUntil = Math.min(hardDeadline, Date.now()+4500);
    await patchRun(run=>{run.current='等待沟通回执，未重复点击：'+job.title;});
    do {
      if (await shouldStop()) return {status:'stop',code:'stopped',message:'已停止，原岗位保留待核实标记。'};
      const overlay=getOverlayState();
      const block=findBlockInText(overlay.text)||detectGlobalBlock();
      if(block) return {status:'stop',...block};
      const current=getDetailInfo();
      if(!matchesDetail(job,current) || current.contact!==job.contact) break;
      if(findSuccessFeedback(overlay)){
        const stay=findClickableInOverlays(overlay,{exact:['留在此页','留在此页面']},false);
        if(stay) {safeClick(stay);await sleep(350);}
        return {status:'applied',stopAfter:!stay||isVisible(stay),message:'已核实延迟到达的沟通回执'};
      }
      if(findUnknownBlockingDialog(overlay)) break;
      if(current.action.kind==='already')return {status:'applied',message:'按钮已变为“继续沟通”，沟通已建立'};
      await sleep(300);
    } while(Date.now()<extraUntil);
    if (sawRemind) {
      return { status: 'failed', message: '已确认开聊提醒，但未观察到沟通建立，请检查 BOSS 消息列表。' };
    }
    return {
      status: 'failed',
      message: '点击“立即沟通”后未收到 BOSS 的成功反馈，可能页面较慢或按钮未生效',
    };
  }
})();

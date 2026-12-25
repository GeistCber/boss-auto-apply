// 仅接管仍然存活、同日、身份匹配但执行文档已经丢失的后台任务。
(() => {
  const S = globalThis.BossShared;
  const K = S.STORAGE_KEYS;
  const read = async () => (await chrome.storage.local.get(K.runState))[K.runState];
  function canRecoverChat(run) {
    return run?.source === 'until_limit' && !run.stopRequested && !run.dryRun &&
      (run.active || (run.autoFollow && ['daily_limit_local','platform_limit','search_exhausted'].includes(run.reason))) &&
      S.todayKey(new Date(run.startedAt)) === S.todayKey(new Date());
  }
  // 只替换扩展自己创建的冻结会话页。任何发送任务处在提交阶段时都不动。
  async function recoverChat(run) {
    if (!canRecoverChat(run)) return;
    const { followTabId: id } = await chrome.storage.session.get('followTabId');
    if (!Number.isInteger(id)) return;
    const old = await chrome.tabs.get(id).catch(() => null);
    if (!suspended(old) || old.active || old.pendingUrl || old.url !== 'https://www.zhipin.com/web/geek/chat') return;
    // 有任务窗口编号时只核对专用标签是否在后台，用户可正常使用窗口里的其他标签。
    if (Number.isInteger(run.windowId)) {
      if (old.windowId !== run.windowId) return;
    } else {
      const win = await chrome.windows.get(old.windowId);
      if (win.state !== 'minimized' || win.focused) return;
    }
    const { history } = await chrome.storage.local.get('history');
    const available = h => h?.records?.some(r => r.batchId === run.batchId && S.followActive(r)) && !h.records.some(r =>
      r.follow?.state === 'checking' && Date.now() - r.follow.checkedAt < 30000);
    if (!available(history)) return;
    const next = await chrome.tabs.create({ windowId: old.windowId, url:'about:blank', active:false });
    const prev = await chrome.tabs.get(id).catch(() => null);
    const latest = await read();
    if (!canRecoverChat(latest) || latest.runId !== run.runId || latest.windowId !== run.windowId ||
        !available((await chrome.storage.local.get('history')).history) ||
        !suspended(prev) || prev.active || prev.windowId !== old.windowId || prev.pendingUrl || prev.url !== old.url ||
        (await chrome.storage.session.get('followTabId')).followTabId !== id) {
      const empty = await chrome.tabs.get(next.id).catch(()=>null);
      if (empty && !empty.active && empty.url === 'about:blank') await chrome.tabs.remove(next.id);
      return;
    }
    const empty = await chrome.tabs.get(next.id).catch(()=>null);
    if (!empty || empty.active || empty.windowId !== old.windowId || empty.url !== 'about:blank' ||
        (empty.pendingUrl && empty.pendingUrl !== 'about:blank')) return;
    await chrome.tabs.update(next.id,{url:old.url,active:false,autoDiscardable:false});
    await chrome.storage.session.set({ followTabId: next.id });
    const unused = await chrome.tabs.get(id).catch(()=>null);
    if (suspended(unused) && !unused.active && !unused.pendingUrl && unused.url === old.url &&
        unused.windowId === old.windowId) await chrome.tabs.remove(id);
  }
  const eligible = r => r?.active && !r.stopRequested && !r.dryRun && r.source === 'until_limit' &&
    S.todayKey(new Date(r.startedAt)) === S.todayKey(new Date()) && Date.now() - r.heartbeatAt > 15000;
  const suspended = tab => tab?.discarded || tab?.frozen || tab?.status === 'unloaded';
  const target = (r, tab) => tab && !tab.active && (tab.status === 'complete' || suspended(tab)) && !tab.pendingUrl &&
    S.urlMatchesJobQuery(tab.url, r.queue[r.queueIndex]?.url) && !S.requiresVerification(tab.url) &&
    new URL(tab.url).searchParams.get('bossRun') === r.runId && !/登录|验证|异常|限制/.test(tab.title || '');

  const idleStage = run => (run.navigating && run.queryOwner?.index !== run.queueIndex) ||
    /^(已扫描 |跳过：|正在处理：|等待职位列表：|准备打开搜索：|已建立沟通：|查看：)/.test(run.current || '');

  // Edge 回收页面可能同时更换标签页编号。仅凭同一轮唯一标识、搜索词及城市重新定位。
  async function locate(run) {
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    if (tab || !idleStage(run)) return tab;
    const matches = (await chrome.tabs.query({url:'https://www.zhipin.com/web/geek/job*'}))
      .filter(t => target(run,t) && suspended(t));
    return matches.length === 1 ? matches[0] : null;
  }

  async function transfer(run, tab, reason, detailFailure) {
    const safeStage = r => detailFailure
      ? r.current?.startsWith('失败：') && r.logs.at(-1)?.text?.endsWith('｜未加载详情面板') && r.detailRecovery !== r.queueIndex
      : idleStage(r);
    if (!target(run,tab) || !safeStage(run) || run.stopRequested || !run.active ||
        run.dryRun || run.source !== 'until_limit' || S.todayKey(new Date(run.startedAt)) !== S.todayKey(new Date())) return false;
    const next = await chrome.tabs.create({ windowId:tab.windowId, active:false, url:'about:blank' });
    const current = await read();
    const old = await chrome.tabs.get(tab.id).catch(()=>null);
    if (!current?.active || current.stopRequested || current.tabId !== run.tabId || !target(current,old) ||
        (!detailFailure && (!eligible(current) || !suspended(old))) ||
        current.runId !== run.runId || !safeStage(current) || current.queryOwner?.documentId !== run.queryOwner?.documentId ||
        current.queueIndex !== run.queueIndex || current.heartbeatAt !== run.heartbeatAt) {
      const empty = await chrome.tabs.get(next.id).catch(()=>null);
      if (empty && !empty.active && empty.url === 'about:blank') await chrome.tabs.remove(next.id);
      return false;
    }
    current.replacedQuery = current.queueIndex;
    if (detailFailure) current.detailRecovery = current.queueIndex;
    current.lastReplacementAt = Date.now();
    current.tabId = next.id;
    current.queryOwner = null;
    current.navigating = true;
    current.heartbeatAt = Date.now();
    current.current = reason;
    current.logs.push(S.makeLog('info',reason));
    const meta = (await chrome.storage.local.get(K.meta))[K.meta] || {};
    await chrome.storage.local.set({[K.runState]:current,[K.meta]:{...meta,workerTabId:next.id}});
    await chrome.tabs.update(next.id,{url:old.url,active:false,autoDiscardable:false});
    const unused = await chrome.tabs.get(old.id).catch(()=>null);
    if (unused && !unused.active && !unused.pendingUrl && unused.url===old.url) await chrome.tabs.remove(old.id);
    return true;
  }
  globalThis.recoverDetailPage = (sender, id) => navigator.locks.request('boss-check-worker',async () => {
    const run = await read();
    if (!sender.documentId || run?.runId !== id || run.tabId !== sender.tab?.id ||
        run.queryOwner?.documentId !== sender.documentId || !run.current?.startsWith('失败：')) return false;
    const tab = await chrome.tabs.get(run.tabId);
    return transfer(run,tab,'详情多次未加载，换用新的后台页复查本组一次',true);
  });
  globalThis.checkJobWorker = async () => navigator.locks.request('boss-check-worker', {ifAvailable:true}, async lock => {
    if (!lock) return;
    const run = await read();
    await recoverChat(run);
    if (!eligible(run)) return;
    const tab = await locate(run);
    if (!target(run, tab)) return;
    if (suspended(tab) && idleStage(run) &&
        (run.replacedQuery !== run.queueIndex || Date.now() - run.lastReplacementAt > 180000)) {
      await transfer(run,tab,'原搜索页已休眠，已切换至后台工作页',false);
      return;
    }
    if (suspended(tab) || run.recoveredQuery === run.queueIndex || !idleStage(run)) return;
    const owner = run.queryOwner;
    if (owner?.index === run.queueIndex) {
      if (!owner.documentId) return;
      try {
        await Promise.race([chrome.tabs.sendMessage(tab.id, {type:'PING'}, {documentId:owner.documentId}),
          new Promise(resolve => setTimeout(resolve, 3000))]);
        return;
      } catch (error) {
        if (!/Receiving end does not exist/.test(error.message)) return;
      }
    }
    const current = await read();
    if (!eligible(current) || current.runId !== run.runId || current.heartbeatAt !== run.heartbeatAt ||
        current.queueIndex !== run.queueIndex || current.queryOwner?.documentId !== owner?.documentId ||
        !target(current, await chrome.tabs.get(tab.id))) return;
    current.recoveredQuery = current.queueIndex;
    current.navigating = true;
    current.heartbeatAt = Date.now();
    current.queryOwner = null;
    current.current = '正在恢复搜索页，已处理和待核实的岗位不会重投';
    current.logs.push(S.makeLog('warn', current.current));
    await chrome.storage.local.set({[K.runState]:current});
    await chrome.tabs.reload(tab.id);
  });

  // 冻结事件只触发检查，实际恢复还需核对页面归属、活动状态与阶段。
  chrome.tabs.onUpdated.addListener((_id, change) => {
    if (change.frozen || change.discarded) {
      globalThis.checkJobWorker().catch(() => {});
      setTimeout(() => globalThis.checkJobWorker().catch(() => {}), 16000);
    }
  });
})();

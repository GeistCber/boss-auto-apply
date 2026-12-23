/* 全部自动跟进在 Service Worker 的写入队列中串行执行。
 * 只管理扩展自己创建的消息页，记录的状态与去重标记跨重启保留。
 */
const BossFollow = (() => {
  const chatUrl = 'https://www.zhipin.com/web/geek/chat';
  const sessionKey = 'followTabId';
  const cancelled = new Set();
  let scheduled = false;
  let lastRefresh = 0;

  async function tabId() {
    return (await chrome.storage.session.get(sessionKey))[sessionKey];
  }

  async function workTab(windowId) {
    const id = await tabId();
    const tab = Number.isInteger(id) ? await chrome.tabs.get(id).catch(() => null) : null;
    if (tab) {
      const url = new URL(tab.url || 'about:blank');
      if (tab.status === 'loading') return null;
      if (url.origin + url.pathname !== chatUrl) {
        throw new Error('消息页已跳转，检查登录或验证后再继续');
      }
      return tab;
    }
    const created = await chrome.tabs.create({ url: 'about:blank', active: false, ...(Number.isInteger(windowId) ? {windowId} : {}) });
    await chrome.storage.session.set({ [sessionKey]: created.id });
    await chrome.tabs.update(created.id, { url: chatUrl, active:false, autoDiscardable:false });
    return null;
  }

  async function send(tab, request) {
    // 冻结或卸载的消息页可能永远不响应，不能阻塞搜索队列。
    let timer;
    try {
      const timeout = request.type === 'FOLLOW_SEND' || request.audit ? 18000 : 9000;
      return await Promise.race([
        chrome.tabs.sendMessage(tab.id, request).catch(() => null),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function update(record, state, note) {
    record.follow.state = state;
    record.follow.note = note;
    record.follow.checkedAt = Date.now();
  }

  function syncReceipt(record, view) {
    if (view.match && (view.receipt || !record.verifiedAt)) {
      record.follow.greetingClaimed = true;
      record.greetingStatus = view.receipt ? '会话核验：' + view.receipt : '会话已有相同文字，送达未核实';
      if (view.receipt) record.verifiedAt = Date.now();
    }
    if (view.hasResume) {
      record.follow.resumeClaimed = true;
      record.resumeStatus = '会话中已看到本人发送的简历';
    } else if (!record.follow.resumeClaimed) {
      record.resumeStatus = view.blocked ? '发简历暂不可用' : '等待对方回复和附件入口开放';
    }
  }

  async function advance(tab, history, record) {
    const { at, key, company, title, greetingText, configuredResume, follow: f } = record;
    const args = { at, key, company, title, greetingText, configuredResume, contact: f.contact, newest: f.newest };
    const result = await send(tab, { type: 'FOLLOW_FIND', ...args });
    if (cancelled.has(at)) return;
    if (!result?.view) {
      if (result?.draftElsewhere) {
        update(record, 'queued', result.note);
        return 'draft';
      }
      if (result?.stale && !f.greetingClaimed && !tab.active && Date.now() - lastRefresh > 30000 &&
          Date.now() - record.at > 5000 && f.misses >= 1 && f.misses < 4) {
        const current = await chrome.tabs.get(tab.id).catch(() => null);
        if (current && !current.active && current.url === chatUrl && current.status === 'complete') {
          lastRefresh = Date.now();
          f.misses++;
          update(record, 'queued', '正在刷新扩展的消息列表');
          await chrome.tabs.reload(tab.id);
          return 'refresh';
        }
      }
      const state = result?.stop ? 'review' : 'queued';
      const note = result?.note || '等待消息页加载，请保持 Edge 登录';
      if (!result?.stop && record.verifiedAt && !f.resumeClaimed) {
        // 老会话可能被挤出最近列表。保留既有回执，后续仅在回复重新出现时匹配。
        update(record, 'waiting', '话术已送达，等待会话重新出现在消息列表');
      } else if (f.misses >= 4) update(record, 'review', note + '，请核对后再继续');
      else update(record, state, note);
      f.misses = (f.misses || 0) + 1;
      return;
    }
    f.misses = 0;
    let view = result.view;
    // 一次最多执行补发、简历各一步。下一步必须重新读取真实界面状态。
    for (let step = 0; step < 3; step++) {
      syncReceipt(record, view);
      if (f.greetingClaimed && !view.receipt && !view.refused && f.receiptChecks > 0) {
        f.receiptChecks--;
        update(record, 'checking', '等待迟到的回执，仅核验，不重新发送');
        return;
      }
      const decision = S.followDecision(record, view);
      update(record, decision.state, decision.note);
      if (!decision.action || cancelled.has(at)) return;
      const greeting = decision.action === 'greeting';
      const claim = greeting ? 'greetingClaimed' : 'resumeClaimed';
      if (f[claim]) return;
      f[claim] = true;
      if (greeting) record.greetingStatus = '补发已锁定，等待回执';
      else record.resumeStatus = '附件操作已锁定，等待回执';
      await storageSet({ [K.history]: history });
      if (cancelled.has(at)) return;
      const outcome = await send(tab, { type: 'FOLLOW_SEND', ...args, client: result.client, action: decision.action });
      if (outcome?.resumeName) record.resumeName = outcome.resumeName;
      if (outcome?.view) syncReceipt(record, outcome.view);
      if (!outcome?.view || outcome.error) {
        if (greeting && outcome?.delayed) {
          f.receiptChecks = 4;
          record.greetingStatus = '等待送达回执';
          update(record, 'checking', '回执延迟，仅核验，不重新发送');
          return;
        }
        const note = outcome?.error || '页面连接中断，提交结果不明，不自动重发';
        if (greeting && !outcome?.view?.match) record.greetingStatus = '补发待核实';
        if (!greeting && !outcome?.view?.hasResume) record.resumeStatus = '附件待核实';
        update(record, 'review', note);
        return;
      }
      view = outcome.view;
    }
  }

  async function cycle(slotOwner) {
    const data = await storageGet([K.runState, K.history]);
    // 列表让出写入权，在投递间隔内处理跟进，避免两边同时覆盖历史。
    const run = data[K.runState];
    if (slotOwner) {
      if (!run?.active || run.stopRequested || run.dryRun || !run.autoFollow ||
          run.tabId !== slotOwner.tabId || run.runId !== slotOwner.runId ||
          run.queryOwner?.documentId !== slotOwner.documentId) return;
    } else if (run?.active) return;
    const history = S.normalizeHistory(data[K.history]);
    for (const record of history.records) {
      const f = record.follow;
      if (f?.state === 'review' && f.note === '当前消息页有草稿，未切换会话') {
        update(record, 'queued', '等待核对会话');
      }
      if (f?.state === 'review' && f.greetingClaimed && !f.resumeClaimed && f.receiptChecks === undefined &&
          ['未确认送达，保留操作记录，不自动重发', '输入框回读或发送按钮核对未通过，请检查草稿'].includes(f.note) &&
          record.greetingStatus === '补发待核实' &&
          record.batchId === run?.batchId) {
        f.receiptChecks = 4;
        update(record, 'checking', '等待迟到的回执，仅核验，不重新发送');
      }
    }
    const pending = history.records.filter(S.followActive)
      .filter(row => !slotOwner || row.follow.state !== 'waiting' || Date.now() - row.follow.checkedAt >= 30000)
      .sort((a, b) => S.followPriority(a) - S.followPriority(b) ||
        (a.follow.checkedAt || 0) - (b.follow.checkedAt || 0));
    if (!pending.length) return;
    let tab;
    try {
      tab = await workTab(run?.windowId);
    } catch {
      for (const r of pending) update(r, 'review', '消息页已离开或无法打开，请检查登录或安全验证');
      await storageSet({ [K.history]: history });
      return;
    }
    if (!tab) return;
    if (tab.active || tab.frozen || tab.discarded) return;
    const start = Date.now();
    for (const record of pending.slice(0, slotOwner ? 3 : 10)) {
      if (Date.now() - start > (slotOwner ? 1500 : 18000)) break;
      if (cancelled.has(record.at)) continue;
      const alreadyClaimed = record.follow.greetingClaimed;
      const outcome = await advance(tab, history, record);
      await storageSet({ [K.history]: history });
      if (outcome === 'draft' || outcome === 'refresh' ||
          (slotOwner && (!alreadyClaimed && record.follow.greetingClaimed || record.follow.resumeClaimed))) break;
    }
  }

  function wake() {
    if (scheduled) return;
    scheduled = true;
    ready.then(() => enqueue(() => cycle()))
      .catch(() => console.warn('自动跟进暂时不可用，下次仅检查未完成记录'))
      .finally(() => { scheduled = false; });
  }

  async function wakeFromChat(id) {
    if (!Number.isInteger(id) || id !== await tabId()) return { ok: false };
    wake();
    return { ok: true };
  }

  async function control({ key, at, action }) {
    if (action === 'stop') {
      cancelled.add(at);
      const id = await tabId();
      if (Number.isInteger(id)) await send({ id }, { type: 'FOLLOW_STOP', at });
    }
    return enqueue(async () => {
      try {
        const stored = await storageGet([K.runState, K.history]);
        if (stored[K.runState]?.active) return { ok: false, message: '请先停止列表任务' };
        const history = S.normalizeHistory(stored[K.history]);
        const record = history.records.find(item => item.key === key && item.at === at);
        if (!record?.follow) return { ok: false };
        if (action === 'stop') {
          update(record, 'stopped', '已停止自动跟进');
        } else if (action === 'check' && (S.followActive(record) || record.follow.state === 'review')) {
          record.follow.misses = 0;
          update(record, 'queued', '已安排重新核对');
        } else return { ok: false };
        await storageSet({ [K.history]: history });
        if (action === 'check') wake();
        return { ok: true };
      } finally {
        cancelled.delete(at);
      }
    });
  }

  async function slot(sender, runId) {
    await cycle({ runId, tabId: sender.tab?.id, documentId: sender.documentId });
    return { ok: true };
  }
  // 核对范围来自已结束的批次。没有新沟通入口，且永不执行附件操作。
  async function review(message, windowId) {
    const data = await storageGet([K.runState, K.history]);
    const run = data[K.runState];
    if (run?.active || run?.runId !== message.runId || !Array.isArray(message.keys)) {
      return {ok:false, message:'任务状态已改变，请重新打开列表。'};
    }
    const history = S.normalizeHistory(data[K.history]);
    const rows = S.unverifiedRows(history, run).filter(r => message.keys.some(([at,key])=>r.at===at && r.key===key));
    if (!rows.length) return {ok:true,verified:0,attempted:0,message:'无需补发。'};
    let tab = await workTab(windowId);
    for (let i=0; !tab && i<15; i++) {
      await new Promise(resolve=>setTimeout(resolve,600));
      tab = await workTab(windowId);
    }
    if (!tab || tab.active || tab.discarded || tab.frozen) return {ok:false,message:'后台消息页尚未就绪，未发送。'};
    let verified=0, attempted=0;
    for (const r of rows) {
      const current = await chrome.tabs.get(tab.id);
      if (current.active || current.frozen || current.discarded || current.pendingUrl || current.url !== chatUrl) break;
      const args = {key:r.key,at:r.at,title:r.title,company:r.company,contact:r.follow.contact,greetingText:r.greetingText,audit:true};
      const result = await send(tab,{...args,type:'FOLLOW_FIND'});
      delete r.auditStatus;
      if (result && !result.view) {
        const flags = await send(tab,{...args,type:'AUDIT_STATUS'});
        if (flags) r.auditStatus = flags;
      }
      let view = result?.view;
      r.auditNote = result?.note || (view?.firstContact ? '仅见首次招呼，未发现匹配交流词' : '未取得完整回执，未重发');
      if (!view && !result?.stop && !result?.draftElsewhere && result && r.auditStatus?.matched === 1) {
        const checks = r.auditStatus.checks;
        if (checks?.title === false) r.auditNote = '会话职位名未完全匹配，未执行发送';
        else if (checks?.company === false) r.auditNote = '会话公司名称未完全匹配，未执行发送';
        else if (checks?.contact === false) r.auditNote = '会话招聘方称呼未完全匹配，未执行发送';
      }
      if (view) syncReceipt(r,view);
      if (message.supplement === true && S.onlyDefaultGreeting(view) && !cancelled.has(r.at)) {
        let confirm, previous;
        if (r.follow.greetingClaimed) {
          // 旧的点击曾超时。只在显式复核、跨文档均仅见同一首条招呼时允许一次补发。
          const idle = await send(tab,{type:'AUDIT_IDLE',client:result.client});
          const checked = await chrome.tabs.get(tab.id);
          if (idle && !checked.active && !checked.pendingUrl && checked.url===chatUrl &&
              r.greetingStatus==='等待送达回执' && r.follow.state==='review' && !r.supplementedAt &&
              Date.now()-r.at>=10*60000) {
            await chrome.tabs.reload(tab.id);
            for (let n=0;n<12;n++) {
              await new Promise(resolve=>setTimeout(resolve,850));
              const loaded=await chrome.tabs.get(tab.id);
              if (loaded.active || loaded.url!==chatUrl || cancelled.has(r.at)) break;
              if (loaded.status!=='complete') continue;
              confirm=await send(loaded,{...args,type:'FOLLOW_FIND'});
              if (confirm?.stop || confirm?.view || confirm?.draftElsewhere) break;
              if (confirm?.note) break;
            }
            previous = {differentDocument:!!confirm?.client && confirm.client!==result.client, view};
          }
        } else {
          confirm = await send(tab,{...args,type:'FOLLOW_FIND'});
        }
        const fresh = await chrome.tabs.get(tab.id);
        if ((previous?.differentDocument || confirm?.client === result.client) && confirm?.view?.initialKey === view.initialKey &&
            S.maySupplement(r,confirm?.view, previous) && !fresh.active &&
            !fresh.frozen && !fresh.pendingUrl && fresh.url === chatUrl && !cancelled.has(r.at)) {
          r.follow.greetingClaimed = true;
          r.supplementedAt = Date.now();
          r.greetingStatus = '补发待核实';
          r.auditNote = '本次补发已锁定，不自动重试';
          await storageSet({[K.history]:history});
          attempted++;
          const response = await send(tab,{...args,client:confirm.client,type:'FOLLOW_SEND',action:'greeting'});
          view = response?.view;
          if (view) syncReceipt(r,view);
          if (response?.error) r.auditNote = response.error;
        } else if (confirm?.view) {
          view = confirm.view;
          syncReceipt(r,confirm.view);
        } else if (confirm?.note) r.auditNote = confirm.note;
      }
      if (r.verifiedAt) {
        verified++;
        r.auditNote = '已核实，不再补发';
        if (!r.follow.resumeClaimed && !view?.refused) update(r,'waiting','话术已送达，等待招聘方文字回复');
      } else if (view?.refused) {
        update(r,'stopped','对方已拒收，不补发');
      } else if (view?.match) r.auditNote = '已有相同文案，未重复发送';
      r.auditAt = Date.now();
      await storageSet({[K.history]:history});
      if (result?.stop || result?.draftElsewhere) break;
    }
    return {ok:true,verified,attempted,message:'已核实 ' + verified + ' / ' + rows.length + ' 条，发起补发 ' + attempted + ' 次。'};
  }

  return { wake, wakeFromChat, control, slot, review };
})();

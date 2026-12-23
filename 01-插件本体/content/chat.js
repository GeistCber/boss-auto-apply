// 仅在扩展指定的消息页执行跟进。聊天文字在当前文档内比较，不写入记录。
(() => {
  'use strict';
  const S = globalThis.BossShared;
  const client = crypto.randomUUID();
  const compact = text => String(text || '').replace(/\s+/g, '');
  const visible = node => Boolean(node?.isConnected && node.getClientRects().length &&
    getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).display !== 'none');
  const disabled = el => el.matches('.unable, .disabled, :disabled, [aria-disabled="true"]');
  const exact = (node, value) => compact(node.innerText) === compact(value);
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const sleep = ms => document.hidden
    ? chrome.runtime.sendMessage({ type: 'WAIT_FOR_UI', ms })
    : new Promise(resolve => setTimeout(resolve, ms));
  const stopped = new Set();
  const attempts = new Set();
  const dialogSelector = '[role="dialog"], .dialog-wrap, .dialog-container, .boss-dialog, .modal-dialog';
  const halt = text => ({ stop: true, note: text });
  const unsafe = () => S.requiresVerification(location.href) || all(document, '.security-check, .verify-wrap, .boss-login-dialog, .captcha').length ||
    all(document, '.toast, .ui-toast, .el-message, .dialog-wrap, [role="dialog"]').some(el =>
      /安全验证|请先登录|登录失效|操作频繁|操作过于频繁|账号异常|已达上限|风险提示/.test(el.innerText));

  function matchingRows(task) {
    return all(document, '.friend-content').filter(row => isTarget(row,task));
  }

  // 复核只记匹配与否，不保存聊天内容、联系人姓名、页面链接或平台标识。
  function identityEvidence(task, boxes) {
    const id = /^id:([a-z0-9_~-]{4,100})$/i.exec(task.key || '')?.[1];
    const sameJob = n => !!id && (n.dataset?.jobId === id || (n.tagName === 'A' &&
      n.origin === location.origin && n.pathname === '/job_detail/' + id + '.html'));
    const sameName = n => n.innerText?.length <= 16 && S.sameContact(n.innerText, task.contact);
    const contacts = boxes.filter(b => all(b, 'span,div,b,strong,a').some(sameName));
    const linked = contacts.filter(b => [b,...all(b,'a,[data-job-id]')].some(sameJob));
    const evidence = { contactHits:contacts.length, linkedHits:linked.length };
    const list = all(document,'.im-list');
    if (list.length !== 1 || matchingRows(task).length !== 1) return evidence;
    const bounds=list[0].getBoundingClientRect();
    const top = all(document,'span,a,div,b,em,strong,h3').filter(n=>{
      const r=n.getBoundingClientRect();
      return !n.closest('.im-list,.friend-content,#chat-input,.toolbar-btn') && r.left>=bounds.left-2 &&
        r.top>=0 && r.top<300 && r.width>0 && r.height<100;
    });
    const has = value => top.some(n=>exact(n,value) || compact(n.title)===compact(value));
    return {...evidence,headerJob:top.some(sameJob),headerCompany:has(task.company),headerRole:has(task.title),headerContact:top.some(sameName)};
  }

  function isTarget(row, task) {
      const parts = [row, ...row.querySelectorAll('span,div,b,strong,a')].filter(visible);
      return parts.some(n => exact(n, task.company)) &&
        parts.some(n => n.innerText.length <= 16 && S.sameContact(n.innerText, task.contact));
  }

  const backgroundOnly = () => chrome.runtime.sendMessage({type:'AUDIT_INACTIVE'});
  const searchBox = () => all(document,'input.boss-search-input, .boss-search-input input, input[placeholder*="搜索联系人"], input[placeholder*="搜索公司"]')[0];
  let selectedSearch = null;
  let previousTerm = '';
  function setTerm(box, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,value);
    box.dispatchEvent(new Event('input',{bubbles:true}));
    box.dispatchEvent(new Event('change',{bubbles:true}));
    previousTerm = value;
  }
  function searchHits(task) {
    const nodes = all(document, '.friend-content, li, [role="option"], [class*="search-item"], [class*="result-item"], [class*="user-item"]')
      .filter(el => !el.closest('.im-list, .message-item, .toolbar-btn') && el.innerText.length<1200 && isTarget(el,task));
    return nodes.filter(n=>!nodes.some(other=>other!==n && n.contains(other)));
  }
  async function searchContact(task) {
    const box = searchBox();
    if (!box || box.disabled || box.readOnly || !await backgroundOnly()) return [];
    if (box.value && box.value !== previousTerm && box.value !== task.company) return [];
    setTerm(box, task.company);
    await sleep(1100);
    let hits = searchHits(task);
    if (!hits.length) {
      await sleep(1100);
      hits = searchHits(task);
    }
    if (unsafe() || !await backgroundOnly()) return [];
    return hits;
  }

  function inspect({ company, title, greetingText, contact, at }, checks) {
    if (!company || !title || !greetingText || location.pathname !== '/web/geek/chat') return null;
    const lists = all(document, '.im-list');
    if (lists.length !== 1) return null;
    const list = lists[0];
    const bounds = list.getBoundingClientRect();
    function inHeader(node) {
      const r = node.getBoundingClientRect();
      // 消息列表内容会随长文案上移，不能用第一条消息的纵坐标推断会话头部。
      return visible(node) && r.left >= bounds.left && r.right <= bounds.right + 2 &&
        r.top >= 0 && !node.closest('.im-list, .friend-content, .toolbar-btn, #chat-input');
    }
    const titles = [...document.querySelectorAll('.left-content, .left-content *')].filter(inHeader);
    const titleNode = titles.find(node => exact(node, title));
    if (checks) {
      checks.title = Boolean(titleNode);
      checks.widthVariant = !titleNode && titles.some(n =>
        compact(n.innerText).normalize('NFKC') === compact(title).normalize('NFKC'));
    }
    if (!titleNode) return null;
    const titleTop = titleNode.getBoundingClientRect().top;
    const header = [...document.querySelectorAll('span,a,div,strong,h3,b,em')].filter(node => {
      const r = node.getBoundingClientRect();
      return r.bottom <= titleTop + 2 && r.top >= titleTop - 100 && inHeader(node);
    });
    const companyOK = header.some(n => exact(n, company));
    const contactOK = !contact || header.some(n => n.innerText.length <= 16 && S.sameContact(n.innerText, contact));
    if (checks) Object.assign(checks, {company:companyOK, contact:contactOK});
    if (!companyOK || !contactOK) return null;

    const rows = all(list, '.message-item');
    const own = rows.filter(row => row.matches('.item-myself'));
    const matches = own.filter(row => all(row, '.text-content').some(el => exact(el, greetingText)));
    const match = matches.length > 0;
    const feedback = matches.map(row => compact(row.querySelector('.message-status')?.innerText))
      .find(value => ['送达', '已送达', '已读'].includes(value));
    const receipt = ['送达', '已送达', '已读'].includes(feedback) ? feedback : '';
    const resume = all(document, '.toolbar-btn').find(node => {
      const r = node.getBoundingClientRect();
      return r.left >= bounds.left && r.right <= bounds.right && r.top >= bounds.bottom - 5 && exact(node, '发简历');
    });
    const blocked = Boolean(resume && disabled(resume));
    const hasResume = own.some(row => row.querySelector('.resume-card, .resume-wrap, [class*="resume-file"], [class*="resume-card"]') ||
      (!row.querySelector('.text-content') && /已发送附件简历|已发送简历|附件简历|简历.{0,50}\.(?:pdf|docx?)/i.test(row.innerText)));
    const first = own[0];
    const afterStart = first ? rows.slice(rows.indexOf(first) + 1) : [];
    // 只接收对方实际发出的文本。过滤自动通知、打招呼卡片、状态和明确拒绝。
    const replies = afterStart.filter(row => row.matches('.item-friend') &&
      !row.matches('.system, .message-system, .auto-reply') && !row.querySelector('[class*="message-card"], .auto-reply') &&
      !/自动回复|系统消息|智能助手代发/.test(row.innerText))
      .flatMap(row => all(row, '.text-content').map(el => compact(el.innerText))).filter(Boolean);
    const refused = replies.some(text => /不合适|不匹配|暂不考虑|不太符合|不符合|已招满|停止招聘|暂停招聘|不再招聘|不需要|不必|不用发|无需|不感兴趣|婉拒|不要再|请勿|不要发|别发|谢绝|不方便|不接受/.test(text));
    const editor = all(document, '#chat-input').find(n => n.getBoundingClientRect().left >= bounds.left);
    const draft = Boolean(editor && (compact(editor.value ?? editor.innerText) || editor.querySelector('img,video')));
    const firstText = first?.querySelector('.text-content')?.innerText;
    const stamp = first?.innerText.match(/^\s*(\d{1,2}):(\d{2})/);
    const applied = new Date(at);
    const diff = stamp ? Math.abs(Number(stamp[1]) * 60 + Number(stamp[2]) - applied.getHours() * 60 - applied.getMinutes()) : 0;
    const firstContact = own.length === 1 && Boolean(firstText) && Math.min(diff, 1440 - diff) <= 3 &&
      !compact(firstText).includes(compact(greetingText).slice(0, 30)) &&
      /送达|已读/.test(first.querySelector('.message-status')?.innerText || '');
    const view = { match: Boolean(match), receipt, blocked, available: Boolean(resume) && !blocked,
      initialKey: firstContact ? S.fnv1a(compact(firstText)) : '',
      reply: replies.length > 0, refused, hasResume, draft, firstContact,
      canWrite: Boolean(editor && (editor.isContentEditable || editor.tagName === 'TEXTAREA') && !disabled(editor)) };
    return { view, editor, resume, list };
  }

  let watching;
  let timer;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'FOLLOW_WAKE' }).catch(() => {});
    }, 1500);
  });

  function watch(list) {
    if (watching === list) return;
    observer.disconnect();
    watching = list;
    observer.observe(list, { childList: true, subtree: true, characterData: true });
  }

  async function find(task) {
    if (unsafe() || all(document, dialogSelector).length) return halt('消息页存在验证或未处理弹窗，已暂停');
    if (!task.contact) return halt('缺少招聘方标识');
    if (task.audit && !await backgroundOnly()) return halt('消息页不在后台');
    if (previousTerm) {
      const box=searchBox();
      if (box && box.value === previousTerm) { setTerm(box,''); await sleep(300); }
    }
    selectedSearch = null;
    let rows = matchingRows(task);
    let searched = false;
    if (task.audit && !rows.length) {
      const other = document.querySelector('#chat-input');
      if (other && (compact(other.value ?? other.innerText) || other.querySelector('img,video'))) return halt('已有草稿，未搜索');
      rows = await searchContact(task);
      searched = rows.length > 0;
    }
    if (task.audit && document.hidden && !rows.length) {
      const box = searchBox();
      if (box && previousTerm && box.value===previousTerm) { setTerm(box,''); await sleep(450); }
      // 旧批次的会话可能已移出最近列表。只在专用后台页滚动加载联系人。
      for (let n=0; n<7 && !rows.length; n++) {
        if (unsafe() || !document.hidden || stopped.has(task.at)) return halt('消息页状态发生变化，已停止核验');
        let scroller = document.querySelector('.friend-content')?.parentElement;
        while (scroller && scroller !== document.body && !(scroller.scrollHeight > scroller.clientHeight + 20 &&
          /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
        if (scroller && scroller !== document.body) scroller.scrollTop = n ? scroller.scrollHeight : 0;
        await sleep(750);
        rows = matchingRows(task);
      }
    }
    if (rows.length > 1) return halt('同公司存在多个同名称呼，无法唯一定位会话');
    if (!rows.length) {
      const input = document.querySelector('#chat-input');
      const idle = !input || (!compact(input.value ?? input.innerText) && !input.querySelector('img,video') &&
        (!document.hasFocus() || document.activeElement !== input));
      return { note: '消息列表暂未匹配到对应公司和招聘方', stale: idle && document.hidden };
    }
    const current = inspect(task);
    if (!current) {
      const other = document.querySelector('#chat-input');
      if (other && (compact(other.value ?? other.innerText) || other.querySelector('img,video'))) {
        return { draftElsewhere: true, note: '当前消息页有草稿，未切换会话' };
      }
      if (stopped.has(task.at)) return halt('已停止');
      if (task.audit && (!await backgroundOnly() || !visible(rows[0]) || !isTarget(rows[0],task))) return halt('目标状态变化，已停止');
      // 批量轮询切换会话产生的 DOM 变化不是新回复。
      observer.disconnect();
      watching = null;
      clearTimeout(timer);
      rows[0].click();
    }
    if (searched) selectedSearch = task.key + ':' + task.at;
    const end = Date.now() + 4200;
    do {
      const snapshot = inspect(task);
      if (snapshot?.list.querySelector('.item-myself')) {
        await sleep(250);
        const stable = inspect(task);
        if (!stable || stable.list !== snapshot.list) continue;
        watch(stable.list);
        return { client, view: stable.view };
      }
      await sleep(250);
    } while (Date.now() < end && !stopped.has(task.at));
    return { note: '会话头部或本人首条消息未匹配，未执行发送' };
  }

  function guard(task, allowModal = false) {
    if (stopped.has(task.at) || unsafe() || (!allowModal && all(document, dialogSelector).length)) {
      throw new Error('已停止或页面出现弹窗，未继续操作');
    }
    const current = inspect(task);
    const uniqueRows = matchingRows(task).length;
    const confirmedSearch = task.audit && selectedSearch === task.key + ':' + task.at && uniqueRows === 0;
    if (!current || current.view.refused || (!confirmedSearch && uniqueRows !== 1)) {
      throw new Error('会话或回复状态发生变化，请核对');
    }
    return current;
  }

  async function submitGreeting(task) {
    const checkTab = async () => {
      if (task.audit && !(await chrome.runtime.sendMessage({type:'AUDIT_INACTIVE'}))) {
        throw new Error('消息页已不在后台，已停止');
      }
    };
    await checkTab();
    const { editor, view } = guard(task);
    if (view.match || !view.canWrite || view.draft || !view.firstContact || (task.audit && (view.reply || view.hasResume))) throw new Error('已有消息或草稿，未补发');
    const value = task.greetingText.replace(/\r?\n/g, ' ');
    if (editor.maxLength >= 0 && editor.maxLength < value.length) throw new Error('消息长度超过限制');
    editor.focus();
    if (editor.isContentEditable) editor.textContent = value;
    else Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, value);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    // 部分页面在输入结束后异步启用按钮。等待时只核对，不再次写入。
    const deadline = Date.now() + 5000;
    do {
      await sleep(300);
      await checkTab();
      const next = guard(task);
      if (next.view.match) return;
      if (next.editor !== editor || !next.view.firstContact || (task.audit && (next.view.reply || next.view.hasResume)) ||
          (editor.value ?? editor.innerText) !== value) break;
      const buttons = all(document, 'button, [role="button"], .btn-send').filter(el =>
        exact(el, '发送') && !disabled(el) && el.getBoundingClientRect().left >= next.list.getBoundingClientRect().left &&
        el.getBoundingClientRect().top >= editor.getBoundingClientRect().top);
      if (buttons.length > 1) break;
      if (buttons.length === 1) {
        buttons[0].click();
        return;
      }
    } while (Date.now() < deadline);
    throw new Error('输入框回读或发送按钮核对未通过，请检查草稿');
  }

  function resumeGuard(task, allowModal) {
    const snapshot = guard(task, allowModal);
    const v = snapshot.view;
    if (!v.match || !v.receipt || !v.reply || v.hasResume || v.draft || (!allowModal && !v.available)) {
      throw new Error('未通过回复、附件或会话检查');
    }
    return snapshot;
  }

  async function submitResume(task) {
    const { resume } = resumeGuard(task, false);
    if (!task.configuredResume && !task.newest) throw new Error('未设置简历规则');
    resume.click();
    const end = Date.now() + 4000;
    let dialog;
    do {
      await sleep(250);
      if (inspect(task)?.view.hasResume) return '';
      const dialogs = all(document, dialogSelector);
      const roots = dialogs.filter(n => !dialogs.some(other => other !== n && n.contains(other)));
      if (roots.length === 1 && /发送简历|选择简历|发送附件简历|附件简历|选择要发送的简历/.test(roots[0].innerText)) {
        dialog = roots[0];
        break;
      }
      if (roots.length) throw new Error('未识别的弹窗，未继续确认');
    } while (Date.now() < end);
    if (!dialog) throw new Error('未识别到简历弹窗或附件回执，请检查会话');
    await sleep(200);
    const options = all(dialog, 'label, [role="radio"], .resume-item, .resume-card, .resume-list li, .resume-option')
      .filter(el => !disabled(el) && compact(el.innerText) && !el.querySelector('button'));
    const rows = options.filter(el => !options.some(other => other !== el && el.contains(other)));
    const name = S.norm(task.configuredResume);
    const candidates = name ? rows.filter(row => [row, ...all(row, 'span, strong, .name, .resume-name')]
      .some(el => S.norm(el.innerText) === name)) : rows.slice(0, 1);
    if (candidates.length !== 1) throw new Error('简历未找到或有同名选项，未确认发送');
    const option = candidates[0];
    const selected = () => option.matches('.active, .selected, .checked, [aria-checked="true"]') ||
      Boolean(option.querySelector('input:checked, [aria-checked="true"], .selected, .checked'));
    const chosen = S.cleanText(option.innerText).slice(0, 120);
    if (!selected()) {
      resumeGuard(task, true);
      option.click();
      await sleep(300);
      if (inspect(task)?.view.hasResume) return chosen;
    }
    resumeGuard(task, true);
    const confirm = all(dialog, 'button, [role="button"], .btn, .btn-primary').filter(node =>
      !disabled(node) && /^(发送|确定|确认|发送简历|确认发送|发送附件简历)$/.test(compact(node.innerText)));
    if (!visible(option) || S.cleanText(option.innerText).slice(0, 120) !== chosen ||
        !selected() || confirm.length !== 1) throw new Error('未能唯一核对选中的简历和确认按钮');
    confirm[0].click();
    return chosen;
  }

  async function submit(task) {
    const id = task.at + ':' + task.key + ':' + task.action;
    if (attempts.has(id)) return { error: '此动作已提交，不重复发送' };
    attempts.add(id);
    let resumeName = '';
    try {
      if (task.action === 'greeting') await submitGreeting(task);
      else if (task.action === 'resume') resumeName = await submitResume(task);
      else return { error: '不支持的操作' };
      const end = Date.now() + (task.action === 'greeting' ? 2800 : 6500);
      do {
        await sleep(300);
        const view = inspect(task)?.view;
        if (!view || stopped.has(task.at)) break;
        if (task.action === 'greeting' ? view.match && view.receipt : view.hasResume) return { view, resumeName };
      } while (Date.now() < end);
      return { view: inspect(task)?.view, resumeName, delayed: true, error: '未确认送达，保留操作记录，不自动重发' };
    } catch (error) {
      return { error: error.message, view: inspect(task)?.view };
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.id !== chrome.runtime.id || location.pathname !== '/web/geek/chat') return;
    if (request.type === 'CHECK_CHAT') {
      const snapshot = inspect(request);
      if (snapshot) respond(snapshot.view);
      return;
    }
    if (request.type === 'FOLLOW_STOP') {
      stopped.add(request.at);
      respond({ ok: true });
      return;
    }
    if (request.type === 'AUDIT_STATUS' && document.querySelector('.friend-content, .im-list, .boss-search-input')) {
      const boxes = all(document, '.friend-content');
      // 仅保留定位失败的环节，不读取或记录其他会话的消息正文。
      const checks = {};
      const selected = !!inspect(request,checks);
      if (request.audit) Object.assign(checks,identityEvidence(request,boxes));
      respond({loaded:boxes.length,matchingCompany:boxes.filter(x=>compact(x.innerText).includes(compact(request.company))).length,
        matched:matchingRows(request).length,search:!!searchBox(),visible:!document.hidden,
        searchHits:searchHits(request).length,selected,checks,blocked:Boolean(unsafe())});
      return;
    }
    if (request.type === 'AUDIT_IDLE' && request.client === client) {
      const editor = document.querySelector('#chat-input');
      respond(!unsafe() && !all(document,dialogSelector).length && editor &&
        !compact(editor.value ?? editor.innerText) && !editor.querySelector('img,video'));
      return;
    }
    if (request.type === 'FOLLOW_FIND' && document.querySelector('.friend-content, .im-list, .boss-search-input')) {
      find(request).then(respond, () => respond(halt('无法核对消息页面结构')));
      return true;
    }
    if (request.type === 'FOLLOW_SEND' && request.client === client) {
      submit(request).then(respond, () => respond({ error: '页面异常，请检查本次发送结果' }));
      return true;
    }
  });

  // 页面 load 可能早于内容脚本和异步加载的联系人，等联系人实际出现再唤醒。
  async function signalReady() {
    const until = Date.now() + 20000;
    while (Date.now() < until && chrome.runtime?.id) {
      await sleep(450);
      if (all(document, '.friend-content').length) {
        await chrome.runtime.sendMessage({ type: 'FOLLOW_WAKE' });
        return;
      }
    }
  }
  signalReady().catch(() => {});
})();

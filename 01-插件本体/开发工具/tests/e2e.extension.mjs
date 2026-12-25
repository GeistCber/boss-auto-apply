import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../../lib/shared.js');
const quick = process.argv.includes('--quick');
const goal = process.argv.includes('--goal');
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const EXTENSION_PATH = path.resolve(ROOT, '..');
const FIXTURE_HTML = fs.readFileSync(path.join(__dirname, 'fixtures', 'mock-boss.html'), 'utf8');
const ARTIFACTS = path.join(ROOT, 'tests', 'artifacts');
fs.mkdirSync(ARTIFACTS, { recursive: true });

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const EDGE = EDGE_CANDIDATES.find((candidate) => fs.existsSync(candidate));
if (!EDGE) throw new Error('未找到 Microsoft Edge，无法运行扩展端到端测试。');

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-ext-e2e-'));
const logs = [];
function log(...args) {
  const line = args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ');
  logs.push(line);
  console.log(line);
}

function assertIncludesLog(mockLog, type, jobId, extra) {
  const found = mockLog.some((entry) => entry.type === type && entry.jobId === jobId && (!extra || Object.entries(extra).every(([k, v]) => entry[k] === v)));
  assert.equal(found, true, `mock log 缺少 ${type} ${jobId} ${extra ? JSON.stringify(extra) : ''}；现有 ${JSON.stringify(mockLog.filter((x) => x.jobId === jobId))}`);
}

async function getStorage(page) {
  return page.evaluate(async () => chrome.storage.local.get(null));
}

async function waitForRunFinish(page, previousStartedAt, expectedDryRun, timeoutMs = 90000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const stored = await getStorage(page);
    const run = stored.runState;
    last = run;
    if (run && run.startedAt > previousStartedAt && !run.active && run.finishedAt && Boolean(run.dryRun) === Boolean(expectedDryRun)) {
      return run;
    }
    await page.waitForTimeout(300);
  }
  throw new Error(`等待任务结束超时，最后状态：${JSON.stringify(last)}`);
}

async function setHiddenDelays(page) {
  await page.evaluate(() => {
    const pageSeconds = document.getElementById('pageSeconds');
    const detailSeconds = document.getElementById('detailSeconds');
    pageSeconds.value = '1';
    detailSeconds.value = '4';
    pageSeconds.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(500);
}

// 独立离线夹具中的下一组测试：上限记录属于前一天，去重记录和累计数仍保留。
async function previousDayLimitFixture(panel) {
  await panel.evaluate(async () => {
    const {runState} = await chrome.storage.local.get('runState');
    const prior=new Date();
    prior.setDate(prior.getDate()-1);
    if (runState.reason==='platform_limit') runState.finishedAt=prior.getTime();
    await chrome.storage.local.set({runState, platformLimitDay:BossShared.todayKey(prior)});
  });
  await panel.waitForSelector('#startBtn:enabled');
}

async function main() {
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: EDGE,
    headless: process.env.E2E_HEADED === '1' ? false : true,
    channel: undefined,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--no-proxy-server',
      '--no-default-browser-check',
      '--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2',
      '--window-size=1280,900',
    ],
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });

  globalThis.__e2eContext = context;
  await context.setOffline(true);
  const pageErrors = [];
  context.on('page', (page) => {
    page.on('pageerror', (error) => pageErrors.push(`${page.url()} :: ${error.message}`));
  });

  await context.route('https://www.zhipin.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('query')==='OFFLIST') {
      await route.fulfill({status:302,headers:{location:'https://www.zhipin.com/'},body:''});
      return;
    }
    if (url.pathname === '/web/geek/jobs' || url.pathname === '/web/geek/job') {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE_HTML });
    } else if (url.pathname === '/web/geek/chat' && (quick || process.argv.includes('--follow') || process.argv.includes('--audit'))) {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8',
        body: fs.readFileSync(path.join(__dirname, 'fixtures', 'mock-chat.html'), 'utf8') });
    } else if (url.pathname === '/web/geek/chat') {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html>
        <section style="margin-left:260px;width:600px">
          <span id="company"></span><div class="left-content"><span id="title"></span></div>
          <ul class="im-list" style="height:280px">
            <li class="message-item item-myself"><span class="message-status">送达</span><p class="text-content"></p></li>
          </ul><span class="toolbar-btn unable">发简历</span>
        </section>` });
    } else if (url.pathname.startsWith('/job_detail/')) {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>mock detail</title>' });
    } else {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'mock only' });
    }
  });
  await context.route(/^https?:\/\/(?!www\.zhipin\.com\/)/, async (route) => {
    // 防止扩展或页面在测试中意外访问真实外网。
    await route.abort();
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
  const extensionId = new URL(sw.url()).host;
  log('extension id', extensionId);

  // 先重置夹具日志。
  const resetPage = await context.newPage();
  await resetPage.goto('https://www.zhipin.com/web/geek/jobs?query=__reset__', { waitUntil: 'domcontentloaded' });
  await resetPage.evaluate(() => { localStorage.clear(); localStorage.setItem('mockBossLog', '[]'); });
  await resetPage.close();

  const panel = await context.newPage();
  panel.on('pageerror', (error) => pageErrors.push(`panel :: ${error.message}`));
  await panel.goto(`chrome-extension://${extensionId}/popup/popup.html?full=1`, { waitUntil: 'domcontentloaded' });
  await panel.waitForFunction(() => document.getElementById('dailyMax').value !== '', null, { timeout: 15000 });
  await panel.screenshot({ path: path.join(ARTIFACTS, 'panel-initial.png'), fullPage: true });

  if(process.argv.includes('--quality')){
    const other=await context.newPage();
    await other.goto(panel.url());
    await other.waitForSelector('#dryBtn:enabled');
    await panel.fill('#searchKeywords','NESTED,DUPLICATE');
    await panel.fill('#quickTarget','1');
    await panel.waitForTimeout(750);
    const synced=await other.inputValue('#quickTarget');
    await other.close();
    const before=await getStorage(panel);
    await panel.click('[data-tab="settings"]');
    await panel.click('#probeList');
    await panel.waitForFunction(()=>!document.querySelector('#probeList').disabled,null,{timeout:25000});
    log('probe',await panel.innerText('#probeResult'));
    assert.match(await panel.innerText('#probeResult'),/卡片 2，可核实 2，历史已处理 0，符合条件 2/);
    await panel.click('#probeAll');
    await panel.waitForFunction(()=>document.querySelector('#probeResult').textContent.includes('检测结束'),null,{timeout:40000});
    assert.match(await panel.innerText('#probeResult'),/去重后 3 个岗位，历史已处理 0，符合 3/);
    assert.equal(await panel.locator('#probeRows li').count(),2);
    assert.equal((await readMockLog(context)).filter(e=>e.type==='apply-click'||e.type==='open').length,0);
    await panel.click('#probeAll');
    await panel.click('#probeStop');
    await panel.waitForFunction(()=>!document.querySelector('#probeAll').disabled);
    assert.match(await panel.innerText('#probeResult'),/已停止检测/);
    const after=await getStorage(panel);
    assert.deepEqual(after.history,before.history);
    assert.deepEqual(after.runState,before.runState);
    await panel.click('[data-tab="filters"]');
    await panel.click('#dryBtn');
    const scan=await waitForRunFinish(panel,0,true,30000);
    const ids=scan.candidates.map(c=>c.jobId);
    log('2nd panel',synced,'candidates',ids);
    assert.equal(synced,'1');
    assert.deepEqual(ids,['shared','only-one','only-two']);
    assert.equal(scan.counts.matched,3);
    assert.equal(scan.candidates[0].area,'杭州·西湖区·三墩');
    assert.equal((await readMockLog(context)).filter(e=>e.type==='apply-click').length,0);
    const changed=await panel.evaluate(async previewId=>{
      const {config}=await chrome.storage.local.get('config');
      config.roleBook.items[0].body='修改后的招呼，不得按旧预览发送';
      await chrome.storage.local.set({config});
      return chrome.runtime.sendMessage({type:'APPLY_LIST',previewId});
    },scan.runId);
    assert.equal(changed.ok,false);
    assert.equal(changed.code,'STALE_SELECTION');
    assert.equal((await getStorage(panel)).runState.runId,scan.runId);
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('QUALITY PASS');
    return;
  }
  if(process.argv.includes('--redirect')){
    const start=await panel.evaluate(async()=>{
      const {config}=await chrome.storage.local.get('config');
      config.search.keywords=['EMPTY','OFFLIST','LAST'];
      return chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT',pendingConfig:config});
    });
    assert.ok(start.ok);
    const ended=await waitForRunFinish(panel,0,false,9000);
    assert.equal(ended.runId,start.runId);
    assert.equal(ended.reason,'page_redirected');
    assert.equal(ended.queueIndex,1);
    assert.equal(ended.counts.applied,0);
    assert.equal((await readMockLog(context)).filter(e=>e.type==='apply-click').length,0);
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('REDIRECT PASS');
    return;
  }
  if(process.argv.includes('--switch')){
    const {config}=await getStorage(panel);
    config.search.keywords=['LAST','FLICKER'];
    config.limits.dailyMax=1;
    const queue=S.buildQueue(S.quickConfig(config)).queries;
    const now=Date.now();
    const prev={...S.emptyRunState(),active:false,source:'until_limit',runId:'earlier',batchId:'retained',
      configSnapshot:S.quickConfig(config),startedAt:now-5000,finishedAt:now-2000,quick:true,
      queue,queueIndex:1,queryOwner:{index:0,documentId:'old'},reason:'heartbeat_timeout',
      logs:[{text:'「'+queue[0].label+'」已处理完，切换搜索「'+queue[1].label+'」'},{text:'后台停止'}]};
    await panel.evaluate(async ({config,prev})=>chrome.storage.local.set({config,runState:prev}),{config,prev});
    const launch=await panel.evaluate(()=>chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT'}));
    assert.ok(launch.ok,launch.message);
    const result=await waitForRunFinish(panel,prev.startedAt,false,30000);
    const events=(await readMockLog(context)).filter(e=>e.type==='apply-click').map(e=>e.jobId);
    log('resume',result.queueIndex,result.batchId,result.reason,events);
    assert.equal(result.batchId,'retained');
    assert.equal(result.queueIndex,1);
    assert.deepEqual(events,['after-empty']);
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('SWITCH PASS');
    return;
  }
  if(process.argv.includes('--recovery')){
    const results=[];
    for (const [keywords,expected,count] of [
      ['BLANK,LAST','list_unavailable',0],
      ['SLOWLIST','daily_limit_local',1],
      ['EMPTY,SLOWACK','daily_limit_local',1],
      ['LOGINLATE,LAST','login_required',0],
    ]) {
      const before=await getStorage(panel);
      const target=S.quotaUsed(before.history.daily[S.todayKey(new Date())]||{})+1;
      const ack=await panel.evaluate(async ({keywords,target})=>{
        const {config}=await chrome.storage.local.get('config');
        config.search.keywords=keywords.split(',');
        config.limits.dailyMax=target;
        config.limits.maxScrollAttempts=1;
        config.delays.pageSeconds=1;
        return chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT',pendingConfig:config});
      },{keywords,target});
      assert.ok(ack.ok,ack.message);
      const result=await waitForRunFinish(panel,before.runState.startedAt||0,false,45000);
      log(keywords,result.reason,result.counts);
      results.push([result.reason,result.counts.applied,expected,count]);
    }
    const clicks=(await readMockLog(context)).filter(row=>row.type==='apply-click').map(r=>r.jobId);
    log('clicks',clicks);
    assert.deepEqual(clicks,['latecard','slowack']);
    for(const [reason,applied,expected,count] of results)assert.deepEqual([reason,applied],[expected,count]);
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('RECOVERY PASS');
    return;
  }
  if(process.argv.includes('--studio')){
    const { studioTest }=await import('./studio.e2e.mjs');
    await studioTest({panel,context,extensionId,ROOT,ARTIFACTS,waitForRunFinish,getStorage});
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('STUDIO PASS');
    return;
  }

  if (process.argv.includes('--profiles')) {
    await panel.click('[data-tab="roles"]');
    await panel.screenshot({path:path.join(ARTIFACTS,'roles.png'),fullPage:true});
    assert.match(await panel.locator('#messageText').innerText(),/OCCT/);
    await panel.fill('#roleBody','只有我的自定义问候');
    await panel.click('#saveRole');
    await panel.waitForSelector('#roleStatus:not(:empty)');
    await panel.click('#newRole');
    await panel.fill('#roleName','工具开发');
    await panel.fill('#roleQueries','GOAL');
    await panel.fill('#roleKeywords','CAD开发, 工程制图');
    await panel.fill('#roleMust','CAD');
    await panel.fill('#roleAvoid','销售');
    await panel.fill('#roleBody','您好，我对工具开发有兴趣。');
    await panel.fill('#roleResume','工具方向简历');
    await panel.fill('#sampleTitle','CAD开发');
    assert.match(await panel.locator('#matchExplanation').innerText(),/工具开发/);
    await panel.click('#saveRole');
    await panel.waitForFunction(()=>document.querySelectorAll('.role-option').length===4);
    await panel.click('[data-tab="filters"]');
    await panel.selectOption('#roleScope',{label:'工具开发'});
    await panel.waitForTimeout(700);
    await panel.reload();
    await panel.waitForFunction(()=>document.querySelector('#roleScope').value!=='');
    const config=(await getStorage(panel)).config;
    assert.deepEqual(S.deriveSearchKeywords(config),['GOAL']);
    assert.equal(config.roleBook.items[0].body,'只有我的自定义问候');
    await panel.click('#dryBtn');
    const dry=await waitForRunFinish(panel,0,true,20000);
    assert.equal(dry.queue[0].keyword,'GOAL');
    assert.ok(dry.candidates.length>0 && dry.candidates.every(c=>c.direction==='工具开发'));
    assert.equal((await readMockLog(context)).some(e=>e.type==='apply-click'),false);
    const small=await context.newPage();
    await small.setViewportSize({width:480,height:600});
    await small.goto('chrome-extension://'+extensionId+'/popup/popup.html');
    await small.waitForSelector('#untilLimitBtn:enabled');
    await small.waitForTimeout(350);
    await small.screenshot({path:path.join(ARTIFACTS,'workspace.png')});
    await small.click('[data-tab="roles"]');
    assert.equal(await small.locator('#roleBody').inputValue(),'您好，我对工具开发有兴趣。');
    assert.ok(await small.evaluate(()=>document.querySelector('.panel-wrap').scrollWidth<=document.querySelector('.panel-wrap').clientWidth));
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('PROFILES PASS');
    return;
  }

  if (process.argv.includes('--audit')) {
    const record = {key:'id:old', batchId:'batch',at:Date.now(),title:'CAD机械制图工程师',company:'杭州精工机械有限公司',
      greetingText:'您好，测试话术。',greetingStatus:'待补发',follow:{contact:S.contactKey('陈女士'),state:'review',greetingClaimed:false}};
    if (process.argv.includes('--retry')) {
      record.follow.greetingClaimed = true;
      record.greetingStatus = '等待送达回执';
      record.at -= 1800000;
    }
    await panel.evaluate(async r=>{
      const seen={...r,key:'id:verified',verifiedAt:Date.now()};
      const attempted={...r,key:'id:claimed',company:'另一个公司',follow:{...r.follow,greetingClaimed:true}};
      const other={...r,key:'id:another',batchId:'other',follow:{...r.follow,greetingClaimed:false}};
      await chrome.storage.local.set({runState:{active:false,runId:'run',batchId:'batch',quick:true,counts:{applied:3}},
        history:{records:[seen,attempted,other,r],daily:{},seen:{}}});
    },record);
    const inspect = () => panel.evaluate(r=>chrome.runtime.sendMessage({type:'REVIEW_UNCONFIRMED',runId:'run',keys:[[r.at,r.key]],supplement:false}),record);
    const test = await inspect();
    assert.equal(test.attempted,0);
    const chat = context.pages().find(p=>p.url().includes('/web/geek/chat'));
    await chat.waitForSelector('.friend-content');
    assert.equal(await chat.evaluate(()=>window.counts.greeting),0);
    if (!process.argv.includes('--retry')) {
      const changeTitle = value => chat.evaluate(t=>{document.querySelector('.left-content span').textContent=t;},value);
      await changeTitle('CAD机械制图工程师助理');
      const mismatch = await panel.evaluate(r=>chrome.runtime.sendMessage({type:'REVIEW_UNCONFIRMED',runId:'run',
        keys:[[r.at,r.key]],supplement:true}),record);
      assert.equal(mismatch.attempted,0);
      assert.equal((await getStorage(panel)).history.records.at(-1).auditNote,'会话职位名未完全匹配，未执行发送');
      assert.equal(await chat.evaluate(()=>window.counts.greeting),0);
      await changeTitle(record.title);
    }
    await panel.click('[data-tab="logs"]');
    await panel.click('#auditMissing',{clickCount:2});
    await panel.waitForFunction(()=>document.querySelector('#auditNote').textContent.includes('发起补发 1 次'),null,{timeout:35000});
    log('audit', (await getStorage(panel)).history.records.at(-1).auditNote, await chat.evaluate(()=>document.hidden));
    assert.deepEqual(await chat.evaluate(()=>window.counts),{greeting:1,resume:0,confirm:0});
    const outcome=await inspect();
    assert.equal(outcome.attempted,0);
    const h=(await getStorage(panel)).history;
    assert.ok(h.records.at(-1).verifiedAt);
    assert.ok(h.records.at(-1).supplementedAt);
    assert.equal(h.records[2].follow.greetingClaimed,false);
    assert.equal(h.records[1].follow.greetingClaimed,true);
    assert.deepEqual(pageErrors,[]);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('AUDIT PASS');
    return;
  }
  if (process.argv.includes('--quota')) {
    await panel.fill('#searchKeywords','QUOTA');
    await panel.click('[data-tab="settings"]');
    await panel.fill('#minSeconds','1');
    await panel.fill('#maxSeconds','1');
    await panel.click('#untilLimitBtn');
    const outcome = await waitForRunFinish(panel,0,false,30000);
    log('quota',outcome.reason,outcome.counts);
    assert.equal(outcome.reason,'daily_limit_local');
    const events = await readMockLog(context);
    assert.deepEqual(events.filter(r => r.type==='apply-click').map(r=>r.jobId), ['reminder','last-place']);
    assert.equal(events.filter(r=>r.type==='quota-notice').length,1);
    const day=(await getStorage(panel)).history.daily[S.todayKey(new Date())];
    assert.equal(day.applied,2);
    assert.equal(S.quotaUsed(day),150);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('QUOTA PASS');
    return;
  }
  if (process.argv.includes('--handoff')) {
    await panel.fill('#searchKeywords','UNLIMITED');
    await panel.click('[data-tab="settings"]');
    await panel.fill('#dailyMax','2');
    await panel.fill('#minSeconds','4');
    await panel.fill('#maxSeconds','4');
    await panel.click('#untilLimitBtn');
    // 启动确认后会自动切到日志。等首条沟通写入再测试恢复，避免点到尚未完成切换的面板。
    await panel.waitForSelector('#tab-logs.is-active');
    await panel.waitForFunction(async()=>{
      const {runState,history}=await chrome.storage.local.get(['runState','history']);
      return runState.active && runState.counts.applied===1 && history.records.length===1;
    },null,{timeout:15000});
    await panel.click('[data-tab="settings"]');
    await panel.waitForSelector('#reloadContinue:visible');
    const initial = (await getStorage(panel)).runState;
    await Promise.all([panel.waitForEvent('close',{timeout:30000}),panel.click('#reloadContinue')]);
    const until = Date.now()+20000;
    let next;
    while (!next && Date.now()<until) {
      next = context.pages().find(p=>!p.isClosed() && p.url().includes('/popup/popup.html'));
      if (!next) await new Promise(resolve=>setTimeout(resolve,250));
    }
    assert.ok(next);
    const resumed = await waitForRunFinish(next,initial.startedAt,false,45000);
    assert.equal(resumed.batchId,initial.batchId);
    assert.equal(resumed.reason,'daily_limit_local');
    assert.equal(resumed.counts.applied,2);
    const events = (await readMockLog(context)).filter(r=>r.type==='apply-click');
    assert.deepEqual(events.map(r=>r.jobId),['first','skip','second']);
    assert.equal((await getStorage(next)).reloadTicket,undefined);
    await context.close();
    fs.rmSync(userDataDir,{recursive:true,force:true});
    log('HANDOFF PASS');
    return;
  }

  if (process.argv.includes('--until-limit')) {
    const start = '#untilLimitBtn';
    const filterTab = '[data-tab="filters"]';
    const settingsTab = '[data-tab="settings"]';
    await panel.click(settingsTab);
    await panel.fill('#dailyMax', '0');
    await panel.fill('#minSeconds', '1');
    await panel.fill('#maxSeconds', '1');
    await panel.click(filterTab);
    await panel.fill('#searchKeywords', 'UNLIMITED, MORE, LAST');
    await panel.waitForTimeout(500);
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 480, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    await popup.waitForSelector('#untilLimitBtn:enabled');
    await popup.waitForTimeout(250);
    assert.equal(await popup.inputValue('#quickTarget'), '5');
    await popup.screenshot({ path: path.join(ARTIFACTS, 'until-limit.png') });
    await popup.click(start);
    await popup.close();
    await panel.waitForFunction(() => !document.getElementById('stopBtn').hidden);
    const duplicate = await panel.evaluate(() => chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT'}));
    assert.equal(duplicate.code, 'ALREADY_RUNNING');
    const capped = await waitForRunFinish(panel, 0, false, 75000);
    log('platform stop', capped.reason, capped.counts);
    assert.equal(capped.source, 'until_limit');
    assert.equal(capped.goal, 0);
    assert.equal(capped.autoFollow, true);
    assert.equal(capped.reason, 'platform_limit');
    assert.equal(capped.counts.applied, 6);
    assert.equal(capped.queueIndex, 1);
    assert.equal(capped.configSnapshot.quickTarget, 5);
    assert.equal((await getStorage(panel)).config.limits.dailyMax, 150);
    const clickIds = async () => (await readMockLog(context)).filter(r=>r.type==='apply-click').map(r=>r.jobId);
    assert.deepEqual(await clickIds(), ['first','skip','second','third','fourth','experience','fifth','sixth','quota']);
    assert.equal(capped.mismatchRestart,1);
    assert.equal((await getStorage(panel)).platformLimitDay,S.todayKey(new Date()));
    await panel.reload();
    await panel.waitForSelector('#dryBtn:enabled');
    assert.equal(await panel.isDisabled(start),true);
    assert.equal(await panel.isDisabled('#startBtn'),true);
    const retry=()=>panel.evaluate(()=>chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT'}));
    assert.equal((await retry()).code,'DAILY_LIMIT');
    await panel.click(filterTab);
    await panel.fill('#searchKeywords','ALLSEEN');
    await panel.click('#dryBtn');
    const readOnly=await waitForRunFinish(panel,capped.startedAt,true,22000);
    assert.equal(readOnly.counts.applied,0);
    assert.equal((await retry()).code,'DAILY_LIMIT');
    assert.equal((await clickIds()).length,9);
    assert.equal((await getStorage(panel)).history.records.length,6);
    await previousDayLimitFixture(panel);
    await panel.click(filterTab);
    await panel.fill('#searchKeywords', 'ALLSEEN');
    await panel.click(start);
    const empty = await waitForRunFinish(panel, readOnly.startedAt, false, 22000);
    log('exhausted', empty.reason, empty.counts);
    assert.equal(empty.reason, 'search_exhausted');
    assert.equal(empty.counts.skipped, 2);
    assert.equal(empty.counts.applied, 0);
    await panel.click(filterTab);
    await panel.fill('#searchKeywords', 'LAST');
    await panel.click(settingsTab);
    await panel.fill('#dailyMax', '7');
    await panel.click(start);
    const local = await waitForRunFinish(panel, empty.startedAt, false, 22000);
    log('local stop', local.reason, local.counts);
    assert.equal(local.reason, 'daily_limit_local');
    assert.equal(local.counts.applied, 1);
    assert.equal((await clickIds()).at(-1), 'seventh');
    assert.equal((await clickIds()).length, 10);
    assert.equal((await getStorage(panel)).config.quickTarget, 5);
    await panel.click(settingsTab);
    await panel.fill('#dailyMax', '0');
    await panel.click(start);
    await panel.click('#stopBtn');
    const stopped = await waitForRunFinish(panel, local.startedAt, false, 20000);
    assert.equal(stopped.reason, 'stopped');
    await panel.click(start);
    const continued = await waitForRunFinish(panel, stopped.startedAt, false, 20000);
    assert.equal(continued.batchId, stopped.batchId);
    assert.equal(continued.reason, 'search_exhausted');
    assert.equal(continued.counts.applied, 1);
    await panel.click(filterTab);
    await panel.fill('#searchKeywords', 'VERIFY, LAST');
    await panel.click(start);
    const challenge = await waitForRunFinish(panel, continued.startedAt, false, 16000);
    assert.equal(challenge.reason, 'challenge');
    assert.equal(challenge.counts.applied, 0);
    assert.equal(challenge.queueIndex, 0);
    assert.deepEqual((await clickIds()).slice(-2), ['seventh','extra']);
    // 原配置为 0（过去的不限量），当天跨批次累计 149 后最多新增 1 个。
    await panel.evaluate(async date => {
      const {history} = await chrome.storage.local.get('history');
      history.daily[date].applied = 149;
      await chrome.storage.local.set({history});
    }, S.todayKey(new Date()));
    await panel.click(filterTab);
    await panel.fill('#searchKeywords', 'GOAL');
    await panel.click(start);
    const day = await waitForRunFinish(panel, challenge.startedAt, false, 30000);
    assert.equal(day.reason, 'daily_limit_local');
    assert.equal(day.counts.applied, 1);
    assert.equal((await getStorage(panel)).history.daily[S.todayKey(new Date())].applied,150);
    const blocked = await panel.evaluate(() => chrome.runtime.sendMessage({type:'START_UNTIL_LIMIT'}));
    assert.equal(blocked.code, 'DAILY_LIMIT');
    log('daily boundary 149 -> 150, restart blocked');
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(userDataDir, {recursive:true,force:true});
    log('UNTIL LIMIT PASS');
    return;
  }

  // 1) 通过真实面板填写筛选条件，触发自动保存。
  assert.equal(await panel.isChecked('#quickMode'), true);
  await panel.locator('label:has(#quickMode)').click();
  await panel.fill('#searchKeywords', goal ? 'GOAL' : quick ? 'FAST' : 'CAD, 机械');
  await panel.fill('#districts', '西湖区');
  await panel.fill('#excludeDistricts', '萧山区');
  await panel.fill('#tagsExclude', '销售, 客服, 硕士');
  await panel.fill('#contentExclude', '电话销售, 保险');
  await panel.fill('#resumeRules [data-role="resume-tags"]', 'CAD, 制图');
  await panel.fill('#resumeRules [data-role="resume-name"]', 'CAD方向简历');
  if (quick || goal) await panel.locator('label:has(#quickMode)').click();
  await panel.locator('.tab[data-tab="settings"]').click();
  await panel.fill('#dryRunMax', quick ? '53' : '20');
  await panel.fill('#minSeconds', '1');
  await panel.fill('#maxSeconds', '2');
  await panel.fill('#maxScrollAttempts', '2');
  await panel.waitForFunction(() => document.getElementById('saveStatus').textContent.includes('已自动保存'), null, { timeout: 8000 });
  let stored = await getStorage(panel);
  assert.equal(stored.config.search.keywords.includes(goal ? 'GOAL' : quick ? 'FAST' : 'CAD'), true);
  assert.equal(stored.config.filters.tags.exclude.includes('销售'), true);
  assert.equal(stored.config.filters.location.excludeDistricts.includes('萧山区'), true);
  assert.equal(stored.config.filters.resume.rules[0].resumeName, 'CAD方向简历');
  assert.equal(stored.config.filters.tags.include.length, 0);
  assert.equal(stored.config.filters.content.include.length, 0);
  assert.match(await panel.locator('#saveStatus').innerText(), /已自动保存/);
  await setHiddenDelays(panel);
  if (goal) {
    assert.deepEqual(stored.config.degrees, ['本科', '大专']);
    assert.equal(stored.config.quickTarget, 5);
    await panel.click('#dryBtn');
    const scan = await waitForRunFinish(panel, 0, true, 30000);
    assert.equal(scan.candidates.length, 9);
    const ids = ['goal-2', 'goal-4', 'goal-6', 'goal-7', 'goal-9'];
    await panel.evaluate(async ids => {
      const {runState} = await chrome.storage.local.get('runState');
      runState.candidates = runState.candidates.filter(r => ids.includes(r.jobId)).map(({jobId, searchUrl, ...rest})=>rest);
      runState.counts.matched = ids.length;
      await chrome.storage.local.set({runState});
    }, ids);
    await panel.reload();
    await panel.click('[data-tab="logs"]');
    await panel.fill('#legacyLinks', ids.map(id => 'https://www.zhipin.com/job_detail/' + id + '.html').join('\n'));
    await panel.click('#applyList');
    const batch = await waitForRunFinish(panel, scan.startedAt, false, 80000);
    log('fixed set', batch.reason, batch.counts);
    assert.equal(batch.reason, 'goal_met');
    const clicks = async () => (await readMockLog(context)).filter(e=>e.type==='apply-click').map(e=>e.jobId);
    assert.deepEqual(await clicks(), ids);
    await panel.evaluate(async () => {
      const {runState} = await chrome.storage.local.get('runState');
      runState.pool.push({...runState.pool[0], title:'CAD开发8', jobId:'goal-8'});
      runState.reason = 'search_exhausted';
      await chrome.storage.local.set({runState});
    });
    await panel.reload();
    await panel.click('[data-tab="filters"]');
    await panel.fill('#quickTarget','6');
    await panel.click('[data-tab="logs"]');
    await panel.click('#applyList');
    const retried = await waitForRunFinish(panel,batch.startedAt,false,40000);
    assert.equal(retried.counts.applied,6);
    assert.deepEqual(await clicks(), [...ids,'goal-8']);
    await panel.click('[data-tab="filters"]');
    await panel.fill('#quickTarget','2');
    await panel.click('#startBtn');
    const run = await waitForRunFinish(panel, retried.startedAt, false, 60000);
    log('automatic goal',run.reason,run.counts);
    assert.equal(run.reason,'goal_met');
    assert.equal(run.counts.applied,2);
    assert.deepEqual(await clicks(), [...ids, 'goal-8','goal-1','goal-3','goal-5']);
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(userDataDir, {recursive:true,force:true});
    log('GOAL PASS');
    return;
  }
  if (quick) {
    assert.equal(stored.config.quickMode, true);
    const active = () => panel.evaluate(async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].url);
    await panel.bringToFront();
    const focused = await active();
    const started = Date.now();
    await panel.click('#dryBtn');
    const scan = await waitForRunFinish(panel, 0, true, 18000);
    log('quick scan', scan.counts, 'ms', Date.now() - started);
    assert.equal(await active(), focused);
    assert.equal(scan.quick, true);
    assert.equal(scan.counts.scanned, 53);
    assert.equal(scan.counts.matched, 1);
    assert.equal(scan.candidates[0].experience, '1~3年');
    assert.equal(scan.candidates[0].education, '本科');
    assert.deepEqual(scan.candidates[0].skills, ['CAD']);
    assert.equal(await panel.locator('#candidateRows td').count(), 6);
    assert.equal((await getStorage(panel)).history.records.length, 0);
    const dryLog = await readMockLog(context);
    assert.equal(dryLog.some(r => ['open', 'apply-click'].includes(r.type)), false);
    await panel.screenshot({ path: path.join(ARTIFACTS, 'quick-list.png'), fullPage: true });
    await panel.bringToFront();
    await panel.click('#startBtn');
    const done = await waitForRunFinish(panel, scan.startedAt, false, 30000);
    log('quick apply', done.counts, done.reason);
    assert.equal(done.autoFollow, true);
    assert.equal(done.counts.applied, 1);
    assert.equal(await active(), focused);
    const actions = await readMockLog(context);
    assert.deepEqual(actions.filter(row => row.type === 'open').map(r => r.jobId), ['cad-001']);
    assert.deepEqual(actions.filter(row => row.type === 'apply-click').map(r => r.jobId), ['cad-001']);
    await panel.waitForFunction(() => document.querySelector('#batchSummary').textContent.includes('话术有回执 1'), null, {timeout:15000});
    assert.match(await panel.locator('#batchSummary').innerText(), /话术有回执 1/);
    const chat = context.pages().find(p => p.url().includes('/web/geek/chat'));
    assert.equal(await chat.evaluate(() => window.counts.greeting), 1);
    assert.equal((await getStorage(panel)).history.records.at(-1).follow.state,'done');
    await panel.waitForFunction(() => document.querySelector('#followList').hidden);
    await chat.evaluate(() => window.addReply('请发送简历'));
    await panel.waitForTimeout(2400);
    assert.equal(await chat.evaluate(() => window.counts.resume), 0);
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    log('QUICK PASS');
    return;
  }
  if (process.argv.includes('--follow')) {
    const newest = process.argv.includes('--newest');
    if (newest) {
      await panel.locator('[data-tab="filters"]').click();
      await panel.fill('#resumeRules [data-role="resume-name"]', '');
      await panel.check('#useNewestResume');
      await panel.waitForTimeout(650);
    }
    await panel.locator('[data-tab="logs"]').click();
    await panel.locator('#singleBox summary').click();
    await panel.fill('#singleUrl', 'https://www.zhipin.com/job_detail/cad-001.html');
    await panel.click('#previewOne');
    const preview = await waitForRunFinish(panel, 0, true, 16000);
    assert.equal(preview.reason, 'single_ready');
    assert.equal(preview.single.contact, S.contactKey('陈女士'));
    assert.equal(context.pages().some(p => p.url().includes('/web/geek/chat')), false);
    await panel.check('#followOne');
    await panel.click('#applyOne', { clickCount: 2 });
    const result = await waitForRunFinish(panel, preview.startedAt, false, 16000);
    assert.equal(result.reason, 'single_done');
    const latest = async () => (await getStorage(panel)).history.records.at(-1);
    log('auto follow enabled', result.autoFollow);
    const wait = async state => {
      const start = Date.now();
      let last;
      while (Date.now() - start < 20000) {
        const current = (await latest()).follow;
        if (last !== current?.note) log('follow', current);
        last = current?.note;
        if (current?.state === state) return;
        if (!current || current.state === 'review') break;
        await panel.waitForTimeout(300);
      }
      log(context.pages().map(page => page.url()), pageErrors);
      throw new Error('未到达跟进状态 ' + state);
    };
    await wait('done');
    assert.match(await panel.locator('#receiptStatus').innerText(), /送达/);
    const chat = context.pages().find(p => p.url().includes('/web/geek/chat'));
    const counts = () => chat.evaluate(() => window.counts);
    assert.deepEqual(await counts(), { greeting: 1, resume: 0, confirm: 0 });
    assert.equal((await latest()).greetingStatus, '会话核验：送达');
    const receipt = await latest();
    const checkManual=()=>panel.evaluate(r=>chrome.runtime.sendMessage({type:'CHECK_RECEIPT',at:r.at,key:r.key}),receipt);
    await chat.evaluate(()=>document.querySelector('main span').textContent='李女士');
    assert.equal((await checkManual()).ok,false,'同岗位另一人不能核销这条回执');
    await chat.evaluate(()=>document.querySelector('main span').textContent='陈女士');
    assert.equal((await checkManual()).ok,true);
    assert.equal(await chat.locator('#outgoing').innerText(), (await latest()).greetingText.replace(/\n/g, ' '));
    await chat.evaluate(value => { window.expectedResume = value; }, newest ? '默认简历' : 'CAD方向简历');
    await panel.screenshot({ path: path.join(ARTIFACTS, 'follow-wait.png'), fullPage: true });
    await chat.evaluate(() => window.addReply('系统消息', true));
    await panel.waitForTimeout(2200);
    assert.equal((await counts()).resume, 0);
    await chat.evaluate(() => { document.querySelector('.toolbar-btn').classList.add('unable'); window.addReply('您好，请发送简历'); });
    await panel.waitForTimeout(2400);
    assert.equal((await counts()).resume, 0);
    await chat.evaluate(() => { document.querySelector('.toolbar-btn').classList.remove('unable'); window.addReply('谢谢'); });
    await chat.evaluate(() => window.addReply('重复回复'));
    await panel.waitForTimeout(2000);
    assert.equal((await latest()).follow.state,'done');
    assert.equal((await latest()).follow.resumeClaimed,false);
    assert.deepEqual(await counts(), {greeting:1,resume:0,confirm:0});
    assert.equal((await getStorage(panel)).history.records.length, 1);
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    log('FOLLOW PASS');
    return;
  }
  if (process.argv.includes('--single')) {
    await panel.locator('[data-tab="logs"]').click();
    await panel.locator('#singleBox summary').click();
    const preview = async id => {
      const before = (await getStorage(panel)).runState.startedAt;
      await panel.fill('#singleUrl', 'https://www.zhipin.com/job_detail/' + id + '.html');
      await panel.click('#previewOne');
      return waitForRunFinish(panel, before, true, 16000);
    };
    assert.equal((await preview('missing')).reason, 'single_missing');
    assert.equal((await preview('cad-003')).reason, 'single_skipped');
    const candidate = await preview('cad-002');
    assert.equal(candidate.reason, 'single_ready');
    assert.equal(candidate.single.jobId, 'cad-002');
    assert.equal((await readMockLog(context)).filter(e => e.type === 'apply-click').length, 0);
    await panel.click('#applyOne');
    await panel.click('#applyOne');
    const result = await waitForRunFinish(panel, candidate.startedAt, false, 16000);
    assert.equal(result.reason, 'single_done');
    const actions = await readMockLog(context);
    assert.deepEqual(actions.filter(e => e.type === 'apply-click').map(e => e.jobId), ['cad-002']);
    assertIncludesLog(actions, 'resume-selected', 'cad-002', { resume: 'CAD方向简历' });
    assertIncludesLog(actions, 'greeting', 'cad-002');
    assert.equal((await preview('cad-002')).reason, 'single_skipped');
    const chat = await context.newPage();
    await chat.goto('https://www.zhipin.com/web/geek/chat');
    const record = (await getStorage(panel)).history.records.at(-1);
    await chat.evaluate(r => {
      document.querySelector('#title').textContent = r.title;
      document.querySelector('#company').textContent = '错误公司';
      document.querySelector('#company').insertAdjacentHTML('beforebegin','<span>陈女士</span>');
      document.querySelector('.text-content').textContent = r.greetingText;
    }, record);
    const check = () => panel.evaluate(r => chrome.runtime.sendMessage({ type: 'CHECK_RECEIPT', key:r.key, at:r.at }), record);
    assert.equal((await check()).ok, false);
    await chat.evaluate(r => {
      document.querySelector('#company').textContent = r.company;
      document.querySelector('li').classList.remove('item-myself');
    }, record);
    assert.match((await check()).message, /未发现相同文字/);
    await chat.evaluate(() => document.querySelector('li').classList.add('item-myself'));
    await panel.click('#checkReceipt');
    await panel.waitForFunction(() => document.querySelector('#receiptStatus').textContent.includes('送达'), null, {timeout:5000});
    assert.equal((await getStorage(panel)).history.records.at(-1).greetingStatus, '会话核验：送达');
    const workerPage = context.pages().find(p => p.url().includes('bossRun='));
    await chat.close();
    await workerPage.goto('https://www.zhipin.com/web/geek/chat');
    assert.equal((await preview('missing')).reason, 'single_missing');
    assert.equal(new URL(workerPage.url()).pathname, '/web/geek/chat');
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    log('SINGLE PASS');
    return;
  }
  await panel.screenshot({ path: path.join(ARTIFACTS, 'panel-configured.png'), fullPage: true });

  // 弹窗尺寸截图（480×600）。
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 480, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`, { waitUntil: 'domcontentloaded' });
  await popup.waitForFunction(() => document.getElementById('dailyMax').value !== '', null, { timeout: 15000 });
  await popup.screenshot({ path: path.join(ARTIFACTS, 'popup-filters.png') });
  await popup.locator('.tab[data-tab="settings"]').click();
  await popup.waitForTimeout(300);
  await popup.screenshot({ path: path.join(ARTIFACTS, 'popup-settings.png') });
  await popup.close();

  // 2) 仅试运行：扫描两个搜索词，不点击任何“立即沟通”。
  let baseline = (await getStorage(panel)).runState.startedAt || 0;
  await panel.click('#dryBtn');
  let run = await waitForRunFinish(panel, baseline, true, 60000);
  log('dry run', { reason: run.reason, counts: run.counts, keywords: run.queue.map((q) => q.keyword) });
  assert.equal(run.counts.applied, 0);
  assert.equal(run.counts.scanned, 10, `dry run scanned=${run.counts.scanned}`);
  assert.equal(run.counts.matched, 5, `dry run matched=${run.counts.matched}`);
  assert.equal(run.counts.skipped, 5, `dry run skipped=${run.counts.skipped}`);
  assert.equal(['search_exhausted', 'dry_run_done'].includes(run.reason), true, `dry run reason=${run.reason}`);
  assert.deepEqual(run.queue.map((q) => q.keyword), ['CAD', '机械']);
  stored = await getStorage(panel);
  assert.equal(Object.keys(stored.history.seen).length, 0, '试运行不能写入去重名单');
  assert.equal((stored.history.daily[S.todayKey(new Date())] || {}).applied || 0, 0);
  let mockLog = await readMockLog(context);
  assert.equal(mockLog.filter((entry) => entry.type === 'apply-click').length, 0, '试运行不能点击立即沟通');
  assert.equal(mockLog.some((entry) => entry.type === 'open' && entry.jobId === 'cad-003'), false, '排除区域应在打开前被过滤');
  const loadMoreAfterDry = mockLog.filter((entry) => entry.type === 'load-more' && entry.query === 'CAD').length;
  assert.equal(loadMoreAfterDry, 1);

  // 3) 正式投递：自动处理成功弹窗、简历选择弹窗、滚动加载和第二个搜索词。
  baseline = (await getStorage(panel)).runState.startedAt || 0;
  await panel.click('#startBtn');
  run = await waitForRunFinish(panel, baseline, false, 120000);
  log('real run', { reason: run.reason, counts: run.counts, message: run.message });
  assert.equal(run.reason, 'search_exhausted', `real run reason=${run.reason}`);
  assert.equal(run.counts.scanned, 10, `real run scanned=${run.counts.scanned}`);
  assert.equal(run.counts.matched, 5, `real run matched=${run.counts.matched}`);
  assert.equal(run.counts.applied, 4, `real run applied=${run.counts.applied}`);
  assert.equal(run.counts.skipped, 6, `real run skipped=${run.counts.skipped}`);
  assert.equal(run.counts.failed, 0, `real run failed=${run.counts.failed}`);

  stored = await getStorage(panel);
  const today = S.todayKey(new Date());
  assert.equal(stored.history.daily[today].applied, 4);
  assert.equal(stored.history.records.length, 4);
  assert.deepEqual(
    stored.history.records.map((record) => record.jobId).sort(),
    ['cad-001', 'cad-002', 'cad-006', 'mech-001'],
  );
  const cad2Record = stored.history.records.find((record) => record.jobId === 'cad-002');
  assert.equal(cad2Record.resumeName, 'CAD方向简历');
  assert.match(cad2Record.greetingText, /连锁餐饮AutoCAD/);
  assert.match(cad2Record.greetingText, /演示视频/);
  assert.match(cad2Record.greetingStatus, /已填写/);
  assert.deepEqual(stored.history.records.filter(r => r.greetingStatus === '待补发').map(r => r.jobId).sort(), ['cad-001', 'cad-006']);
  assert.equal(stored.history.records.find(r => r.jobId === 'mech-001').greetingStatus, '无明确方向');
  assert.equal(cad2Record.matchedResumeTags.includes('CAD'), true);

  mockLog = await readMockLog(context);
  assert.equal(mockLog.filter((entry) => entry.type === 'apply-click').length, 5);
  for (const id of ['cad-001', 'cad-002', 'cad-006', 'mech-001']) {
    assertIncludesLog(mockLog, 'apply-click', id);
    assertIncludesLog(mockLog, 'stay', id);
  }
  assertIncludesLog(mockLog, 'resume-selected', 'cad-002', { resume: 'CAD方向简历' });
  assertIncludesLog(mockLog, 'greeting', 'cad-002', { text: cad2Record.greetingText });
  assertIncludesLog(mockLog, 'mismatch-skip', 'mech-004');
  assert.equal(mockLog.some((entry) => entry.type === 'mismatch-continue'), false, '不匹配提醒不应选择继续沟通');
  assert.equal(mockLog.some((entry) => entry.type === 'stay' && entry.jobId === 'mech-004'), false, '跳过职位不应留下成功弹窗');
  for (const id of ['cad-003', 'cad-004', 'cad-005', 'mech-002', 'mech-003']) {
    assert.equal(mockLog.some((entry) => entry.type === 'apply-click' && entry.jobId === id), false, `不应投递 ${id}`);
  }
  assert.equal(mockLog.filter((entry) => entry.type === 'load-more' && entry.query === 'CAD').length, loadMoreAfterDry + 1);

  await panel.locator('.tab[data-tab="logs"]').click();
  await panel.waitForTimeout(350);
  await panel.screenshot({ path: path.join(ARTIFACTS, 'panel-logs.png'), fullPage: true });
  const logText = await panel.locator('#logList').innerText();
  assert.match(logText, /沟通成功/);
  assert.match(logText, /跳过/);
  await panel.click('#pendingTitle');
  await panel.locator('#pendingItems summary').first().click();
  await panel.screenshot({ path: path.join(ARTIFACTS, 'greeting-review.png'), fullPage: true });
  await panel.locator('#pendingItems .btn-soft').first().click();
  await panel.waitForFunction(() => document.getElementById('pendingTitle').textContent.includes('1 条'));

  // 4) 开启每日自动运行并推进 scheduleState，触发 alarm 调度。
  await panel.locator('.tab[data-tab="filters"]').click();
  await panel.fill('#searchKeywords', '机械');
  await panel.locator('.tab[data-tab="settings"]').click();
  if (!(await panel.isChecked('#enabled'))) await panel.locator('label:has(#enabled)').click();
  await panel.fill('#scheduleTime', '09:30');
  await panel.waitForTimeout(800);
  stored = await getStorage(panel);
  assert.equal(stored.config.enabled, true);
  assert.equal(stored.config.search.keywords.includes('机械'), true);
  assert.equal(Number.isFinite(stored.scheduleState.dueAt), true);
  assert.equal(stored.scheduleState.dueAt > Date.now(), true, '保存设置后下次运行时间应在未来');
  await panel.screenshot({ path: path.join(ARTIFACTS, 'panel-settings.png'), fullPage: true });

  await panel.evaluate(async () => {
    const stored = await chrome.storage.local.get(['config']);
    stored.config.search.keywords = ['机械'];
    stored.config.enabled = true;
    await chrome.storage.local.set({
      config: stored.config,
      scheduleState: { dueAt: Date.now() - 1000, lastAttemptAt: 0, lastAttemptDate: '', lastResult: '', lastError: '' },
    });
    await chrome.alarms.create('boss-test-tick', { when: Date.now() + 250 });
  });
  const scheduled = await waitForRunFinish(panel, run.startedAt, false, 60000);
  log('scheduled run', { reason: scheduled.reason, counts: scheduled.counts, source: scheduled.source });
  assert.equal(scheduled.source, 'schedule');
  assert.equal(scheduled.counts.applied, 0, '已投递职位在定时任务中应被去重');
  assert.equal(scheduled.counts.scanned, 4);
  stored = await getStorage(panel);
  assert.equal(stored.scheduleState.lastAttemptDate, today);
  assert.equal(stored.scheduleState.lastResult, 'started');
  assert.equal(stored.scheduleState.dueAt > Date.now(), true, '触发后下次运行时间应滚动到未来');
  mockLog = await readMockLog(context);
  assert.equal(mockLog.filter((entry) => entry.type === 'apply-click').length, 5, '定时任务不应重复点击已处理岗位');

  // 5) 平台每日上限弹窗：必须停止并给出 platform_limit。
  await panel.locator('.tab[data-tab="filters"]').click();
  await panel.fill('#searchKeywords', 'LIMIT');
  await panel.locator('.tab[data-tab="settings"]').click();
  if (await panel.isChecked('#enabled')) await panel.locator('label:has(#enabled)').click();
  await panel.waitForTimeout(800);
  await panel.evaluate(async () => {
    const stored = await chrome.storage.local.get('config');
    stored.config.search.keywords = ['LIMIT'];
    stored.config.enabled = false;
    await chrome.storage.local.set({ config: stored.config });
  });
  const beforeLimit = await getStorage(panel);
  await panel.click('#startBtn');
  const limited = await waitForRunFinish(panel, beforeLimit.runState.startedAt || 0, false, 60000);
  log('limit run', { reason: limited.reason, counts: limited.counts, message: limited.message });
  assert.equal(limited.reason, 'platform_limit');
  assert.equal(limited.counts.applied, 0);
  mockLog = await readMockLog(context);
  assertIncludesLog(mockLog, 'apply-click', 'limit-001');
  assert.equal(mockLog.some((entry) => entry.type === 'stay' && entry.jobId === 'limit-001'), false);

  // 6) Windows 后备启动入口：未到时间不启动；到点后由内容脚本请求后台启动。
  await previousDayLimitFixture(panel);
  await panel.evaluate(async () => {
    const stored = await chrome.storage.local.get('config');
    stored.config.enabled = true;
    stored.config.search.keywords = ['LIMIT'];
    await chrome.storage.local.set({
      config: stored.config,
      scheduleState: { dueAt: Date.now() + 3600000, lastAttemptAt: 0, lastAttemptDate: '', lastResult: '', lastError: '' },
    });
  });
  const earlyPage = await context.newPage();
  await earlyPage.goto('https://www.zhipin.com/web/geek/jobs?bossAutoApply=1', { waitUntil: 'domcontentloaded' });
  await earlyPage.waitForURL(url=>url.pathname==='/web/geek/jobs' && !url.searchParams.has('bossAutoApply'),
    {timeout:10000,waitUntil:'domcontentloaded'});
  stored = await getStorage(panel);
  assert.equal(stored.runState.active, false, '未到设定时间时，后备入口不应提前启动');
  assert.equal(new URL(earlyPage.url()).searchParams.has('bossAutoApply'), false, '未到时间时应清理触发参数');
  await earlyPage.close();

  await panel.evaluate(async () => {
    const stored = await chrome.storage.local.get('scheduleState');
    stored.scheduleState.dueAt = Date.now() - 1000;
    stored.scheduleState.lastAttemptDate = '';
    await chrome.storage.local.set({ scheduleState: stored.scheduleState });
  });
  const beforeAuto = await getStorage(panel);
  const triggerPage = await context.newPage();
  await triggerPage.goto('https://www.zhipin.com/web/geek/jobs?bossAutoApply=1', { waitUntil: 'domcontentloaded' });
  const autoRun = await waitForRunFinish(panel, beforeAuto.runState.startedAt || 0, false, 60000);
  log('os-task bridge run', { reason: autoRun.reason, source: autoRun.source, counts: autoRun.counts });
  assert.equal(autoRun.source, 'os-task');
  assert.equal(autoRun.reason, 'platform_limit');
  stored = await getStorage(panel);
  assert.equal(stored.scheduleState.lastAttemptDate, today);
  if (!triggerPage.isClosed()) await triggerPage.close();
  await previousDayLimitFixture(panel);

  // 7) 停止任务接口：构造一个直接运行的 dry-run 任务后马上停止，验证停止请求被接收。
  await panel.locator('.tab[data-tab="filters"]').click();
  await panel.fill('#searchKeywords', '机械');
  await panel.waitForTimeout(600);
  await panel.evaluate(async () => {
    const stored = await chrome.storage.local.get('config');
    stored.config.enabled = false;
    stored.config.delays.minSeconds = 2;
    stored.config.delays.maxSeconds = 2;
    await chrome.storage.local.set({ config: stored.config });
  });
  const beforeStop = await getStorage(panel);
  await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'START_RUN', dryRun: true }));
  await panel.waitForFunction(async (previous) => {
    const stored = await chrome.storage.local.get('runState');
    return stored.runState.active && stored.runState.startedAt > previous;
  }, beforeStop.runState.startedAt || 0, { timeout: 15000 });
  await panel.waitForTimeout(350);
  const stopResponse = await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RUN' }));
  assert.equal(stopResponse.ok, true);
  const stopped = await waitForRunFinish(panel, beforeStop.runState.startedAt || 0, true, 20000);
  log('stopped run', { reason: stopped.reason, message: stopped.message });
  assert.equal(['stopped', 'stopped_after_step'].includes(stopped.reason), true);
  assert.equal(stopped.active, false);

  // 8) 单独覆盖沟通前输入、弹窗、错误详情、未知结果以及下一轮去重。
  async function scenario(query, mode = 'auto') {
    const before = (await getStorage(panel)).runState.startedAt;
    await panel.locator('.tab[data-tab="filters"]').click();
    await panel.fill('#searchKeywords', query);
    await panel.locator('.tab[data-tab="settings"]').click();
    await panel.selectOption('#greetingMode', mode);
    await panel.fill('#maxScrollAttempts', '1');
    await panel.click('#startBtn');
    const result = await waitForRunFinish(panel, before, false, 25000);
    log(query, result.reason, result.counts);
    return result;
  }
  assert.equal((await scenario('ai', 'strict')).counts.applied, 1);
  const batch = await scenario('batch');
  assert.equal(batch.counts.skipped, 50);
  const skips = batch.logs.filter(row => row.level === 'skip');
  assert.equal(skips.length, 50);
  log('50 excluded cards, first to last skip (ms)', String(skips.at(-1).t - skips[0].t));
  assert.equal((await scenario('strict', 'strict')).counts.applied, 1);
  assert.equal((await scenario('dialog', 'strict')).counts.skipped, 1);
  assert.equal((await scenario('dialog')).counts.applied, 1);
  assert.equal((await scenario('stale')).counts.failed, 1);
  assert.equal((await scenario('draft')).reason, 'manual_attention');
  assert.equal((await scenario('ambiguous')).reason, 'resume_not_found');
  assert.equal((await scenario('timeout')).reason, 'unconfirmed');
  assert.ok((await getStorage(panel)).history.daily[today].reservations.includes('id:timeout'));
  assert.equal((await scenario('timeout')).counts.skipped, 1);
  assert.equal((await getStorage(panel)).history.daily[today].reservations.filter(x=>x==='id:timeout').length,1);
  mockLog = await readMockLog(context);
  assert.equal(mockLog.filter(e => e.type === 'apply-click' && e.jobId === 'timeout').length, 1);
  assert.equal(mockLog.some(e => e.type === 'apply-click' && ['stale', 'draft'].includes(e.jobId)), false);
  assert.equal(mockLog.some(e => e.type === 'resume-selected' && e.jobId === 'ambiguous'), false);
  assert.match(mockLog.find(e => e.type === 'greeting' && e.jobId === 'ai').text, /DeepSeek V4 Pro/);
  assert.equal(mockLog.some(e => e.jobId?.startsWith('excluded-')), false);
  for (const id of ['strict', 'dialog']) {
    const messages = mockLog.filter(e => e.type === 'greeting' && e.jobId === id);
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /OCCT/);
    if (id === 'strict') assert.ok(messages[0].text.length <= 85);
    else assert.match(messages[0].text, /演示视频/);
  }

  // 9) 数据工具：重置今日统计、清空历史与去重。
  await panel.locator('.tab[data-tab="settings"]').click();
  const reset = await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'RESET_TODAY' }));
  assert.equal(reset.ok, true);
  stored = await getStorage(panel);
  assert.equal(stored.history.daily[today].applied, 0);
  assert.equal(Object.keys(stored.history.seen).length > 0, true, '重置今日统计不应清除去重名单');
  const cleared = await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' }));
  assert.equal(cleared.ok, true);
  stored = await getStorage(panel);
  assert.deepEqual(stored.history, { daily: {}, records: [], seen: {} });

  assert.deepEqual(pageErrors, [], `页面出现未捕获错误：${pageErrors.join('\n')}`);

  await context.close();
  if (process.env.E2E_KEEP_PROFILE !== '1') {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
  log('E2E PASS');
}

async function readMockLog(context) {
  const page = await context.newPage();
  try {
    await page.goto('https://www.zhipin.com/web/geek/jobs?query=__peek__', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(150);
    const raw = await page.evaluate(() => localStorage.getItem('mockBossLog') || '[]');
    return JSON.parse(raw);
  } finally {
    await page.close();
  }
}

main().catch(async (error) => {
  console.error('E2E FAILED:', error && error.stack ? error.stack : error);
  console.error('Recent logs:', logs.slice(-20).join('\n'));
  if (globalThis.__e2eContext) {
    await globalThis.__e2eContext.close().catch(() => {});
  }
  process.exit(1);
});

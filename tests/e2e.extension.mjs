import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../extension/lib/shared.js');
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const EXTENSION_PATH = path.join(ROOT, 'extension');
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

async function main() {
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: EDGE,
    headless: process.env.E2E_HEADED === '1' ? false : true,
    channel: undefined,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2',
      '--window-size=1280,900',
    ],
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });

  globalThis.__e2eContext = context;
  const pageErrors = [];
  context.on('page', (page) => {
    page.on('pageerror', (error) => pageErrors.push(`${page.url()} :: ${error.message}`));
  });

  await context.route('https://www.zhipin.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/web/geek/jobs' || url.pathname === '/web/geek/job') {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE_HTML });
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

  // 1) 通过真实面板填写筛选条件，触发自动保存。
  await panel.fill('#searchKeywords', 'CAD, 机械');
  await panel.fill('#districts', '西湖区');
  await panel.fill('#excludeDistricts', '萧山区');
  await panel.fill('#tagsExclude', '销售, 客服');
  await panel.fill('#contentExclude', '电话销售, 保险');
  await panel.fill('#resumeRules [data-role="resume-tags"]', 'CAD, 制图');
  await panel.fill('#resumeRules [data-role="resume-name"]', 'CAD方向简历');
  await panel.locator('.tab[data-tab="settings"]').click();
  await panel.fill('#dryRunMax', '20');
  await panel.fill('#minSeconds', '1');
  await panel.fill('#maxSeconds', '2');
  await panel.fill('#maxScrollAttempts', '2');
  await panel.waitForFunction(() => document.getElementById('saveStatus').textContent.includes('已自动保存'), null, { timeout: 8000 });
  let stored = await getStorage(panel);
  assert.equal(stored.config.search.keywords.includes('CAD'), true);
  assert.equal(stored.config.filters.tags.exclude.includes('销售'), true);
  assert.equal(stored.config.filters.location.excludeDistricts.includes('萧山区'), true);
  assert.equal(stored.config.filters.resume.rules[0].resumeName, 'CAD方向简历');
  assert.equal(stored.config.filters.tags.include.length, 0);
  assert.equal(stored.config.filters.content.include.length, 0);
  assert.match(await panel.locator('#saveStatus').innerText(), /已自动保存/);
  await setHiddenDelays(panel);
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
  if (!(await panel.isChecked('#enabled'))) await panel.locator('label.switch').click();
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
  if (await panel.isChecked('#enabled')) await panel.locator('label.switch').click();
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
  await earlyPage.waitForTimeout(650);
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
  assert.equal((await scenario('timeout')).counts.skipped, 1);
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

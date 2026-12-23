'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/lib/shared.js');

function baseConfig(overrides) {
  return S.normalizeConfig({
    search: { city: '杭州', cityCode: '101210100', keywords: ['CAD'] },
    filters: {
      tags: { include: ['CAD'], exclude: ['销售'], mode: 'any' },
      content: { include: ['制图'], exclude: ['电话销售'], mode: 'any' },
      location: { districts: ['西湖区'], excludeDistricts: ['萧山区'], addressInclude: [], addressExclude: [] },
      resume: {
        rules: [{ tags: ['CAD'], resumeName: 'CAD方向简历' }],
        fallbackResumeName: '默认简历',
        requireMatch: true,
      },
      skipHeadhunter: true,
      activeWithinDays: 14,
    },
    ...(overrides || {}),
  });
}

function baseJob(overrides) {
  return {
    jobId: 'job-001',
    title: 'CAD机械制图工程师',
    company: '杭州某某机械有限公司',
    salary: '8-12K',
    area: '杭州·西湖区·三墩',
    address: '杭州市西湖区文三路100号',
    tags: ['CAD', 'SolidWorks', '五险一金'],
    content: '负责机械制图、三维建模，熟练使用 AutoCAD 和 SolidWorks。',
    activeText: '今日活跃',
    rawText: 'CAD机械制图工程师 8-12K 杭州·西湖区·三墩 杭州某某机械有限公司',
    isHeadhunter: false,
    alreadyContacted: false,
    href: 'https://www.zhipin.com/job_detail/job-001.html',
    ...(overrides || {}),
  };
}

test('默认配置完整且城市与编码匹配', () => {
  const cfg = S.normalizeConfig(null);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.schedule.time, '09:30');
  assert.equal(cfg.search.city, '杭州');
  assert.equal(cfg.search.cityCode, '101210100');
  assert.equal(cfg.limits.dailyMax, 150);
  assert.equal(cfg.filters.resume.requireMatch, true);
  assert.equal(cfg.delays.minSeconds <= cfg.delays.maxSeconds, true);
  assert.equal(S.CITY_MAP['深圳'], '101280600');
  assert.equal(S.CITY_MAP['广州'], '101280100');
  assert.equal(S.CITY_MAP['全国'], '100010000');
});

test('关键词解析支持中英文分隔符并去重', () => {
  assert.deepEqual(S.parseKeywords('CAD, 机械制图；制图\nSolidWorks | cad'), ['CAD', '机械制图', '制图', 'SolidWorks']);
  assert.deepEqual(S.parseKeywords(['CAD，制图', '三维 建模']), ['CAD', '制图', '三维', '建模']);
  assert.deepEqual(S.parseKeywords('   '), []);
});

test('配置归一化处理边界值并保留合法自定义项', () => {
  const cfg = S.normalizeConfig({
    enabled: true,
    schedule: { time: '7:05' },
    search: { city: '温州', cityCode: '101210300', keywords: 'CAD, 制图' },
    filters: {
      tags: { include: 'CAD', exclude: '销售', mode: 'all' },
      content: { include: ['制图'], mode: 'weird' },
      resume: {
        rules: [{ tags: 'CAD', resumeName: ' CAD简历 ' }, { tags: [], resumeName: '' }],
        fallbackResumeName: ' 兜底 ',
        requireMatch: false,
      },
      activeWithinDays: -3,
    },
    limits: { dailyMax: 0, dryRunMax: 999, consecutiveFailures: 0, maxScrollAttempts: 999 },
    delays: { minSeconds: 20, maxSeconds: 5 },
  });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.schedule.time, '07:05');
  assert.equal(cfg.search.city, '温州');
  assert.equal(cfg.search.cityCode, '101210300');
  assert.equal(cfg.filters.tags.mode, 'all');
  assert.equal(cfg.filters.content.mode, 'any');
  assert.equal(cfg.filters.resume.rules[0].resumeName, 'CAD简历');
  assert.equal(cfg.filters.resume.fallbackResumeName, '兜底');
  assert.equal(cfg.filters.resume.requireMatch, false);
  assert.equal(cfg.filters.activeWithinDays, 0);
  assert.equal(cfg.limits.dailyMax, 150);
  assert.equal(S.normalizeConfig({ limits: { dailyMax: 400 } }).limits.dailyMax, 150);
  assert.equal(S.normalizeConfig({ limits: { dailyMax: 90 } }).limits.dailyMax, 90);
  assert.equal(cfg.limits.dryRunMax, 200);
  assert.equal(cfg.limits.consecutiveFailures, 1);
  assert.equal(cfg.limits.maxScrollAttempts, 10);
  assert.equal(cfg.delays.minSeconds, 20);
  assert.equal(cfg.delays.maxSeconds, 20);
});

test('搜索关键词与 URL 生成', () => {
  const explicit = baseConfig({ search: { city: '杭州', keywords: ['机械设计', '制图'] } });
  assert.deepEqual(S.deriveSearchKeywords(explicit), ['机械设计', '制图']);
  const url = S.buildSearchUrl(explicit, '机械设计');
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://www.zhipin.com');
  assert.equal(parsed.pathname, '/web/geek/jobs');
  assert.equal(parsed.searchParams.get('query'), '机械设计');
  assert.equal(parsed.searchParams.get('city'), '101210100');
  const tokenUrl = S.appendRunToken(url, 'run-123');
  assert.equal(new URL(tokenUrl).searchParams.get('bossRun'), 'run-123');
  assert.equal(S.urlMatchesJobQuery(tokenUrl, url), true);
  const otherQuery = new URL(url);
  otherQuery.searchParams.set('query', '其他');
  assert.equal(S.urlMatchesJobQuery(otherQuery.href, url), false);

  const derived = S.normalizeConfig({
    search: { city: '杭州', cityCode: '101210100', keywords: [] },
    filters: {
      resume: { rules: [{ tags: ['CAD', '机械制图'], resumeName: 'A' }] },
      tags: { include: ['CAD', '制图员'] },
      content: { include: ['三维建模', '机械制图'] },
    },
  });
  assert.deepEqual(S.deriveSearchKeywords(derived), ['CAD', '机械制图', '制图员', '三维建模']);
  assert.equal(S.buildQueue(derived).queries.length, 4);
});

test('多城市队列按城市与关键词组合生成', () => {
  const cfg = S.normalizeConfig({
    search: {
      city: '杭州',
      cityCode: '101210100',
      cities: [
        { city: '杭州', cityCode: '101210100' },
        { city: '苏州', cityCode: '101190400' },
        { city: '上海', cityCode: '101020100' },
        { city: '苏州', cityCode: '101190400' },
      ],
      keywords: ['Qt开发', 'CAD二次开发'],
    },
  });
  assert.deepEqual(cfg.search.cities.map((c) => c.city), ['杭州', '苏州', '上海']);
  const queue = S.buildQueue(cfg);
  assert.equal(queue.queries.length, 6);
  assert.deepEqual(queue.queries.map((q) => `${q.city}|${q.keyword}`), [
    '杭州|Qt开发', '苏州|Qt开发', '上海|Qt开发',
    '杭州|CAD二次开发', '苏州|CAD二次开发', '上海|CAD二次开发',
  ]);
  assert.equal(new URL(queue.queries[2].url).searchParams.get('city'), '101020100');
  assert.equal(queue.queries[2].label, '上海 · Qt开发');
  assert.equal(S.validateConfigForRun(cfg).ok, true);
  const bad = S.normalizeConfig({
    search: { city: '杭州', cityCode: '101210100', cities: [{ city: '温州', cityCode: '' }], keywords: ['Qt'] },
  });
  assert.equal(S.validateConfigForRun(bad).ok, false);
  assert.match(S.validateConfigForRun(bad).message, /温州/);
});

test('运行前校验拦截缺少关键词与无效城市编码', () => {
  const empty = S.normalizeConfig({ search: { city: '杭州', cityCode: '101210100', keywords: [] } });
  assert.equal(S.validateConfigForRun(empty).ok, false);
  assert.match(S.validateConfigForRun(empty).message, /搜索关键词/);
  const badCity = S.normalizeConfig({
    search: { city: '温州', cityCode: 'abc', keywords: ['CAD'] },
  });
  assert.equal(S.validateConfigForRun(badCity).ok, false);
  assert.match(S.validateConfigForRun(badCity).message, /城市/);
  assert.equal(S.validateConfigForRun(baseConfig()).ok, true);
});

test('matchList 支持任一、全部与空规则', () => {
  assert.deepEqual(S.matchList('CAD 和 SolidWorks', [], 'any'), { enabled: false, pass: true, hits: [], missing: [] });
  assert.equal(S.matchList('CAD 和 SolidWorks', ['CAD', 'SolidWorks'], 'any').pass, true);
  assert.equal(S.matchList('CAD 和 SolidWorks', ['CAD', 'UG'], 'all').pass, false);
  assert.deepEqual(S.matchList('CAD 和 SolidWorks', ['cad', 'UG'], 'all').missing, ['UG']);
  assert.equal(S.matchList('ＣＡＤ制图', ['cad'], 'any').pass, true);
});

test('活跃时间解析覆盖常见文案', () => {
  assert.equal(S.parseActiveDays('今日活跃'), 0);
  assert.equal(S.parseActiveDays('刚刚活跃'), 0);
  assert.equal(S.parseActiveDays('3天前活跃'), 3);
  assert.equal(S.parseActiveDays('2周前活跃'), 14);
  assert.equal(S.parseActiveDays('1个月前活跃'), 30);
  assert.equal(S.parseActiveDays('本月活跃'), 15);
  assert.equal(S.parseActiveDays('1年多前活跃'), 365);
  assert.equal(S.parseActiveDays(''), null);
  assert.equal(S.parseActiveDays('活跃'), null);
});

test('evaluateJob 通过标签、内容、地址与简历标签', () => {
  const cfg = baseConfig();
  const result = S.evaluateJob(baseJob(), cfg);
  assert.equal(result.pass, true, result.reasons.join('；'));
  assert.equal(result.profile.resumeName, 'CAD方向简历');
  assert.deepEqual(result.profile.matchedTags, ['CAD']);
  assert.deepEqual(result.matchedTags, ['CAD']);
  assert.deepEqual(result.matchedContent, ['制图']);
  assert.equal(result.resumeMatched, true);
});

test('evaluateJob 逐项拒绝不合规职位', () => {
  const cfg = baseConfig();
  assert.match(S.evaluateJob(baseJob({ area: '杭州·萧山区·北干', address: '萧山区金城路' }), cfg).reasons[0], /地址命中排除项/);
  assert.match(S.evaluateJob(baseJob({ area: '杭州·滨江区·长河', address: '滨江区网商路' }), cfg).reasons.join(), /地址未包含所选区域/);
  assert.match(S.evaluateJob(baseJob({ title: '电话销售', tags: ['销售'], content: '销售岗位' }), cfg).reasons.join(), /排除/);
  assert.match(S.evaluateJob(baseJob({ title: 'CAD机械工程师', content: '负责公司行政事务。' }), cfg).reasons.join(), /岗位内容未命中/);
  assert.match(S.evaluateJob(baseJob({ title: '机械工程师', tags: ['SolidWorks'], content: '负责三维建模。' }), cfg).reasons.join(), /岗位标签|简历标签/);
  assert.match(S.evaluateJob(baseJob({ title: '机械工程师', tags: ['SolidWorks'], content: '负责三维建模。', isHeadhunter: true }), cfg).reasons.join(), /猎头/);
  assert.match(S.evaluateJob(baseJob({ activeText: '1个月前活跃' }), cfg).reasons.join(), /活跃时间/);
  assert.match(S.evaluateJob(baseJob({ alreadyContacted: true }), cfg).reasons.join(), /已沟通/);
  assert.equal(S.evaluateJob(baseJob({ activeText: '' }), cfg).pass, true);
  const noActiveLimit = baseConfig({ filters: { ...cfg.filters, activeWithinDays: 0 } });
  assert.equal(S.evaluateJob(baseJob({ activeText: '1年前活跃' }), noActiveLimit).pass, true);
});

test('岗位内容全部命中和简历规则优先匹配命中更多标签的方案', () => {
  const cfg = S.normalizeConfig({
    search: { city: '杭州', cityCode: '101210100', keywords: ['机械'] },
    filters: {
      tags: { include: ['机械'], mode: 'any' },
      content: { include: ['制图', '三维建模'], mode: 'all' },
      location: {},
      resume: {
        rules: [
          { tags: ['CAD'], resumeName: 'CAD简历' },
          { tags: ['SolidWorks', '机械'], resumeName: '机械制图简历' },
        ],
        fallbackResumeName: '兜底简历',
        requireMatch: true,
      },
      skipHeadhunter: true,
      activeWithinDays: 14,
    },
  });
  const result = S.evaluateJob(baseJob(), cfg);
  assert.equal(result.pass, true, result.reasons.join('；'));
  assert.equal(result.profile.resumeName, '机械制图简历');
  assert.deepEqual(result.profile.matchedTags, ['SolidWorks', '机械']);
  const missingContent = S.evaluateJob(baseJob({ content: '负责机械制图。' }), cfg);
  assert.equal(missingContent.pass, false);
  assert.match(missingContent.reasons.join(), /岗位内容缺少/);
  const noResume = S.evaluateJob(baseJob({ title: '制图工程师', tags: ['制图'], content: '负责制图和三维建模。' }), cfg);
  assert.equal(noResume.pass, false);
  assert.match(noResume.reasons.join(), /简历标签/);
});

test('requireMatch=false 时未命中简历标签使用兜底简历', () => {
  const raw = baseConfig();
  const cfg = S.normalizeConfig({
    ...raw,
    filters: {
      ...raw.filters,
      resume: {
        rules: [{ tags: ['新媒体'], resumeName: '新媒体简历' }],
        fallbackResumeName: '默认简历',
        requireMatch: false,
      },
    },
  });
  const result = S.evaluateJob(baseJob(), cfg);
  assert.equal(result.pass, true, result.reasons.join('；'));
  assert.equal(result.profile.resumeName, '默认简历');
  assert.equal(result.resumeMatched, false);
});

test('打开职位前的预过滤只做安全跳过', () => {
  const cfg = baseConfig();
  const job = baseJob();
  const key = S.jobKey(job);
  assert.equal(S.getPrefilterReject({ ...job, content: '', address: '' }, cfg, {}), '');
  assert.match(S.getPrefilterReject({ ...job, content: '', address: '' }, cfg, { [key]: { status: 'applied' } }), /去重/);
  assert.match(S.getPrefilterReject({ ...job, area: '杭州·萧山区·北干', address: '' }, cfg, {}), /排除项/);
  assert.match(S.getPrefilterReject({ ...job, area: '杭州·滨江区·长河', address: '' }, cfg, {}), /所选区域/);
  assert.match(S.getPrefilterReject({ ...job, title: '销售顾问', rawText: '销售顾问 销售 8K', tags: ['销售'] }, cfg, {}), /排除词/);
  assert.match(S.getPrefilterReject({ ...job, isHeadhunter: true }, cfg, {}), /猎头/);
  assert.match(S.getPrefilterReject({ ...job, alreadyContacted: true }, cfg, {}), /已沟通/);
});

test('jobKey 优先使用职位 ID，否则稳定哈希', () => {
  assert.equal(S.jobKey({ jobId: 'abc-123', title: 'A' }), 'id:abc-123');
  const a = S.jobKey({ title: 'CAD工程师', company: '甲公司', area: '杭州', salary: '8K' });
  const b = S.jobKey({ title: 'CAD工程师', company: '甲公司', area: '杭州', salary: '8K' });
  const c = S.jobKey({ title: 'CAD工程师', company: '乙公司', area: '杭州', salary: '8K' });
  assert.match(a, /^h:/);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('nextOccurrence 计算今天或明天的本地时间', () => {
  const before = new Date(2026, 11, 22, 8, 0, 0);
  const dueToday = S.nextOccurrence('09:30', before);
  assert.equal(dueToday.getFullYear(), 2026);
  assert.equal(dueToday.getMonth(), 11);
  assert.equal(dueToday.getDate(), 22);
  assert.equal(dueToday.getHours(), 9);
  assert.equal(dueToday.getMinutes(), 30);
  const atExact = S.nextOccurrence('09:30', new Date(2026, 11, 22, 9, 30, 0));
  assert.equal(atExact.getDate(), 23);
  assert.equal(atExact.getHours(), 9);
  assert.equal(atExact.getMinutes(), 30);
  const after = S.nextOccurrence('09:30', new Date(2026, 11, 22, 15, 0, 0));
  assert.equal(after.getDate(), 23);
});

test('历史统计、去重名单、记录与清理', () => {
  const h = S.normalizeHistory(null);
  S.incrementDaily(h, '2026-12-22', 'applied');
  S.incrementDaily(h, '2026-12-22', 'skipped', 2);
  S.markSeen(h, 'id:1', 'applied', 1000, { title: 'A', company: 'B' });
  S.addRecord(h, { at: 1000, title: 'A' });
  assert.equal(h.daily['2026-12-22'].applied, 1);
  assert.equal(h.daily['2026-12-22'].skipped, 2);
  assert.equal(h.seen['id:1'].status, 'applied');
  S.pruneHistory(h, 1000 + 31 * 24 * 60 * 60 * 1000);
  assert.equal(h.seen['id:1'], undefined);
  S.resetToday(h, '2026-12-22');
  assert.equal(h.daily['2026-12-22'].applied, 0);
  const cleared = S.clearHistory();
  assert.deepEqual(cleared, { daily: {}, records: [], seen: {} });
});

test('运行状态归一化与摘要', () => {
  const run = S.normalizeRunState({
    active: true,
    counts: { scanned: '10', matched: 4, applied: 3, skipped: 6, failed: -2 },
    queue: [{ keyword: 'CAD', url: 'u' }],
    logs: [{ t: 1, level: 'info', text: 'ok' }],
  });
  assert.equal(run.counts.scanned, 10);
  assert.equal(run.counts.failed, 0);
  assert.equal(run.queue.length, 1);
  assert.match(S.summarizeRun(run), /扫描 10/);
  assert.match(S.summarizeRun({ ...run, dryRun: true }), /试运行/);
  assert.equal(S.isBossJobUrl('https://www.zhipin.com/web/geek/jobs?query=CAD'), true);
  assert.equal(S.isBossJobUrl('https://www.zhipin.com/web/geek/job-recommend'), false);
  assert.equal(S.isBossJobUrl('https://evil.example/web/geek/jobs'), false);
});

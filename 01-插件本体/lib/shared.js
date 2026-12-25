/*
 * BOSS 自动投递助手 — 共享规则内核
 * 同时运行在扩展页面、Service Worker、内容脚本与 Node 测试中，不依赖任何第三方库。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.BossShared = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEYS = Object.freeze({
    config: 'config',
    runState: 'runState',
    history: 'history',
    scheduleState: 'scheduleState',
    platformLimitDay: 'platformLimitDay',
    meta: 'meta',
  });

  const MAX_LOGS = 140;
  const MAX_RECORDS = 1500;
  const MAX_SEEN = 5000;
  const SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  // 常用城市代码。城市不在列表中时可在面板里直接填写 BOSS 城市编码。
  const CITIES = Object.freeze([
    { name: '全国', code: '100010000' },
    { name: '杭州', code: '101210100' },
    { name: '北京', code: '101010100' },
    { name: '上海', code: '101020100' },
    { name: '广州', code: '101280100' },
    { name: '深圳', code: '101280600' },
    { name: '成都', code: '101270100' },
    { name: '南京', code: '101190100' },
    { name: '武汉', code: '101200100' },
    { name: '西安', code: '101110100' },
    { name: '苏州', code: '101190400' },
    { name: '天津', code: '101030100' },
    { name: '重庆', code: '101040100' },
    { name: '长沙', code: '101250100' },
    { name: '郑州', code: '101180100' },
    { name: '东莞', code: '101281600' },
    { name: '青岛', code: '101120200' },
    { name: '合肥', code: '101220100' },
    { name: '佛山', code: '101280800' },
    { name: '宁波', code: '101210400' },
    { name: '厦门', code: '101230200' },
    { name: '大连', code: '101070200' },
    { name: '福州', code: '101230100' },
    { name: '济南', code: '101120100' },
    { name: '珠海', code: '101280700' },
    { name: '无锡', code: '101190200' },
    { name: '昆明', code: '101290100' },
    { name: '哈尔滨', code: '101050100' },
    { name: '沈阳', code: '101070100' },
    { name: '长春', code: '101060100' },
    { name: '石家庄', code: '101090100' },
    { name: '太原', code: '101100100' },
    { name: '南宁', code: '101300100' },
    { name: '贵阳', code: '101260100' },
    { name: '兰州', code: '101160100' },
    { name: '海口', code: '101310100' },
  ]);

  const CITY_MAP = Object.fromEntries(CITIES.map((c) => [c.name, c.code]));
  const TAG_SUGGESTIONS = Object.freeze([
    'CAD', '机械设计', '机械制图', '三维建模', 'SolidWorks', 'AutoCAD', 'UG', 'Creo',
    '制图员', '工艺工程师', '结构工程师', '新媒体运营', '内容运营', '剪辑', '测试工程师',
    '前端', 'Java', '产品经理', '销售', '客服', '保险', '电话销售', '猎头',
  ]);

  const profiles = typeof module !== 'undefined' && module.exports ? require('./profiles.js') : globalThis.BossProfiles;
  function unrelatedSearchHit(job, keyword) {
    const title = norm(job.title);
    if (norm(keyword) === 'qt' && /招聘专员|招聘顾问|网约车司机/.test(title)) {
      return '职位名中的 QT 与开发岗位无关';
    }
    if (norm(keyword) !== 'cpp') return '';
    const source = [job.title, ...(job.tags || []), job.content].join(' ').normalize('NFKC');
    if (/制剂生产|发酵工程|应用商店投放|能源运维主管/.test(title) &&
        !/c\+\+|\bqt[456]?\b|软件开发|cpp\s*(?:开发|编程|语言|工程师)/i.test(source)) {
      return '该行业的 CPP 缩写缺少 C++ 开发依据';
    }
    return '';
  }

  const chooseGreeting = profiles.choose;

  // 只保存称呼的本地匹配值，不把招聘者姓名写入日志或投递记录。
  function contactKey(value) {
    const text = String(value || '').normalize('NFKC');
    const names = new Set([...text.matchAll(/(?:^|[\s·|])([\u3400-\u9fff]{1,3}(?:女士|先生|老师))(?=$|[\s·|]|刚刚|今日|在线|活跃|本周|本月|\d)/gu)].map(m => m[1]));
    return names.size === 1 ? fnv1a([...names][0]) : '';
  }

  // 仅用于招聘方姓名节点。全名必须独立出现，不能从职位介绍或公司名称中截取。
  function displayContactKey(value) {
    const text = cleanText(value).normalize('NFKC');
    if (/^(?:刚刚|今日|今天|本周|本月|本年)?活跃$/.test(text)) return '';
    const match = text.match(/^([\u3400-\u9fff]{2,5}?)(?:\s*(?:在线|活跃|刚刚活跃|今天活跃|今日活跃|本周活跃|本月活跃|\d+(?:分钟|小时|天|周|月)(?:前|内)活跃))?$/u);
    if (!match || /^(在线|活跃|今天活跃|今日活跃|本周活跃|本月活跃|刚刚活跃|招聘者|人事经理|人事专员|招聘专员|招聘经理)$/.test(match[1])) return '';
    return contactKey(match[1]) || 'name-' + fnv1a(match[1]);
  }

  function sameContact(text, key) {
    return Boolean(key) && (key.startsWith('name-') ? displayContactKey(text) : contactKey(text)) === key;
  }

  const DEFAULT_CONFIG = Object.freeze({
    quickTarget: 5,
    degrees: ['本科', '大专'],
    quickMode: true,
    autoFollow: false,
    greeting: { mode: 'auto', includeClosing: true },
    version: 1,
    enabled: false,
    schedule: { time: '09:30' },
    search: { city: '杭州', cityCode: '101210100', keywords: [], cities: [] },
    filters: {
      tags: { include: [], exclude: [], mode: 'any' },
      content: { include: [], exclude: [], mode: 'any' },
      location: { districts: [], excludeDistricts: [], addressInclude: [], addressExclude: [] },
      resume: {
        rules: [{ tags: [], resumeName: '' }],
        fallbackResumeName: '',
        requireMatch: true,
        useNewest: false,
      },
      skipHeadhunter: true,
      activeWithinDays: 14,
    },
    limits: { dailyMax: 150, dryRunMax: 20, consecutiveFailures: 3, maxScrollAttempts: 3 },
    delays: { minSeconds: 4, maxSeconds: 9, pageSeconds: 3, detailSeconds: 6 },
  });

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function norm(value) {
    return String(value == null ? '' : value)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, '');
  }

  function cleanText(value) {
    return String(value == null ? '' : value)
      .replace(/[\uE000-\uF8FF]/g, '□')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseKeywords(input) {
    const parts = Array.isArray(input) ? input : [input];
    const out = [];
    const seen = new Set();
    for (const part of parts) {
      if (part == null) continue;
      for (const token of String(part).split(/[\s,，、;；|]+/)) {
        const value = token.trim();
        if (!value) continue;
        const key = norm(value);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(value);
      }
    }
    return out;
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function normalizeTime(value, fallback) {
    const fb = fallback || '09:30';
    const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fb;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return fb;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  function normalizeDelay(delay) {
    const d = isObject(delay) ? delay : {};
    const minSeconds = clampInt(d.minSeconds, 1, 120, 4);
    const maxSeconds = clampInt(d.maxSeconds, minSeconds, 300, Math.max(minSeconds, 9));
    return {
      minSeconds,
      maxSeconds,
      pageSeconds: clampInt(d.pageSeconds, 1, 30, 3),
      detailSeconds: clampInt(d.detailSeconds, 1, 30, 6),
    };
  }

  function normalizeConfig(input) {
    const src = isObject(input) ? input : {};
    const rawSearch = isObject(src.search) ? src.search : {};
    const city = String(rawSearch.city || '').trim() || DEFAULT_CONFIG.search.city;
    let cityCode = String(rawSearch.cityCode || '').trim();
    if (!cityCode) cityCode = CITY_MAP[city] || '';
    if (city === '全国' && !rawSearch.cityCode) cityCode = CITY_MAP['全国'];

    // 支持一次投递多个城市：主城市在前，其余为同一轮任务中的其它城市。
    const cities = [];
    const seenCityKeys = new Set();
    const addCity = (name, code) => {
      const cityName = String(name || '').trim();
      let cityCodeValue = String(code || '').trim();
      if (!cityCodeValue) cityCodeValue = CITY_MAP[cityName] || '';
      if (!cityName && !cityCodeValue) return;
      const key = `${norm(cityName)}|${cityCodeValue}`;
      if (seenCityKeys.has(key)) return;
      seenCityKeys.add(key);
      cities.push({ city: cityName || cityCodeValue, cityCode: cityCodeValue });
    };
    if (/^\d{6,12}$/.test(cityCode)) addCity(city, cityCode);
    if (Array.isArray(rawSearch.cities)) {
      for (const item of rawSearch.cities.slice(0, 20)) {
        if (isObject(item)) addCity(item.city || item.name, item.cityCode || item.code);
        else addCity(item, '');
      }
    }
    if (!cities.length) cities.push({ city, cityCode });

    const rawFilters = isObject(src.filters) ? src.filters : {};
    const rawTags = isObject(rawFilters.tags) ? rawFilters.tags : {};
    const rawContent = isObject(rawFilters.content) ? rawFilters.content : {};
    const rawLocation = isObject(rawFilters.location) ? rawFilters.location : {};
    const rawResume = isObject(rawFilters.resume) ? rawFilters.resume : {};
    const rawLimits = isObject(src.limits) ? src.limits : {};
    const rawSchedule = isObject(src.schedule) ? src.schedule : {};

    let rules = Array.isArray(rawResume.rules) ? rawResume.rules.slice(0, 8) : [];
    rules = rules.map((rule) => ({
      tags: parseKeywords(isObject(rule) ? rule.tags : []),
      resumeName: String(isObject(rule) ? rule.resumeName || '' : '').trim(),
    }));
    if (!rules.length) rules = [{ tags: [], resumeName: '' }];

    // 旧设置 0 表示无本地上限，迁移为用户指定的单日总额度，保留更低的自定值。
    const dailyMax = clampInt(rawLimits.dailyMax, 0, 150, DEFAULT_CONFIG.limits.dailyMax) || 150;
    const resumeRequireDefault = typeof rawResume.requireMatch === 'boolean' ? rawResume.requireMatch : true;
    const resumeUseNewest = typeof rawResume.useNewest === 'boolean' ? rawResume.useNewest : false;

    return {
      version: 1,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_CONFIG.enabled,
      quickMode: src.quickMode !== false,
      roleBook: profiles.normalize(src.roleBook),
      quickTarget: clampInt(src.quickTarget, 1, 500, 5),
      degrees: Array.isArray(src.degrees) ? ['本科', '大专', '学历不限'].filter(x => src.degrees.includes(x)) : ['本科', '大专'],
      autoFollow: src.autoFollow === true,
      greeting: {
        mode: ['strict', 'preview'].includes(src.greeting?.mode) ? src.greeting.mode : 'auto',
        includeClosing: src.greeting?.includeClosing !== false,
      },
      schedule: { time: normalizeTime(rawSchedule.time, DEFAULT_CONFIG.schedule.time) },
      search: {
        city,
        cityCode,
        keywords: parseKeywords(rawSearch.keywords),
        cities,
      },
      filters: {
        tags: {
          include: parseKeywords(rawTags.include),
          exclude: parseKeywords(rawTags.exclude),
          mode: rawTags.mode === 'all' ? 'all' : 'any',
        },
        content: {
          include: parseKeywords(rawContent.include),
          exclude: parseKeywords(rawContent.exclude),
          mode: rawContent.mode === 'all' ? 'all' : 'any',
        },
        location: {
          districts: parseKeywords(rawLocation.districts),
          excludeDistricts: parseKeywords(rawLocation.excludeDistricts),
          addressInclude: parseKeywords(rawLocation.addressInclude),
          addressExclude: parseKeywords(rawLocation.addressExclude),
        },
        resume: {
          rules,
          fallbackResumeName: String(rawResume.fallbackResumeName || '').trim(),
          requireMatch: resumeRequireDefault,
          useNewest: resumeUseNewest,
        },
        skipHeadhunter: typeof rawFilters.skipHeadhunter === 'boolean' ? rawFilters.skipHeadhunter : true,
        activeWithinDays: clampInt(rawFilters.activeWithinDays, 0, 3650, 14),
      },
      limits: {
        dailyMax,
        dryRunMax: clampInt(rawLimits.dryRunMax, 1, 200, DEFAULT_CONFIG.limits.dryRunMax),
        consecutiveFailures: clampInt(rawLimits.consecutiveFailures, 1, 10, DEFAULT_CONFIG.limits.consecutiveFailures),
        maxScrollAttempts: clampInt(rawLimits.maxScrollAttempts, 1, 10, DEFAULT_CONFIG.limits.maxScrollAttempts),
      },
      delays: normalizeDelay(src.delays),
    };
  }

  function deriveSearchKeywords(config) {
    const cfg = normalizeConfig(config);
    if (cfg.roleBook.selected) {
      return cfg.roleBook.items.find(r => r.id === cfg.roleBook.selected && r.enabled)?.queries.slice() || [];
    }
    if (cfg.search.keywords.length) return cfg.search.keywords.slice();
    const out = [];
    const seen = new Set();
    const push = (list) => {
      for (const kw of list) {
        const key = norm(kw);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(kw);
        if (out.length >= 8) return;
      }
    };
    for (const rule of cfg.filters.resume.rules) push(rule.tags);
    push(cfg.filters.tags.include);
    push(cfg.filters.content.include);
    return out.slice(0, 8);
  }

  function buildSearchUrl(config, keyword, location) {
    const cfg = normalizeConfig(config);
    const loc = isObject(location) ? location : null;
    const code = (loc && (loc.cityCode || loc.code)) || cfg.search.cityCode;
    const url = new URL('https://www.zhipin.com/web/geek/jobs');
    url.searchParams.set('query', String(keyword || '').trim());
    if (code) url.searchParams.set('city', code);
    return url.href;
  }

  function appendRunToken(url, runId) {
    const u = new URL(url);
    if (runId) u.searchParams.set('bossRun', String(runId));
    return u.href;
  }

  function buildQueue(config) {
    const cfg = normalizeConfig(config);
    const keywords = deriveSearchKeywords(cfg);
    const queries = [];
    // 关键词优先：先把最重要的搜索词在全部城市跑一遍，再进入下一个搜索词。
    for (const keyword of keywords) {
      for (const location of cfg.search.cities) {
        queries.push({
          keyword,
          city: location.city,
          cityCode: location.cityCode,
          label: `${location.city} · ${keyword}`,
          url: buildSearchUrl(cfg, keyword, location),
        });
      }
    }
    return {
      keywords,
      cities: cfg.search.cities.map((item) => ({ ...item })),
      queries,
    };
  }

  function validateConfigForRun(input) {
    const cfg = normalizeConfig(input);
    const message = profiles.validate(cfg.roleBook);
    if (message) return { ok:false, message };
    const keywords = deriveSearchKeywords(cfg);
    if (!keywords.length) {
      return {
        ok: false,
        message: '请至少填写一个搜索关键词，或设置岗位标签 / 内容关键词 / 简历标签。',
      };
    }
    const badCity = (cfg.search.cities || []).find((item) => !/^\d{6,12}$/.test(String(item.cityCode || '')));
    if (badCity) {
      return {
        ok: false,
        message: `城市「${badCity.city || '未命名'}」缺少有效的 BOSS 数字城市编码，请检查城市设置。`,
      };
    }
    if (!cfg.search.cities.length) {
      return { ok: false, message: '请选择一个城市，或填写有效的 BOSS 数字城市编码。' };
    }
    return { ok: true, config: cfg, keywords };
  }

  function matchList(text, keywords, mode) {
    const list = parseKeywords(keywords);
    if (!list.length) return { enabled: false, pass: true, hits: [], missing: [] };
    const haystack = norm(text);
    const hits = [];
    const missing = [];
    for (const kw of list) {
      if (haystack.includes(norm(kw))) hits.push(kw);
      else missing.push(kw);
    }
    return {
      enabled: true,
      pass: mode === 'all' ? missing.length === 0 : hits.length > 0,
      hits,
      missing,
    };
  }

  function parseActiveDays(text) {
    const value = cleanText(text);
    if (!value) return null;
    if (/刚刚|在线|今日|今天|当前/.test(value)) return 0;
    if (/本周|这周/.test(value)) return 3;
    if (/本月|这个月/.test(value)) return 15;
    if (/本年|今年|半年/.test(value)) return 180;
    const m = value.match(/(\d+)\s*(分钟|小时|天|日|周|个?月|年)/);
    if (m) {
      const n = Number(m[1]);
      const unit = m[2];
      if (unit === '分钟' || unit === '小时') return 0;
      if (unit === '天' || unit === '日') return n;
      if (unit === '周') return n * 7;
      if (unit === '月' || unit === '个月') return n * 30;
      if (unit === '年') return n * 365;
    }
    if (/周/.test(value)) return 7;
    if (/月/.test(value)) return 30;
    if (/年/.test(value)) return 365;
    return null;
  }

  function pickResumeProfile(job, cfg, text) {
    const resume = cfg.filters.resume;
    const allNames = resume.rules.map((r) => r.resumeName).filter(Boolean);
    const firstResumeName = resume.fallbackResumeName || allNames[0] || '';
    const rulesWithTags = resume.rules
      .map((rule, index) => ({ ...rule, index }))
      .filter((rule) => rule.tags.length > 0);

    if (!rulesWithTags.length) {
      return { matched: false, profile: { resumeName: firstResumeName, ruleIndex: -1, matchedTags: [] } };
    }

    let best = null;
    for (const rule of rulesWithTags) {
      const result = matchList(text, rule.tags, 'any');
      if (result.hits.length && (!best || result.hits.length > best.hits.length)) {
        best = { rule, hits: result.hits };
      }
    }
    if (best) {
      return {
        matched: true,
        profile: {
          resumeName: best.rule.resumeName || firstResumeName,
          ruleIndex: best.rule.index,
          matchedTags: best.hits,
        },
      };
    }
    return {
      matched: false,
      profile: {
        resumeName: firstResumeName,
        ruleIndex: -1,
        matchedTags: [],
      },
    };
  }

  function evaluateJob(jobInput, config) {
    return evaluatePrepared(jobInput,normalizeConfig(config));
  }

  function evaluatePrepared(jobInput,cfg) {
    const job = isObject(jobInput) ? jobInput : {};
    const reasons = [];
    const tags = Array.isArray(job.tags) ? job.tags.map(cleanText).filter(Boolean) : [];
    const title = cleanText(job.title);
    const content = cleanText(job.content || job.description || '');
    const company = cleanText(job.company);
    const area = cleanText(job.area);
    const address = cleanText(job.address);
    const cardText = cleanText(job.cardText || job.rawText || '');

    if (job.alreadyContacted) reasons.push('已沟通 / 继续沟通');
    if (cfg.filters.skipHeadhunter && job.isHeadhunter) reasons.push('猎头岗位');

    const activeDays = parseActiveDays(job.activeText);
    if (cfg.filters.activeWithinDays > 0 && activeDays != null && activeDays > cfg.filters.activeWithinDays) {
      reasons.push(`BOSS 最近活跃时间超过 ${cfg.filters.activeWithinDays} 天（${cleanText(job.activeText)}）`);
    }

    const locationText = [area, address, job.location].filter(Boolean).join(' ');
    const locExcludes = cfg.filters.location.excludeDistricts.concat(cfg.filters.location.addressExclude);
    const locExHit = locExcludes.find((kw) => norm(locationText).includes(norm(kw)));
    if (locExHit) reasons.push(`地址命中排除项「${locExHit}」`);
    if (cfg.filters.location.districts.length) {
      const r = matchList(locationText, cfg.filters.location.districts, 'any');
      if (!r.pass) reasons.push(`地址未包含所选区域/商圈（${cfg.filters.location.districts.join('、')}）`);
    }
    if (cfg.filters.location.addressInclude.length) {
      const r = matchList(locationText, cfg.filters.location.addressInclude, 'any');
      if (!r.pass) reasons.push(`工作地址未包含所选地标/路段（${cfg.filters.location.addressInclude.join('、')}）`);
    }

    const tagText = [title, tags.join(' ')].join(' ');
    const tagsRes = matchList(tagText, cfg.filters.tags.include, cfg.filters.tags.mode);
    if (!tagsRes.pass) {
      reasons.push(cfg.filters.tags.mode === 'all'
        ? `岗位标签缺少「${tagsRes.missing.join('、')}」`
        : `未命中岗位标签（${cfg.filters.tags.include.join('、')}）`);
    }
    const tagExRes = matchList(tagText, cfg.filters.tags.exclude, 'any');
    if (tagExRes.hits.length) reasons.push(`岗位标签命中排除词「${tagExRes.hits.join('、')}」`);

    const contentText = [title, content].join('\n');
    const contentRes = matchList(contentText, cfg.filters.content.include, cfg.filters.content.mode);
    if (!contentRes.pass) {
      reasons.push(cfg.filters.content.mode === 'all'
        ? `岗位内容缺少「${contentRes.missing.join('、')}」`
        : `岗位内容未命中关键词（${cfg.filters.content.include.join('、')}）`);
    }
    const contentExRes = matchList(contentText, cfg.filters.content.exclude, 'any');
    if (contentExRes.hits.length) reasons.push(`岗位内容命中排除词「${contentExRes.hits.join('、')}」`);

    const resumeText = [title, tags.join(' '), content].join('\n');
    const candidate = profiles.choose(job, cfg.greeting.includeClosing, Infinity, cfg.roleBook, job.quick === true);
    if (cfg.roleBook.selected && !candidate) reasons.push('未命中所选岗位方案');
    const resumePick = candidate?.resume ?
      {matched:true, profile:{resumeName:candidate.resume, matchedTags:candidate.hits, ruleIndex:-1}} :
      pickResumeProfile(job, cfg, resumeText);
    const hasResumeTagRules = cfg.filters.resume.rules.some((rule) => rule.tags.length > 0);
    if (hasResumeTagRules && !resumePick.matched && cfg.filters.resume.requireMatch) {
      reasons.push(`未命中任何简历标签（${cfg.filters.resume.rules.flatMap((r) => r.tags).join('、')}）`);
    }

    const mainText = [title, company, tags.join(' '), area, cardText].join(' ');
    const isHeadhunter = Boolean(job.isHeadhunter) || /猎头/.test(mainText);
    if (cfg.filters.skipHeadhunter && isHeadhunter && !reasons.includes('猎头岗位')) {
      reasons.push('猎头岗位');
    }

    return {
      pass: reasons.length === 0,
      reasons,
      profile: resumePick.profile,
      matchedTags: tagsRes.hits,
      matchedContent: contentRes.hits,
      resumeMatched: resumePick.matched,
      greeting: candidate,
    };
  }

  // 卡片未写年限的正式岗保留；明确要求 3 年起步的跳过。
  function cardQualifications(title, labels, cardText = '') {
    const tags = [...new Set(labels.map(cleanText).filter(Boolean))];
    const text = [title, ...tags, cardText].join(' ').normalize('NFKC');
    const range = text.match(/(?:^|[^\d])(([0-9]{1,2}|[一二两三四五六七八九十])\s*年?\s*[-~—–至到]\s*([0-9]{1,2}|[一二两三四五六七八九十])\s*年)/);
    const year = text.match(/(?:^|[^\d])((\d{1,2}|[一二两三四五六七八九十])\s*年\s*(?:及?以上|及?以下|以内|起步|起|\+|经验)?)/);
    const label = text.match(/在校生|实习生?|校招|应届(?:毕业)?生?|经验不限|不限经验|无经验要求|[0-9]+天\s*\/\s*周/);
    const degreePattern = /博士|硕士|研究生|本科|大专|专科|中专|高中|初中|学历不限|不限学历/;
    const education = (tags.join(' ').match(degreePattern) || text.match(degreePattern))?.[0];
    const experience = cleanText(range?.[1] || year?.[1] || label?.[0] || '');
    const number = (range?.[2] || year?.[2] || '').replace('两', '二');
    const minimum = !range && /以下|以内/.test(experience) ? 0 :
      Number(number) || '零一二三四五六七八九十'.indexOf(number);
    const skills = tags.filter(t => !/年|学历|博士|硕士|本科|大专|中专|高中|初中|研究生|专科|经验不限|实习|校招|应届|天\/周|个月|双休|五险|公积金|补贴|团建|节日福利|包吃|包住/.test(t));
    return { experience, education: education === '专科' ? '大专' : education === '不限学历' ? '学历不限' : education || '', skills, senior: minimum >= 3 };
  }

  function quickReject(info, cfg, seen, keyword, prepared = false) {
    if (!cfg.degrees.includes(info.education)) return '学历不符或未注明（' + (info.education || '未知') + '）';
    if (info.senior) return '要求 ' + info.experience;
    return (prepared ? prefilterPrepared : getPrefilterReject)(info, cfg, seen) || unrelatedSearchHit(info, keyword);
  }

  // 用试筛快照锁定本轮可联系的职位。旧版未保存 ID 时，只接受逐行补齐的职位链接。
  function candidatePool(run, previewId, links, queue) {
    if (!run.quick || run.active || run.runId !== previewId) return null;
    const rows = run.dryRun ? run.candidates : run.pool;
    if (!rows?.length || rows.length > 200) return null;
    const urls = String(links || '').split(/\s+/).filter(Boolean);
    if (rows.some(row => !row.jobId) && (urls.length !== rows.length || run.queueIndex !== 0)) return null;
    const pool = [];
    for (const [index, row] of rows.entries()) {
      const jobId = row.jobId || urls[index]?.match(/^https:\/\/www\.zhipin\.com\/job_detail\/([\w~-]+)\.html(?:[?#].*)?$/)?.[1];
      const searchUrl = row.searchUrl || run.queue[0]?.url;
      if (!row.title || !row.company || !jobId || !queue.some(q => q.url === searchUrl) ||
          pool.some(p => p.jobId === jobId)) return null;
      pool.push({ jobId, title: row.title, company: row.company, area: row.area, education: row.education,
        experience: row.experience, skills: row.skills || [], searchUrl });
    }
    return pool;
  }

  function poolMatches(row, info) {
    return row.jobId === info.jobId && ['title', 'company', 'area'].every(k => norm(row[k]) === norm(info[k]));
  }

  function quickConfig(input) {
    const cfg = normalizeConfig(input);
    cfg.filters.content = { include: [], exclude: [], mode: 'any' };
    cfg.filters.activeWithinDays = 0;
    cfg.filters.location.addressInclude = [];
    cfg.filters.location.addressExclude = [];
    cfg.filters.skipHeadhunter = false;
    cfg.greeting.mode = 'auto';
    return cfg;
  }

  function quickGreeting(info, includeClosing, limit, book) {
    return profiles.choose(info, includeClosing, limit, book, true);
  }

  function getPrefilterReject(jobInput, config, seen) {
    return prefilterPrepared(jobInput,normalizeConfig(config),seen);
  }

  function sameSelection(a,b) {
    const key = input => {
      const {roleBook,degrees,greeting,filters,search}=quickConfig(input);
      return JSON.stringify({roleBook,degrees,greeting,filters,search});
    };
    return key(a)===key(b);
  }

  // 整组搜索只规范化一次，岗位评分和话术选择共用同一次结果。
  function createQuickScreen(input, materials=[]) {
    const cfg=quickConfig(input);
    cfg.roleBook.materials=materials;
    return (info,seen,keyword)=>{
      const reason=quickReject(info,cfg,seen,keyword,true);
      if(reason)return {reject:reason};
      if(!info.jobId || !info.company || !info.title)return {reject:'无法核对职位或公司'};
      const evaluation=evaluatePrepared({...info,quick:true},cfg);
      const greeting=evaluation.greeting;
      return {evaluation,greeting,reject:evaluation.reasons[0] || (!greeting?'卡片未匹配交流词或资料冲突':'')};
    };
  }

  function prefilterPrepared(jobInput,cfg,seen) {
    const job = isObject(jobInput) ? jobInput : {};
    if (job.alreadyContacted) return '已沟通 / 继续沟通';
    const key = jobKey(job);
    if (seen?.[key]?.status === 'pending') return '上次沟通结果待核实，避免重复联系';
    if (seen && seen[key]) return '历史已处理（去重）';
    if (cfg.filters.skipHeadhunter && job.isHeadhunter) return '猎头岗位';

    const locationText = [cleanText(job.area), cleanText(job.address)].filter(Boolean).join(' ');
    const locExcludes = cfg.filters.location.excludeDistricts.concat(cfg.filters.location.addressExclude);
    const locExHit = locExcludes.find((kw) => norm(locationText).includes(norm(kw)));
    if (locExHit) return `地址命中排除项「${locExHit}」`;
    if (locationText && cfg.filters.location.districts.length) {
      if (!matchList(locationText, cfg.filters.location.districts, 'any').pass) {
        return `地址未包含所选区域/商圈（${cfg.filters.location.districts.join('、')}）`;
      }
    }

    const cardText = [job.title, job.company, job.rawText, ...(Array.isArray(job.tags) ? job.tags : [])]
      .filter(Boolean)
      .join(' ');
    const tagExHit = matchList(cardText, cfg.filters.tags.exclude, 'any').hits[0];
    if (tagExHit) return `岗位标签命中排除词「${tagExHit}」`;
    const contentExHit = matchList(cardText, cfg.filters.content.exclude, 'any').hits[0];
    if (contentExHit) return `岗位内容命中排除词「${contentExHit}」`;
    return '';
  }

  function fnv1a(text) {
    let hash = 0x811c9dc5;
    const s = String(text || '');
    for (let i = 0; i < s.length; i += 1) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
  }

  function jobKey(jobInput) {
    const job = isObject(jobInput) ? jobInput : {};
    const id = cleanText(job.jobId);
    if (id) return `id:${id}`;
    const value = [job.title, job.company, job.area, job.salary].map(norm).join('|');
    return `h:${fnv1a(value)}`;
  }

  function todayKey(date) {
    const d = date instanceof Date ? date : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function nextOccurrence(timeStr, from) {
    const base = from instanceof Date ? new Date(from.getTime()) : new Date();
    const [h, m] = normalizeTime(timeStr, '09:30').split(':').map(Number);
    const next = new Date(base.getTime());
    next.setHours(h, m, 0, 0);
    if (next.getTime() <= base.getTime()) next.setDate(next.getDate() + 1);
    return next;
  }

  function freshDaily() {
    return { applied: 0, skipped: 0, failed: 0, matched: 0 };
  }

  function parseQuotaNotice(text) {
    const m = norm(text).match(/(?:温馨提示)?您?(?:今天|今日)已与(\d{1,3})位boss沟通[,，]?还剩(\d{1,3})次沟通机会(?:哦)?[!。~]?(?:好|好的|我知道了)?/);
    if (!m) return null;
    const used = Number(m[1]), remaining = Number(m[2]);
    if (used + remaining > 150 || used + remaining === 0) return null;
    return { used, remaining };
  }

  function quotaUsed(daily) {
    return (Number(daily.applied) || 0) + (Number(daily.quotaOffset) || 0) + (daily.reservations?.length || 0);
  }

  // 旧版任务可能在保存预留前中断。显示时只补算，不回写原记录。
  function displayedDay(history, run, today) {
    const daily = { ...(history.daily[today] || freshDaily()) };
    reserveTimeout(run, {daily:{[today]:daily}, seen:history.seen}, today);
    return daily;
  }

  // 平台已明确返回上限时，不用本地成功数推断还可投几份。
  function platformBlocked(day, run, now = new Date()) {
    const today = todayKey(now);
    if (day === today) return true;
    return Boolean(run && !run.active && !run.dryRun && run.reason === 'platform_limit' &&
      run.finishedAt > 0 && todayKey(new Date(run.finishedAt)) === today);
  }

  function interruptedNavigation(run) {
    return run?.reason === 'heartbeat_timeout' && !run.active && !run.dryRun &&
      run.source === 'until_limit' && run.queueIndex > 0 && !!run.queue?.[run.queueIndex] &&
      run.queryOwner?.index === run.queueIndex-1 &&
      run.logs?.at(-2)?.text?.includes('切换搜索「'+run.queue[run.queueIndex].label+'」');
  }

  function reconcileQuota(daily, notice) {
    daily.quotaOffset = Math.max(daily.quotaOffset || 0, 150 - notice.remaining - daily.applied);
    delete daily.reservations;
  }

  // 沟通点击后超时，只预留名额。目标始终由 seen 去重，绝不当作成功记录。
  function reserveTimeout(run, history, today) {
    if (run?.active || run?.dryRun || run?.reason !== 'unconfirmed' ||
        !run.message?.startsWith('点击“立即沟通”后未收到 BOSS 的成功反馈，可能页面较慢或按钮未生效') ||
        todayKey(new Date(run.finishedAt)) !== today) return false;
    const pending = Object.entries(history.seen).filter(([,v]) => v.status === 'pending' &&
      v.at >= run.startedAt && v.at <= run.finishedAt && run.finishedAt - v.at < 60000);
    if (pending.length !== 1) return false;
    const day = ensureDaily(history,today);
    day.reservations = [...new Set([...(day.reservations || []),pending[0][0]])];
    return true;
  }

  function interruptedByReminder(run) {
    return run?.reason === 'unknown_modal' && parseQuotaNotice(run.message)?.remaining > 0;
  }

  function isExperienceNotice(text) {
    return norm(text) === norm('工作经历不匹配 您的工作经历与该岗位要求不匹配，得到回复的概率较低，建议您选择其他职位沟通。 个人中心');
  }

  function interruptedByMismatch(run) {
    if (run?.reason !== 'soft_warning_action_required') return false;
    const notice = run.message?.match(/^BOSS 的匹配度提醒弹窗没有“选择其他职位\/关闭”按钮，已安全停止：(.+) 该职位已标为待核实，不自动重试。$/);
    return !!notice && isExperienceNotice(notice[1]);
  }

  function followActive(record) {
    return !record?.verifiedAt && record?.follow?.initialOnly === true &&
      record.at <= Date.now() && Date.now() - record.at < 600000 &&
      ['queued', 'checking'].includes(record.follow.state);
  }

  function unverifiedRows(history, run) {
    const batch = run?.batchId || run?.runId;
    if (!batch || run.dryRun) return [];
    return (history?.records || []).filter(r => (r.batchId || r.runId) === batch &&
      !r.verifiedAt && r.greetingText && r.follow?.contact && r.follow.state !== 'stopped' &&
      !['手动标记已处理','会话核验：送达','会话核验：已送达','会话核验：已读'].includes(r.greetingStatus));
  }

  function onlyDefaultGreeting(view) {
    return view?.firstContact === true && !!view.initialKey &&
      view.canWrite && !view.match && !view.draft && !view.refused && !view.reply && !view.hasResume;
  }

  function maySupplement(record, view, previous, now = Date.now()) {
    if (!onlyDefaultGreeting(view) || !record.follow || record.verifiedAt || record.supplementedAt ||
        record.follow.state === 'stopped' || record.follow.resumeClaimed) return false;
    if (record.follow.greetingClaimed === false) return record.greetingStatus === '待补发';
    return Boolean(record.greetingStatus === '等待送达回执' && record.follow.state === 'review' &&
      now - record.at >= 10*60000 && previous?.differentDocument && onlyDefaultGreeting(previous.view) &&
      previous.view.initialKey === view.initialKey);
  }

  function canResumeAfterReload(ticket, run, config, now) {
    return Boolean(ticket && run && ticket.runId === run.runId && ticket.batchId === run.batchId &&
      ticket.createdAt <= now && now - ticket.createdAt < 60000 &&
      todayKey(new Date(run.startedAt)) === todayKey(new Date(now)) &&
      !run.active && (run.reason === 'stopped' || interruptedByReminder(run)) && !run.dryRun && run.source === 'until_limit' &&
      JSON.stringify(quickConfig(config)) === JSON.stringify(quickConfig(run.configSnapshot)));
  }

  function followPriority(record) {
    const f = record.follow;
    if (f.greetingClaimed) return 1;
    return f.misses > 1 ? 2 : 0;
  }

  // 聊天页仅提供当前可见状态。发送意图在后台生成，并在点击前写入本机记录。
  function followDecision(record, view) {
    const f = record.follow;
    if (!f || f.state === 'stopped') return {state:f?.state || 'off',note:f?.note || ''};
    if (record.verifiedAt || (view.match && view.receipt)) return {state:'done',note:'首条话术已送达，后续请用手机沟通'};
    if (!followActive(record)) return {state:f.state,note:f.note || ''};
    if (view.refused || view.reply) return {state:'stopped',note:'对方已有回复，交由本人处理'};
    if (view.hasResume || f.resumeClaimed || record.resumeName)
      return {state:'review',note:'已有简历操作，未追加消息'};
    if (view.match || f.greetingClaimed) return {state:'review',note:'话术已存在或已尝试发送，不重复发送'};
    if (view.draft || !view.firstContact || !view.canWrite)
      return {state:'review',note:'无法确认首次招呼或输入框不可用，未补发'};
    return {action:'greeting',state:'checking',note:'正在发送岗位固定话术'};
  }

  function normalizeHistory(input) {
    const src = isObject(input) ? input : {};
    const daily = {};
    if (isObject(src.daily)) {
      for (const [date, data] of Object.entries(src.daily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isObject(data)) continue;
        daily[date] = {
          applied: Math.max(0, Number(data.applied) || 0),
          ...(data.quotaOffset > 0 ? { quotaOffset: Number(data.quotaOffset) } : {}),
          ...(Array.isArray(data.reservations) ? { reservations: [...new Set(data.reservations.filter(x=>typeof x==='string'))] } : {}),
          skipped: Math.max(0, Number(data.skipped) || 0),
          failed: Math.max(0, Number(data.failed) || 0),
          matched: Math.max(0, Number(data.matched) || 0),
        };
      }
    }
    const seen = {};
    if (isObject(src.seen)) {
      for (const [key, data] of Object.entries(src.seen)) {
        if (!isObject(data)) continue;
        seen[key] = {
          status: String(data.status || 'applied'),
          at: Number(data.at) || 0,
          title: cleanText(data.title || '').slice(0, 120),
          company: cleanText(data.company || '').slice(0, 80),
        };
      }
    }
    return {
      daily,
      records: Array.isArray(src.records) ? src.records.filter(isObject).slice(-MAX_RECORDS) : [],
      seen,
    };
  }

  function ensureDaily(history, date) {
    if (!history.daily[date]) history.daily[date] = freshDaily();
    return history.daily[date];
  }

  function incrementDaily(history, date, field, delta) {
    const daily = ensureDaily(history, date);
    const key = ['applied', 'skipped', 'failed', 'matched'].includes(field) ? field : 'skipped';
    daily[key] = Math.max(0, (Number(daily[key]) || 0) + (delta == null ? 1 : delta));
    return daily;
  }

  function markSeen(history, key, status, at, meta) {
    const info = isObject(meta) ? meta : {};
    history.seen[key] = {
      status: String(status || 'applied'),
      at: Number(at) || Date.now(),
      title: cleanText(info.title || '').slice(0, 120),
      company: cleanText(info.company || '').slice(0, 80),
    };
    return history.seen[key];
  }

  function addRecord(history, record) {
    history.records.push(record);
    if (history.records.length > MAX_RECORDS) history.records.splice(0, history.records.length - MAX_RECORDS);
    return record;
  }

  function pruneHistory(history, now) {
    const at = now instanceof Date ? now.getTime() : Number(now) || Date.now();
    const dates = Object.keys(history.daily).sort();
    for (const old of dates.slice(0, Math.max(0, dates.length - 45))) delete history.daily[old];
    for (const [key, data] of Object.entries(history.seen)) {
      if (!data || (data.at && at - data.at > SEEN_TTL_MS)) delete history.seen[key];
    }
    const seenEntries = Object.entries(history.seen);
    if (seenEntries.length > MAX_SEEN) {
      seenEntries.sort((a,b)=>a[1].at-b[1].at);
      for (const [key] of seenEntries.slice(0,seenEntries.length-MAX_SEEN)) delete history.seen[key];
    }
    if (history.records.length > MAX_RECORDS) history.records.splice(0, history.records.length - MAX_RECORDS);
    return history;
  }

  function resetToday(history, date) {
    history.daily[date] = freshDaily();
    return history;
  }

  function clearHistory() {
    return { daily: {}, records: [], seen: {} };
  }

  function emptyRunState() {
    return {
      active: false,
      runId: '',
      source: '',
      dryRun: false,
      startedAt: 0,
      finishedAt: 0,
      heartbeatAt: 0,
      tabId: null,
      queue: [],
      queueIndex: 0,
      configSnapshot: null,
      counts: { scanned: 0, matched: 0, applied: 0, skipped: 0, failed: 0 },
      current: '等待开始',
      message: '',
      reason: '',
      stopRequested: false,
      navigating: false,
      logs: [],
    };
  }

  function normalizeRunState(input) {
    const base = emptyRunState();
    const src = isObject(input) ? input : {};
    const counts = isObject(src.counts) ? src.counts : {};
    for (const field of ['scanned', 'matched', 'applied', 'skipped', 'failed']) {
      base.counts[field] = Math.max(0, Number(counts[field]) || 0);
    }
    return {
      ...base,
      ...src,
      counts: base.counts,
      queue: Array.isArray(src.queue) ? src.queue.filter(isObject) : [],
      logs: Array.isArray(src.logs) ? src.logs.slice(-MAX_LOGS) : [],
    };
  }

  function makeLog(level, text) {
    return { t: Date.now(), level: level || 'info', text: cleanText(text).slice(0, 400) };
  }

  function summarizeRun(runInput) {
    const run = normalizeRunState(runInput);
    const c = run.counts || {};
    const parts = [`扫描 ${c.scanned || 0}`, `匹配 ${c.matched || 0}`];
    if (run.source === 'until_limit' && run.queue.length) {
      parts.unshift('搜索 ' + (run.queueIndex + 1) + '/' + run.queue.length);
    }
    if (run.goal) parts.unshift('本轮沟通 ' + c.applied + '/' + run.goal);
    if (run.dryRun) parts.push(`成功跳过点击（试运行）`);
    else parts.push(`成功 ${c.applied || 0}`, `跳过 ${c.skipped || 0}`, `失败 ${c.failed || 0}`);
    return parts.join(' · ');
  }

  function urlMatchesJobQuery(currentUrl, targetUrl) {
    try {
      const a = new URL(currentUrl);
      const b = new URL(targetUrl);
      if (a.origin !== b.origin) return false;
      if (a.pathname !== '/web/geek/jobs' && a.pathname !== '/web/geek/job') return false;
      if (b.pathname !== '/web/geek/jobs' && b.pathname !== '/web/geek/job') return false;
      return (
        a.searchParams.get('query') === b.searchParams.get('query') &&
        a.searchParams.get('city') === b.searchParams.get('city')
      );
    } catch (_error) {
      return false;
    }
  }

  function requiresVerification(url) {
    try {
      const u = new URL(url);
      return u.searchParams.has('_security_check') || u.searchParams.get('code') === '35' ||
        /\/web\/passport\/|\/verify\.html|\/web\/user\/login/i.test(u.pathname);
    } catch {
      return false;
    }
  }

  function isBossJobUrl(url) {
    try {
      const u = new URL(url);
      return u.origin === 'https://www.zhipin.com' && /^\/web\/geek\/job(?:s)?\/?$/.test(u.pathname);
    } catch (_error) {
      return false;
    }
  }

  function csvEscape(value) {
    const s = String(value == null ? '' : value);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  return {
    STORAGE_KEYS,
    BUILD: '2.1.3',
    interruptedNavigation,
    MAX_LOGS,
    MAX_RECORDS,
    MAX_SEEN,
    CITIES,
    CITY_MAP,
    TAG_SUGGESTIONS,
    DEFAULT_CONFIG,
    profiles,
    chooseGreeting,
    cardQualifications,
    quickConfig,
    quickReject,
    sameSelection,
    createQuickScreen,
    candidatePool,
    poolMatches,
    quickGreeting,
    contactKey,
    displayContactKey,
    sameContact,
    followActive,
    unverifiedRows,
    maySupplement,
    onlyDefaultGreeting,
    canResumeAfterReload,
    followPriority,
    followDecision,
    unrelatedSearchHit,
    deepClone,
    norm,
    cleanText,
    parseKeywords,
    normalizeConfig,
    deriveSearchKeywords,
    buildSearchUrl,
    appendRunToken,
    buildQueue,
    validateConfigForRun,
    matchList,
    parseActiveDays,
    evaluateJob,
    getPrefilterReject,
    jobKey,
    fnv1a,
    todayKey,
    nextOccurrence,
    freshDaily,
    quotaUsed,
    displayedDay,
    platformBlocked,
    reserveTimeout,
    parseQuotaNotice,
    reconcileQuota,
    interruptedByReminder,
    isExperienceNotice,
    interruptedByMismatch,
    normalizeHistory,
    ensureDaily,
    incrementDaily,
    markSeen,
    addRecord,
    pruneHistory,
    resetToday,
    clearHistory,
    emptyRunState,
    normalizeRunState,
    makeLog,
    summarizeRun,
    urlMatchesJobQuery,
    isBossJobUrl,
    requiresVerification,
    csvEscape,
  };
});

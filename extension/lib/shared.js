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

  const GREETINGS = Object.freeze({
    ai: { label: 'AI 工作流', body: '您好，熟练搭建Claude CLI+DeepSeek V4 Pro API开发工作流，借助Codex标准化提示词，梳理业务需求生成高利用率Prompt，优化Token消耗、降低调用成本；掌握MCP、AI Skill开发，开源AI工具实践沉淀至GitHub，梳理完整工作流迭代文档，持续跟进大模型技术动态，精通大模型基础原理与工程落地流程。',
      short: '您好，我用 Claude CLI、DeepSeek V4 Pro API 和 Codex 搭建开发工作流，做过 MCP、AI Skill 和提示词优化。' },
    qt: { label: 'C++ / Qt / OCCT', body: '您好，我的第一段实习从事c++ Qt+OCCT工业切割三维工具开发。第一阶段熟悉几何库，练习实体、线框基础几何操作；第二阶段进行业务功能开发，完成STEP模型导入、孔与轮廓提取、切割路径、曲线等分、法线可视化，处理多孔倒角异形模型边界，开发管材法线、割缝补偿，用路径偏移补偿激光切割误差；第三阶段自研封装层，借助AI辅助逆向研读OCCT源码，校验底层几何逻辑，优化算法与Qt三维视图交互。',
      short: '您好，我用 C++、Qt 和 OCCT 开发过工业切割三维工具，负责 STEP 导入、轮廓提取、切割路径和割缝补偿。' },
    cad: { label: 'C# / AutoCAD', body: '您好，我的第二段实习参与连锁餐饮AutoCAD施工图插件C# 开发。落地工作流：真实DWG预演→规则确认→Codex实现→工程接入→宿主复验。基于DWG与手绘稿提炼几何规则，由Codex生成修改代码后接入工程；复验阶段做样本校验：墙体外尺手绘5条总尺测点全部吻合；双层目录核验38项双层、36项单层图纸编号回写；道具索引画法55种扩至70种，按层高切换灯带，完成24处道具核验。流程拦截回归问题，缩减人工核对，提升迭代验收效率，三项功能全部交付。',
      short: '您好，我用 C# 开发过连锁餐饮 AutoCAD 施工图插件，在真实 DWG 中完成了墙体标注、图纸编号回写和道具索引核验。' },
  });
  const CLOSING = "具体实习经历也有这方面的，可以同意后发您。\n并且这边两个实习的项目我都制作成了演示视频，进一步沟通后可以发您";

  // 同一技术词在同一来源只计一次。公司信息只能辅助判断，不单独触发话术。
  const SIGNALS = {
    ai: [[5, /大模型|生成式人工智能|人工智能|\b(?:llms?|aigc|agent[s]?|rag|mcp)\b|智能体/],
      [4, /\bai\b|ai编程|ai应用|ai工作流|提示词|\bprompt[s]?\b/],
      [3, /claude|deepseek|codex|langchain|dify|gpt/]],
    qt: [[6, /\b(?:occt|occ|open\s*cascade|qt[456]?|qml)\b|几何内核|几何库/],
      [4, /c\+\+|\bcpp\b(?=\s*(?:软件|程序|工程师|开发|编程|语言))|激光切割|割缝补偿|切割路径/],
      [2, /三维建模|三维几何|三维图形|opengl/]],
    cad: [[6, /autocad|\b(?:dwg|objectarx|autolisp)\b|天正/],
      [4, /c#|csharp|\.net\b|施工图/],
      [2, /\bcad\b|机械制图|图纸编号/]],
  };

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

  function chooseGreeting(job, includeClosing = true, maxLength = Infinity) {
    const sources = [job.title, (job.tags || []).join(' '), job.content, [job.company, job.companyIntro].join(' ')]
      .map(value => String(value || '').normalize('NFKC').toLowerCase());
    if (/招聘专员|招聘顾问|网约车司机/.test(sources[0])) return null;
    if (/\bcpp\b/.test(sources[0]) && /开发|软件|编程|^cpp$/.test(sources[0])) sources[0] += ' c++';
    const choices = [];
    for (const [id, rules] of Object.entries(SIGNALS)) {
      let score = 0;
      const hits = new Set();
      for (const [index, source] of sources.entries()) {
        if (index === 3 && !score) break;
        for (const [weight, pattern] of rules) {
          const hit = source.match(pattern);
          if (!hit) continue;
          score += index === 3 ? 1 : weight * [5, 2, 1][index];
          hits.add(hit[0]);
        }
      }
      if (score) choices.push({ id, score, hits: [...hits] });
    }
    choices.sort((a, b) => b.score - a.score);
    const best = choices[0];
    if (!best || best.score === choices[1]?.score) return null;
    const { label, body, short } = GREETINGS[best.id];
    const variants = includeClosing
      ? [body + '\n' + CLOSING, body, short + ' 两段实习均有演示视频，方便的话可以发您。', short]
      : [body, short];
    const text = variants.find(value => value.length <= maxLength);
    return text ? { id: best.id, label, hits: best.hits, text, shortened: text !== variants[0] } : null;
  }

  const DEFAULT_CONFIG = Object.freeze({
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

    const dailyMax = clampInt(rawLimits.dailyMax, 0, 500, DEFAULT_CONFIG.limits.dailyMax);
    const resumeRequireDefault = typeof rawResume.requireMatch === 'boolean' ? rawResume.requireMatch : true;
    const resumeUseNewest = typeof rawResume.useNewest === 'boolean' ? rawResume.useNewest : false;

    return {
      version: 1,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_CONFIG.enabled,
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
    const cfg = normalizeConfig(config);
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
    const resumePick = pickResumeProfile(job, cfg, resumeText);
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
    };
  }

  function getPrefilterReject(jobInput, config, seen) {
    const cfg = normalizeConfig(config);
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

  function normalizeHistory(input) {
    const src = isObject(input) ? input : {};
    const daily = {};
    if (isObject(src.daily)) {
      for (const [date, data] of Object.entries(src.daily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isObject(data)) continue;
        daily[date] = {
          applied: Math.max(0, Number(data.applied) || 0),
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
    const seenEntries = Object.entries(history.seen).sort((a, b) => ((a[1] && a[1].at) || 0) - ((b[1] && b[1].at) || 0));
    for (const [key] of seenEntries.slice(0, Math.max(0, seenEntries.length - MAX_SEEN))) delete history.seen[key];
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
      queue: Array.isArray(src.queue) ? src.queue.filter(isObject).slice(0, 80) : [],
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
    MAX_LOGS,
    MAX_RECORDS,
    MAX_SEEN,
    CITIES,
    CITY_MAP,
    TAG_SUGGESTIONS,
    DEFAULT_CONFIG,
    chooseGreeting,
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
    csvEscape,
  };
});

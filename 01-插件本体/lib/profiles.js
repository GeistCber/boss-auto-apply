// 岗位方案：可序列化的规则和文案。页面预览和后台运行使用同一份匹配器。
(function (root) {
  'use strict';
  const {GREETINGS,CLOSING,shortClosing} = root.ApplyEdition || require('./edition.js');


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


  const presets = {
    qt: ['CPP, Qt, 上位机开发, 桌面应用开发, 三维开发',
      'C++, CPP, Qt, QML, OCCT, OCC, Open Cascade, 几何内核, 几何库, 激光切割, 割缝补偿, 切割路径, 三维建模, 三维几何, 三维图形, OpenGL, 上位机, 游戏工具, 游戏客户端, 网游开发, 游戏引擎, 桌面应用开发, 图形开发, 三维开发'],
    cad: ['C#, CAD二次开发, AutoCAD二次开发, CAD开发',
      'AutoCAD, DWG, ObjectARX, AutoLISP, 天正, C#, CSharp, .NET, 施工图, CAD, 机械制图, 图纸编号'],
    ai: ['AI全栈开发, 大模型应用开发, AI应用开发',
      '大模型, 生成式人工智能, 人工智能, LLM, LLMs, AIGC, Agent, Agents, RAG, MCP, 智能体, AI, AI编程, AI应用, AI工作流, 提示词, Prompt, Prompts, Claude, DeepSeek, Codex, LangChain, Dify, GPT'],
  };
  const norm = s => String(s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  function split(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : String(value ?? '').split(/[,，、;；\n]+/))
      .map(t => String(t).trim()).filter(t => {
        if (!t || seen.has(norm(t))) return false;
        seen.add(norm(t));
        return true;
      });
  }
  function defaults() {
    return Object.entries(presets).map(([id, [queries, keywords]]) => ({
      id, ...GREETINGS[id], queries:split(queries), keywords:split(keywords), must:[], avoid:[],
      resume:'', closing:CLOSING, enabled:true
    }));
  }
  function normalize(input) {
    const rows = input?.items;
    const ids = new Set();
    const items = Array.isArray(rows) ? rows.filter(r => {
      if (!r || typeof r.id !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(r.id) || ids.has(r.id)) return false;
      ids.add(r.id);
      return true;
    }).map(r => ({
      id:r.id, label:String(r.label ?? '').trim(), enabled:r.enabled !== false,
      queries:split(r.queries), keywords:split(r.keywords), must:split(r.must), avoid:split(r.avoid),
      body:String(r.body ?? '').trim(), short:String(r.short ?? '').trim(),
      resume:String(r.resume ?? '').trim(), closing:String(r.closing ?? '').trim()
    })) : defaults();
    return { selected: typeof input?.selected === 'string' ? input.selected : '', items };
  }
  function validate(book) {
    if (!book.items.length || !book.items.some(r => r.enabled)) return '请至少启用一个岗位方案。';
    if (book.selected && !book.items.some(r => r.enabled && r.id === book.selected)) return '所选方案不可用，请重新选择。';
    const names = new Set();
    for (const r of book.items) {
      if (!r.label || !r.body || !r.keywords.length || !r.queries.length) return '请填写方案名称、搜索词、匹配关键词和交流词正文。';
      if (names.has(norm(r.label))) return '方案名称不能重复。';
      if (r.must.some(t => r.avoid.map(norm).includes(norm(t)))) return '必需词和排除词不能相同。';
      names.add(norm(r.label));
    }
    return '';
  }
  function literal(text, token) {
    const term = norm(token);
    let pos = text.indexOf(term);
    while (pos !== -1) {
      const end = pos + term.length;
      if ((!/^[a-z0-9]/.test(term) || !/[a-z0-9]/.test(text[pos-1] || '')) &&
          (!/[a-z0-9]$/.test(term) || !/[a-z0-9]/.test(text[end] || ''))) return true;
      pos = text.indexOf(term, pos + 1);
    }
    return false;
  }
  function compare(job, book, quick = false) {
    const sources = [job.title, (job.tags || []).join(' '), quick ? '' : job.content,
      [job.company, quick ? '' : job.companyIntro].join(' ')].map(norm);
    const has = token => sources.slice(0,3).some(s => literal(s, token));
    const choices = [];
    for (const role of book.items) {
      if (!role.enabled || (book.selected && role.id !== book.selected)) continue;
      const missing = role.must.find(t => !has(t));
      const excluded = role.avoid.find(has);
      const hits = new Set();
      let score = 0;
      const builtIn = Object.hasOwn(presets,role.id) &&
        JSON.stringify(role.keywords) === JSON.stringify(split(presets[role.id][1]));
      if (!excluded && !missing && role.body) {
        for (const [index, src] of sources.entries()) {
          if (index === 3 && !score) break;
          if (builtIn) {
            if (/招聘专员|招聘顾问|网约车司机/.test(sources[0])) break;
            const text = !index && /\bcpp\b/.test(src) && /开发|软件|编程|^cpp$/.test(src) ? src + ' c++' : src;
            for (const [weight, pattern] of SIGNALS[role.id]) {
              const hit = text.match(pattern);
              if (!hit) continue;
              score += index === 3 ? 1 : weight * [5, 2, 1][index];
              hits.add(hit[0]);
            }
          } else {
            for (const term of role.keywords) {
              if (!literal(src,term)) continue;
              score += [25,10,5,1][index];
              hits.add(term);
            }
          }
        }
        if (!score && quick && builtIn && role.id === 'qt' &&
            /上位机|游戏工具|游戏客户端|网游开发|游戏引擎|桌面应用开发|图形开发|三维开发/.test(sources[0]) &&
            !/招聘专员|招聘顾问|网约车司机/.test(sources[0])) {
          score = 1;
          hits.add(job.title);
        }
      }
      const reason = excluded ? '排除 · ' + excluded : missing ? '缺少 · ' + missing : score ? '匹配 ' + score + ' 分' : '无匹配';
      choices.push({role, score, hits:[...hits], reason});
    }
    return choices.sort((a,b) => b.score - a.score);
  }
  function compose(role, closing = true, maxLength = Infinity) {
    const full = role.body + (closing && role.closing ? '\n' + role.closing : '');
    const tail = role.closing === CLOSING ? shortClosing : '\n' + role.closing;
    const variants = [full, role.body];
    if (role.short) {
      if (closing && role.closing) variants.push(role.short + tail);
      variants.push(role.short);
    }
    return variants.find(text => text && text.length <= maxLength) || '';
  }
  function choose(job, closing = true, maxLength = Infinity, book = normalize(), quick = false) {
    const [first, next] = compare(job, book, quick);
    if (!first?.score || first.score === next?.score) return null;
    const role = first.role;
    const text = compose(role, closing, maxLength);
    const base = { id:role.id, label:role.label, resume:role.resume, hits:first.hits, text, shortened:text !== compose(role, closing) };
    if(book.materials?.length) {
      const pick=root.ApplicationKit.personalize(base, job, book.materials, maxLength);
      return pick?.text ? pick : null;
    }
    return text ? base : null;
  }
  const api = {split, literal, defaults, normalize, validate, compare, compose, choose};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BossProfiles = api;
})(globalThis);

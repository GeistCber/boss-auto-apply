'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/lib/shared.js');

test('生产和投放领域的 CPP 缩写不能单独触发 C++ 经历', () => {
  for (const title of ['制剂生产专家', '高级发酵工程师', '应用商店投放师', '能源运维主管']) {
    assert.equal(S.chooseGreeting({ title, content: '负责 CPP 相关指标' }), null);
    assert.ok(S.unrelatedSearchHit({ title, content: '负责 CPP 相关指标' }, 'CPP'));
    assert.equal(S.unrelatedSearchHit({ title, content: '使用 C++ 开发软件' }, 'CPP'), '');
  }
  assert.ok(S.unrelatedSearchHit({ title: 'QT招聘专员（网约车）' }, 'Qt'));
  assert.equal(S.unrelatedSearchHit({ title: '机器人软件开发实习生（人形）' }, 'Qt'), '');
  assert.equal(S.chooseGreeting({ title: 'QT招聘专员（网约车）' }), null);
  assert.equal(S.chooseGreeting({ title: 'CPP 软件开发' }).id, 'qt');
  assert.equal(S.chooseGreeting({ title: '机器人软件开发实习生', content: '了解 C/C++、Qt 开发' }).id, 'qt');
});

test('三组经历按岗位选择，中文、全角、大小写和技术组合都能识别', () => {
  for (const [title, id, part] of [
    ['ＡＩ应用开发实习生', 'ai', 'DeepSeek V4 Pro'],
    ['智能体开发 / MCP', 'ai', 'Codex'],
    ['C++ Qt 工业软件', 'qt', '割缝补偿'],
    ['CAD开发工程师（Qt方向）', 'qt', 'OCCT'],
    ['Open Cascade 几何内核', 'qt', 'STEP'],
    ['C＃ .NET 开发', 'cad', 'DWG'],
    ['AutoCAD 二次开发', 'cad', '55种扩至70种'],
  ]) {
    const g = S.chooseGreeting({ title });
    assert.equal(g.id, id, title);
    assert.ok(g.text.startsWith('您好'));
    assert.ok(g.text.includes(part));
    assert.ok(g.text.includes('演示视频'));
    assert.ok(!g.text.includes('\\'));
  }
});

test('岗位信号优先，公司可辅助决定同分项，避免 AI 子串误判', () => {
  assert.equal(S.chooseGreeting({ title: 'Retail 实习生', company: 'AI 公司' }), null);
  assert.equal(S.chooseGreeting({ title: 'Qt 开发', content: '借助 AI 工具和 Codex 编程' }).id, 'qt');
  assert.equal(S.chooseGreeting({ title: '软件实习生', tags: ['DWG'] }).id, 'cad');
  const job = { title: '机械设计工程师', content: '机械制图与三维建模' };
  assert.equal(S.chooseGreeting(job), null);
  assert.equal(S.chooseGreeting({ ...job, companyIntro: '提供 AutoCAD 插件' }).id, 'cad');
});

test('短框使用完整短句，超短框不硬截，不附结尾时不提视频', () => {
  for (const title of ['AI', 'Qt', 'AutoCAD']) {
    const short = S.chooseGreeting({ title }, true, 85);
    assert.ok(short.shortened && short.text.length <= 85 && short.text.endsWith('。'));
    assert.equal(S.chooseGreeting({ title }, true, 10), null);
    assert.doesNotMatch(S.chooseGreeting({ title }, false).text, /演示视频/);
  }
});

test('旧配置兼容，保留严格模式及不附结尾的设置', () => {
  assert.deepEqual(S.normalizeConfig({}).greeting, { mode: 'auto', includeClosing: true });
  const greeting = { mode: 'strict', includeClosing: false };
  assert.deepEqual(S.normalizeConfig({ greeting }).greeting, greeting);
});

test('待核实的职位跨任务拦截', () => {
  const job = { jobId: 'same' };
  const history = S.clearHistory();
  S.markSeen(history, S.jobKey(job), 'pending', Date.now(), job);
  assert.match(S.getPrefilterReject(job, {}, S.normalizeHistory(history).seen), /待核实/);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../lib/shared.js');

test('招聘方全名可带活跃状态，不能部分匹配或只匹配职称', () => {
  for (const displayed of ['王小明 在线', '王小明在线', '王小明 刚刚活跃', '王小明 2天前活跃']) {
    const key = S.displayContactKey(displayed);
    assert.ok(S.sameContact('王小明', key));
    assert.equal(S.sameContact('王小',key),false);
    assert.equal(S.sameContact('王女士',key),false);
  }
  assert.equal(S.displayContactKey('招聘经理 在线'), '');
  assert.equal(S.displayContactKey('刚刚活跃'), '');
});

const task = { at:Date.now(),follow: { state: 'queued', initialOnly:true } };
const initial = { firstContact: true, canWrite: true };
const replied = { match: true, receipt: '已读', reply: true, available: true };

test('新设置默认关闭，旧记录和停止的记录不能启动外发', () => {
  assert.equal(S.normalizeConfig({}).autoFollow, false);
  for (const record of [{}, { follow: { state: 'review' } }, { follow: { state: 'stopped' } }]) {
    assert.equal(S.followDecision(record, replied).action, undefined);
  }
});
test('招聘方称呼按独立文本匹配，冲突时不猜', () => {
  assert.equal(S.contactKey('陈女士 刚刚活跃'), S.contactKey('陈女士'));
  assert.notEqual(S.contactKey('陈女士'), S.contactKey('陈先生 在线'));
  assert.equal(S.contactKey('陈女士 在线 李先生 刚刚活跃'), '');
  assert.equal(S.contactKey('今日活跃'), '');
});
test('只补发明确的首次沟通，已有草稿、旧对话及未核实的发送不重发', () => {
  assert.equal(S.followDecision(task, initial).action, 'greeting');
  for (const extra of [{ draft: true }, { firstContact: false }, { refused: true }, { match: true }]) {
    assert.equal(S.followDecision(task, { ...initial, ...extra }).action, undefined);
  }
  const restored = S.normalizeHistory({ records: [{ at:Date.now(),follow: { initialOnly:true,state: 'checking', greetingClaimed: true } }] });
  assert.equal(S.followDecision(restored.records[0], initial).state, 'review');
});
test('首条话术送达后结束，收到回复不发附件也不追加文字',()=>{
  for(const reply of [false,true]){
    const result=S.followDecision(task,{...replied,reply});
    assert.equal(result.state,'done');
    assert.equal(result.action,undefined);
  }
  for(const extra of [{reply:true},{hasResume:true},{refused:true},{draft:true}]){
    assert.equal(S.followDecision(task,{...initial,...extra}).action,undefined);
  }
});
test('旧版记录、超时和已核实的会话不再轮询',()=>{
  assert.ok(S.followActive(task));
  for(const row of [{...task,follow:{state:'waiting'}},{...task,follow:{state:'queued'}},
    {...task,verifiedAt:Date.now()},{...task,at:Date.now()-601000}]){
    assert.equal(S.followActive(row),false);
    assert.equal(S.followDecision(row,initial).action,undefined);
  }
});

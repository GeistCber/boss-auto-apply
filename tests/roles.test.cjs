'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/lib/shared.js');
const P = S.profiles;
const java = {id:'jvm',label:'后端',enabled:true,queries:['Java 实习','后端'],keywords:['Java','Spring Boot'],
  must:['SQL'],avoid:['销售'],body:'后端经验',short:'短句',closing:'谢谢',resume:'Java简历'};

test('岗位配置隔离，搜索词允许空格，明确选择后只匹配该岗位',()=>{
  const book=P.normalize({items:[...P.defaults(),java],selected:'jvm'});
  const cfg=S.normalizeConfig({roleBook:book,search:{keywords:['Qt']}});
  assert.deepEqual(S.deriveSearchKeywords(cfg),java.queries);
  assert.deepEqual(P.split('Spring Boot,SQL，sql'),['Spring Boot','SQL']);
  assert.equal(S.evaluateJob({title:'JavaScript',tags:['SQL']},cfg).pass,false);
  assert.equal(S.evaluateJob({title:'Java销售',tags:['SQL']},cfg).pass,false);
  assert.equal(S.evaluateJob({title:'Java',tags:[]},cfg).pass,false);
  assert.equal(S.evaluateJob({title:'Java',tags:['SQL']},cfg).profile.resumeName,'Java简历');
  assert.equal(S.quickGreeting({title:'Java',content:'SQL',tags:[]},true,100,book),null);
  assert.equal(S.quickGreeting({title:'Java',tags:['SQL']},true,100,book).text,'后端经验\n谢谢');
  assert.equal(S.quickGreeting({title:'Java',tags:['SQL']},true,2,book).text,'短句');
  assert.equal(S.chooseGreeting({title:'Qt'},true,500,book),null);
});

test('编辑内置词后不再用旧词，禁用和同分不盲选',()=>{
  const book=P.normalize();
  const item=book.items[0];
  item.keywords=['工业软件'];
  assert.equal(P.choose({title:'Qt'},true,Infinity,book),null);
  assert.equal(P.choose({title:'工业软件'},true,Infinity,book).id,'qt');
  item.enabled=false;
  assert.equal(P.choose({title:'工业软件'},true,Infinity,book),null);
  assert.equal(P.choose({title:'Java', tags:['SQL']},true,200,{items:[java,{...java,id:'java2'}]}),null);
  assert.ok(P.validate({items:[]}));
  assert.ok(P.validate({...book,selected:'qt'}));
});

test('无回执仅对本批次精确复核，超过时限的发送要求两个文档的首条证据一致，拒绝重复补发',()=>{
  const r={at:1000,batchId:'target',greetingStatus:'等待送达回执',greetingText:'原文',
    follow:{state:'review',contact:'name',greetingClaimed:true}};
  const view={firstContact:true,canWrite:true,initialKey:'same'};
  const previous={view,differentDocument:true};
  const run={batchId:'target'};
  const history={records:[r,{...r,batchId:'other'},{...r,verifiedAt:100}]};
  assert.deepEqual(S.unverifiedRows(history,run),[r]);
  assert.equal(S.maySupplement(r,view,previous,620000),true);
  assert.equal(S.maySupplement(r,view,previous,4000),false);
  assert.equal(S.maySupplement(r,view,{view,differentDocument:false}),false);
  assert.equal(S.maySupplement({...r,supplementedAt:12345},view,previous),false);
  for(const change of [{initialKey:'different'},{match:true},{draft:true},{refused:true},{reply:true},{hasResume:true}]) {
    assert.ok(!S.maySupplement(r,{...view,...change},previous));
  }
});

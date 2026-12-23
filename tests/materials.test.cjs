'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const kit = require('../extension/lib/materials.js');
const profiles = require('../extension/lib/profiles.js');
const job={title:'Ｃ＋＋开发',tags:['Qt','桌面项目']};
const base={id:'qt',text:'default'};
const rule=(patch={})=>kit.validate({name:'介绍',platform:'all',enabled:true,keywords:'C++， Qt',kind:'text',priority:5,text:'demo',...patch});
test('关键词大小写与全角统一，排除词、职业和平台约束优先',()=>{
  for(const r of [{avoid:'桌面'},{role:'ai'},{platform:'form'},{enabled:false},{keywords:'Java'}]){
    assert.equal(kit.match([rule(r)],job,'qt','boss').chosen.length,0);
  }
  assert.equal(kit.match([rule({keywords:'AI'})],{title:'Mail'},'','form').chosen.length,0);
  assert.deepEqual(kit.match([rule()],job,'qt','boss').chosen[0].hits,['C++','Qt']);
  assert.throws(()=>kit.match([],job,'qt','not-a-platform'));
});
test('不同类型独立选择，冲突不猜，正文过长不截断',()=>{
  const high=rule({auto:true,priority:9}),img=rule({kind:'image'}),zip=rule({kind:'zip'});
  const plan=kit.match([rule(),high,img,zip],job,'qt','form');
  assert.equal(plan.chosen.length,3);
  assert.equal(kit.personalize(base,job,[high,high]),null);
  assert.equal(kit.personalize(base,job,[high],2),null);
  assert.equal(kit.personalize(base,job,[img,zip,rule()]),base);
  assert.equal(kit.personalize(base,job,[high]).text,'demo');
});
test('岗位规则先于资料，禁用方案不能因资料命中而启动',()=>{
  const book=profiles.normalize();book.materials=[rule({auto:true})];
  assert.equal(profiles.choose(job,true,Infinity,book,true).text,'demo');
  book.items.find(r=>r.id==='qt').enabled=false;
  assert.equal(profiles.choose(job,true,Infinity,book,true),null);
});
test('阻止格式伪装、危险文件名、空文件、过大文件及残缺压缩包',async()=>{
  for(const file of [new File(['hello'],'a.png'),new File(['test'],'../x.png'),new File([],'x.png'),
    {name:'a.png',size:kit.limit+1},new File(['text'],'a.svg')]){
    await assert.rejects(kit.inspectFile(file,'image'));
  }
  await assert.rejects(kit.inspectFile(new File(['PK\x03\x04'],'x.zip'),'zip'));
  assert.throws(()=>rule({keywords:'Qt',avoid:'QT'}));
});

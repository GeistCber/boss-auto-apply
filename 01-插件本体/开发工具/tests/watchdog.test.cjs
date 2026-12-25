'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const S = require('../../lib/shared.js');
const script = fs.readFileSync(require.resolve('../../lib/watchdog.js'), 'utf8');

function fixture(focused=false) {
  const url = 'https://www.zhipin.com/web/geek/jobs?query=Qt&city=101210100';
  const run = {
    active:true, source:'until_limit', tabId:40, runId:'test', queueIndex:0,
    queue:[{url}], navigating:true, logs:[], startedAt:Date.now(),
    heartbeatAt:Date.now()-25000, counts:{applied:17},
  };
  const data = {runState:run, meta:{}, history:{records:[]}};
  const session = {};
  const area = target => ({
    get: async key => ({[key]:structuredClone(target[key])}),
    set: async changes => Object.assign(target, structuredClone(changes)),
  });
  const original = {id:40,windowId:11,status:'complete',url:S.appendRunToken(url,'test'),active:false,frozen:true};
  const pages = new Map([[40,original]]);
  let created=0;
  const reloads = [];
  const chrome = {
    storage:{local:area(data),session:area(session)},
    windows:{get:async()=>({state:focused?'normal':'minimized',focused})},
    tabs:{
      onUpdated:{addListener(){}},
      get:async id=>structuredClone(pages.get(id)),
      query:async()=>structuredClone([...pages.values()]),
      create:async options=>{
        assert.equal(options.active,false);
        assert.equal(options.windowId,11);
        const tab = {id:50 + created++,...options};
        pages.set(tab.id,tab);
        return tab;
      },
      update:async (id,options)=>{
        assert.equal(options.active,false);
        Object.assign(pages.get(id),options);
      },
      remove:async id=>pages.delete(id),
      reload:async id=>reloads.push(id),
    },
  };
  const sandbox={BossShared:S, URL, Date, chrome, navigator:{locks:{request:(_,opt,fn)=>(fn || opt)(true)}}};
  vm.runInNewContext(script,sandbox);
  return {data,session,original,pages,run,reloads,check:sandbox.checkJobWorker,recover:sandbox.recoverDetailPage};
}

test('回收后编号改变，只认唯一同批次且未激活的休眠搜索页',async()=>{
  for(const count of [0,1,2]){
    const f=fixture();
    f.pages.delete(40);
    f.pages.set(41,{...f.original,id:41,url:f.original.url.replace('Qt','Java')});
    for(let i=0;i<count;i++) f.pages.set(42+i,{...f.original,id:42+i,frozen:false,discarded:true,status:'unloaded'});
    await f.check();
    assert.equal(f.data.runState.tabId,count===1?50:40);
    assert.ok(f.pages.has(41));
    assert.equal(f.pages.has(42),count===2);
  }
});

test('仅当前执行文档可在点击沟通前连续缺失详情时换页，每组至多一次',async()=>{
  const f=fixture();
  const sender={tab:{id:40},documentId:'doc'};
  Object.assign(f.run,{navigating:false,queryOwner:{documentId:'doc',index:0},current:'失败：Qt'});
  f.original.frozen=false;
  f.run.logs.push({text:'失败：Qt｜提交待核实'});
  assert.equal(await f.recover(sender,'test'),false);
  f.run.logs.push({text:'失败：Qt｜未加载详情面板'});
  assert.equal(await f.recover({...sender,documentId:'stale'},'test'),false);
  assert.equal(await f.recover(sender,'test'),true);
  const next=f.data.runState;
  assert.equal(next.tabId,50);
  assert.equal(next.detailRecovery,0);
  assert.equal(next.queryOwner,null);
  Object.assign(next,{navigating:false,queryOwner:{documentId:'doc2',index:0},current:'失败：Qt'});
  next.logs.push({text:'失败：Qt｜未加载详情面板'});
  f.pages.get(50).status='complete';
  assert.equal(await f.recover({tab:{id:50},documentId:'doc2'},'test'),false);
  assert.equal(f.pages.size,1);
});

test('冻结时仅移交未执行的搜索，保留批次、计数和窗口，不激活标签',async()=>{
  const f=fixture();
  await f.check();
  assert.equal(f.data.runState.tabId,50);
  assert.equal(f.data.runState.counts.applied,17);
  assert.equal(f.pages.get(50).url,f.original.url);
  assert.ok(!f.pages.has(40));
  assert.equal(f.data.meta.workerTabId,50);
  await f.check();
  assert.equal(f.pages.size,1);
});

test('手动停止、等待回执、跨日、用户前台、验证页和其他任务均不恢复',async()=>{
  for (const change of [
    f=>{f.run.stopRequested=true;},
    f=>{f.run.navigating=false;f.run.current='匹配：Qt';f.run.queryOwner={index:0};},
    f=>{f.run.startedAt-=86400000;},
    f=>{f.original.active=true;},
    f=>{f.original.url+='&_security_check=1';},
    f=>{f.original.url=f.original.url.replace('bossRun=test','bossRun=other');},
    f=>{f.run.source='single';},
  ]) {
    const f=fixture();change(f);await f.check();
    assert.deepEqual([...f.pages.keys()],[40],String(change));
    assert.deepEqual(f.reloads,[]);
  }
});

test('无接管时每组只刷新一次，避免无限重试',async()=>{
  const f=fixture();f.original.frozen=false;
  await f.check();
  f.data.runState.heartbeatAt-=20000;
  await f.check();
  assert.deepEqual(f.reloads,[40]);
});

test('冻结消息页仅在没有进行中的提交时替换',async()=>{
  const f=fixture();
  f.run.heartbeatAt=Date.now();
  f.session.followTabId=41;
  f.pages.set(41,{...f.original,id:41,url:'https://www.zhipin.com/web/geek/chat'});
  const follow={initialOnly:true,state:'checking',checkedAt:Date.now()};
  f.data.history.records.push({at:Date.now(),follow});
  await f.check();
  assert.equal(f.session.followTabId,41);
  follow.state='queued';
  await f.check();
  assert.equal(f.session.followTabId,50);
  assert.equal(f.pages.get(50).url,'https://www.zhipin.com/web/geek/chat');
  assert.equal(f.pages.has(41),false);
});

test('窗口在前台时仅恢复本任务同窗口的非活动消息页，不切换当前页',async()=>{
  for (const scenario of ['background','foreground','moved','legacy','pending']) {
    const f=fixture(true);
    Object.assign(f.run,{active:false,reason:'platform_limit',autoFollow:true});
    if(scenario!=='legacy') f.run.windowId=11;
    f.session.followTabId=41;
    const tab={...f.original,id:41,url:'https://www.zhipin.com/web/geek/chat',
      windowId:scenario==='moved'?12:11,active:scenario==='foreground'};
    if(scenario==='pending') tab.pendingUrl='https://www.zhipin.com/';
    f.pages.set(41,tab);
    f.pages.set(42,{id:42,active:true,windowId:11,url:'about:blank'});
    f.data.history.records.push({at:Date.now(),follow:{initialOnly:true,state:'queued'}});
    await f.check();
    assert.equal(f.session.followTabId,scenario==='background'?50:41);
    assert.equal(f.pages.get(42).active,true);
    assert.equal(f.data.runState.active,false);
    assert.deepEqual(f.reloads,[]);
  }
});

test('当天投满后仅恢复有待发首条话术的专用消息页，不重启搜索或绕过验证',async()=>{
  for(const reason of ['daily_limit_local','platform_limit','search_exhausted','challenge','stopped']){
    const f=fixture();
    Object.assign(f.run,{active:false,reason,autoFollow:true});
    f.session.followTabId=41;
    f.pages.set(41,{...f.original,id:41,frozen:false,discarded:true,url:'https://www.zhipin.com/web/geek/chat'});
    f.data.history.records.push({at:Date.now(),follow:{initialOnly:true,state:'queued'}});
    await f.check();
    assert.equal(f.session.followTabId,['challenge','stopped'].includes(reason)?41:50);
    assert.equal(f.data.runState.active,false);
    assert.equal(f.data.runState.tabId,40);
    assert.deepEqual(f.reloads,[]);
  }
});

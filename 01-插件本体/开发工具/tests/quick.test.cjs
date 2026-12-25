'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../lib/shared.js');

test('中文年限范围取下界，同时识别两和二',()=>{
  for(const value of ['一年到三年','一至三年','两至五年','二到四年'])
    assert.equal(S.cardQualifications('开发',[value]).senior,false,value);
  assert.equal(S.cardQualifications('开发',['三至五年']).senior,true);
});

test('定量目标可以调整，但简历、职业、城市和学历修改使限定名单失效',()=>{
  const a=S.normalizeConfig({search:{keywords:['Qt']}});
  assert.equal(S.sameSelection(a,{...a,quickTarget:10}),true);
  for(const mutate of [b=>b.degrees.pop(),b=>b.roleBook.items[0].body+='新',
      b=>b.filters.resume.fallbackResumeName='其他简历',b=>b.search.keywords.push('CAD')]){
    const b=structuredClone(a);mutate(b);
    assert.equal(S.sameSelection(a,b),false);
  }
});

test('一次准备后批量筛选沿用历史去重、学历、排除词和职业匹配',()=>{
  const cfg=S.quickConfig({filters:{tags:{exclude:['销售']}}});
  const screen=S.createQuickScreen(cfg);
  const original=structuredClone(cfg);
  for (const title of ['Qt 开发','AI 应用','C# 研发','Qt 销售','普通文员']){
    for (const education of ['本科','大专','硕士'])for(const senior of [true,false]){
      const info={title,jobId:'example',company:'公司',education,senior,tags:[],quick:true};
      const old=!S.quickReject(info,cfg,{},'Qt') && S.evaluateJob(info,cfg).pass &&
        S.quickGreeting(info,true,Infinity,cfg.roleBook);
      const actual=screen(info,{},'Qt');
      assert.equal(!actual.reject,!!old);
      if(old)assert.deepEqual(actual.greeting,old);
      assert.ok(screen(info,{'id:example':{status:'pending'}},'Qt').reject);
    }
  }
  assert.deepEqual(cfg,original);
});

test('心跳超时只认领已切换但未接管的同一搜索组，不自动跳过或重试提交',()=>{
  const run={reason:'heartbeat_timeout',source:'until_limit',active:false,queueIndex:1,
    queue:[{label:'甲'},{label:'乙'}],queryOwner:{index:0},logs:[{text:'「甲」已处理完，切换搜索「乙」'},{text:'后台停止'}]};
  assert.ok(S.interruptedNavigation(run));
  for(const changes of [{queryOwner:{index:1}},{logs:[]},{reason:'challenge'},{dryRun:true},{active:true}]){
    assert.ok(!S.interruptedNavigation({...run,...changes}));
  }
});

test('平台限额与成功数独立，识别旧版停止状态、跨日失效、试运行不消耗额度',()=>{
  const day=new Date(2026,11,24,22,30);
  const stopped={active:false,dryRun:false,reason:'platform_limit',finishedAt:day.getTime(),counts:{applied:149}};
  assert.equal(S.platformBlocked(undefined,stopped,day),true);
  assert.equal(S.platformBlocked(undefined,{...stopped,dryRun:true},day),false);
  assert.equal(S.platformBlocked(undefined,{...stopped,reason:'consecutive_failures'},day),false);
  assert.equal(S.platformBlocked(S.todayKey(day),S.emptyRunState(),day),true);
  assert.equal(S.platformBlocked(S.todayKey(day),stopped,new Date(2026,11,25,0,1)),false);
});

test('结果不明仅预留一个名额，重复续接不累加，余额校准后保留去重',()=>{
  const now=Date.now(), today=S.todayKey(new Date(now));
  const run={source:'until_limit',reason:'unconfirmed',message:'点击“立即沟通”后未收到 BOSS 的成功反馈，可能页面较慢或按钮未生效',startedAt:now-30000,finishedAt:now};
  const history=S.normalizeHistory({daily:{[today]:{applied:119}},seen:{x:{status:'pending',at:now-7000}}});
  const projected=S.displayedDay(history,run,today);
  assert.deepEqual(projected.reservations,['x']);
  assert.equal(history.daily[today].reservations,undefined,'显示额度不能修改真实记录');
  assert.equal(S.reserveTimeout({...run,reason:'challenge'},history,today),false);
  assert.ok(S.reserveTimeout(run,history,today));
  assert.ok(S.reserveTimeout(run,history,today));
  assert.equal(S.quotaUsed(S.displayedDay(history,run,today)),120);
  const day=S.normalizeHistory(history).daily[today];
  assert.equal(S.quotaUsed(day),120);
  assert.equal(day.applied,119);
  S.reconcileQuota(day,{remaining:31});
  assert.equal(S.quotaUsed(day),119);
  assert.equal(history.seen.x.status,'pending');
  assert.equal(history.records.length,0);
});

test('仅识别独立的经历不匹配提示，验证、上限及未知提醒不续接',()=>{
  const text='工作经历不匹配 您的工作经历与该岗位要求不匹配，得到回复的概率较低，建议您选择其他职位沟通。 个人中心';
  const run={reason:'soft_warning_action_required',message:'BOSS 的匹配度提醒弹窗没有“选择其他职位/关闭”按钮，已安全停止：'+text+' 该职位已标为待核实，不自动重试。'};
  assert.equal(S.interruptedByMismatch(run),true);
  assert.equal(S.interruptedByMismatch({...run,reason:'challenge'}),false);
  for(const other of ['安全验证','今日已达上限','操作频繁','继续沟通']){
    assert.equal(S.isExperienceNotice(text+other),false);
    assert.equal(S.interruptedByMismatch({...run,message:run.message.replace(text,text+other)}),false);
  }
});

test('平台余额提示折算已用额度，不虚增本地沟通和回执', () => {
  const message = '温馨提示 您今天已与120位BOSS沟通，还剩30次沟通机会哦 好';
  const notice = S.parseQuotaNotice(message);
  assert.deepEqual(notice,{used:120,remaining:30});
  assert.equal(S.parseQuotaNotice('温馨提示 请确认授权'),null);
  assert.equal(S.parseQuotaNotice('您今天已与120位BOSS沟通，还剩40次沟通机会'),null);
  const day = {applied:99};
  S.reconcileQuota(day,notice);
  assert.equal(day.applied,99);
  assert.equal(S.quotaUsed(day),120);
  const next = S.normalizeHistory({daily:{'2026-12-23':day}});
  S.incrementDaily(next,'2026-12-23','applied',30);
  assert.equal(S.quotaUsed(next.daily['2026-12-23']),150);
  S.reconcileQuota(next.daily['2026-12-23'],notice);
  assert.equal(S.quotaUsed(next.daily['2026-12-23']),150);
});

test('后台更新只续投同一轮、同日、同条件、已安全暂停的连续任务', () => {
  const now = new Date(2026, 11, 23, 22, 30).getTime();
  const config = S.normalizeConfig({ search: { keywords: ['Qt'] } });
  const ticket = { runId:'r', batchId:'b', createdAt:now - 3000 };
  const run = { ...ticket, source:'until_limit', active:false, reason:'stopped', startedAt:now - 50000, configSnapshot:config };
  assert.ok(S.canResumeAfterReload(ticket, run, config, now));
  for (const delta of [{runId:'x'}, {batchId:'x'}, {active:true}, {dryRun:true}, {source:'single'},
    {reason:'challenge'}, {reason:'platform_limit'}, {startedAt:now - 86400000}]) {
    assert.equal(S.canResumeAfterReload(ticket, {...run,...delta}, config, now),false);
  }
  assert.equal(S.canResumeAfterReload(ticket, run, {...config,degrees:['大专']}, now),false);
  assert.equal(S.canResumeAfterReload(ticket, run, config, now + 60000),false);
});

test('搜索页跳转验证时立刻停止，普通搜索词不影响', () => {
  for (const path of ['web/geek/jobs?_security_check=1', 'web/geek/jobs?query=Qt&code=35', 'verify.html', 'web/passport/login']) {
    assert.equal(S.requiresVerification('https://www.zhipin.com/' + path), true);
  }
  assert.equal(S.requiresVerification('https://www.zhipin.com/web/geek/jobs?query=_security_check'), false);
});

test('投到上限完整保留跨城市队列和进度，不截掉第 81 个搜索', () => {
  const keywords = Array.from({length: 30}, (_,i) => 'Qt' + i);
  const queue = S.buildQueue({search:{city:'杭州', cities:['上海','苏州'], keywords}}).queries;
  const run = S.normalizeRunState({queue, queueIndex:89, source:'until_limit', counts:{applied:7}});
  assert.equal(run.queue.length, 90);
  assert.match(S.summarizeRun(run), /搜索 90\/90/);
  assert.equal(run.queue[89].city, '苏州');
  assert.equal(run.queue[89].keyword, 'Qt29');
});

test('本轮默认目标五个，按本科、大专过滤，学历和目标独立可调', () => {
  const cfg = S.quickConfig({});
  assert.equal(cfg.quickTarget,5);
  for (const education of ['大专','本科']) assert.equal(S.quickReject({education},cfg,{}, 'Qt'),'');
  for (const education of ['硕士','博士','学历不限','']) assert.ok(S.quickReject({education},cfg,{}, 'Qt'));
  const custom = S.quickConfig({quickTarget:8,degrees:['本科']});
  assert.equal(custom.quickTarget,8);
  assert.ok(S.quickReject({education:'大专'},custom,{},'Qt'));
  assert.equal(S.cardQualifications('Qt',['专科']).education,'大专');
});

test('锁定候选必须核对预览、ID、公司、岗位和区域，缺失或重复链接均不投', () => {
  const queue = [{url:'qt'}];
  const row = {title:'Qt',company:'测试',area:'杭州'};
  const run = {queue,queueIndex:0,quick:true,dryRun:true,runId:'r1',candidates:[row]};
  const link = 'https://www.zhipin.com/job_detail/test1.html';
  assert.equal(S.candidatePool(run,'r2',link,queue), null);
  assert.equal(S.candidatePool(run,'r1','',queue), null);
  assert.equal(S.candidatePool({...run,candidates:[row,row]},'r1',link+' '+link,queue), null);
  const [selected] = S.candidatePool(run,'r1',link,queue);
  assert.ok(S.poolMatches(selected,{...row,jobId:'test1'}));
  for (const k of ['jobId','title','company','area']) assert.ok(!S.poolMatches(selected,{...selected,[k]:'x'}));
});

test('快速模式接受实习、校园、初级与未写年限的正式岗位', () => {
  for (const label of ['实习', '实习生', '校招', '应届', '经验不限', '一年以内', '1年以内', '1~3年', '1～3年', '1-3年', '1至3年', '正式岗', '']) {
    assert.equal(S.cardQualifications('Qt开发', [label]).senior, false, label);
  }
  for (const label of ['3年以上', '3-5年', '3 至 5 年', '三年以上', '5~10年', '10年以上']) {
    assert.equal(S.cardQualifications('Qt开发', [label]).senior, true, label);
  }
});

test('快速配置不改变旧设置，保留区域和学历限制，忽略描述及活跃度', () => {
  const original = S.normalizeConfig({ filters: { tags: {exclude:['硕士']}, content:{exclude:['销售']},
    location:{excludeDistricts:['萧山'],addressInclude:['某地标']},activeWithinDays: 2 } });
  const quick = S.quickConfig(original);
  const job = { title:'软件工程师', tags:['Qt'], content:'销售', activeText:'半年前活跃' };
  assert.equal(S.evaluateJob(job, quick).pass, true);
  assert.equal(S.evaluateJob(job, original).pass, false);
  assert.ok(S.getPrefilterReject({...job,rawText:'硕士'},quick,{}));
  assert.ok(S.getPrefilterReject({...job,area:'杭州·萧山'},quick,{}));
  assert.equal(S.quickGreeting({...job,content:'AI大模型',companyIntro:'AI'}).id, 'qt');
  assert.equal(S.quickGreeting({title:'上位机开发',tags:[]}).id, 'qt');
});

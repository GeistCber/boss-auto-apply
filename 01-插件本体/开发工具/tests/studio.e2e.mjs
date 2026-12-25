import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function archive(){
  const local=Buffer.alloc(31),central=Buffer.alloc(47),end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);local[4]=20;local[26]=1;local[30]=97;
  central.writeUInt32LE(0x02014b50);central[4]=20;central[6]=20;central[28]=1;central[46]=97;
  end.writeUInt32LE(0x06054b50);end[8]=1;end[10]=1;end[12]=47;end[16]=31;
  return {name:'demo.zip',mimeType:'application/zip',buffer:Buffer.concat([local,central,end])};
}

export async function studioTest({panel,context,ROOT,ARTIFACTS,waitForRunFinish,getStorage}) {
  const pending=context.waitForEvent('page');
  await panel.click('#openStudio');
  const page=await pending;
  page.setDefaultTimeout(6500);
  page.on('dialog',d=>d.accept());
  await page.waitForSelector('#first');
  const fill=(id,value)=>page.fill('#'+id,value);
  const click=id=>page.click('#'+id);
  const choose=(id,value)=>page.selectOption('#'+id,value);
  const add=async(name,kind,file)=>{
    await click('new');
    await choose('kind',kind);
    await fill('name',name);
    if(kind==='text'){
      await fill('body','您好，附上工业软件项目的相关经历。');
      await page.check('#auto');
    } else await page.setInputFiles('#file',file);
    await fill('words','Qt, 工业软件');
    await choose('assign','qt');
    await click('save');
    await page.waitForSelector('#editor',{state:'hidden'});
  };
  await add('桌面研发 · 自荐信','text');
  await add('三维视图演示','image',path.join(ROOT,'../icons/icon128.png'));
  await add('工业软件 · 项目包','zip',archive());
  await page.reload();
  await page.waitForFunction(()=>document.querySelectorAll('.listRow').length===3);
  await page.screenshot({path:path.join(ARTIFACTS,'studio-library.png')});
  await fill('query','自荐');
  assert.equal(await page.locator('.listRow').count(),1);
  await fill('query','');
  for(const width of [390,900,1280]){
    await page.setViewportSize({width,height:800});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'library width '+width);
  }
  await page.click('nav [data-view=matcher]');
  await fill('job','Qt 开发');
  assert.match(await page.innerText('#message'),/工业软件项目/);
  assert.equal(await page.locator('#picks .entry').count(),3);
  await page.screenshot({path:path.join(ARTIFACTS,'studio-match.png')});
  const snapshot=await page.evaluate(async()=>{
    const v=MaterialVault;
    const all=await v.list();
    const old=all.find(r=>r.kind==='text');
    await v.save(old);
    let stale=false;
    try{await v.remove(old);}catch{stale=true;}
    const backup=await v.backup();
    let refused=false;
    try{await v.restore(backup);}catch{refused=true;}
    return [stale,refused,(await v.list()).length,JSON.parse(await backup.text()).rows.length];
  });
  assert.deepEqual(snapshot,[true,true,3,3]);
  // 真实 MV3 存储、后台快照、BOSS 模拟列表。禁止网络。
  await panel.fill('#searchKeywords','UNLIMITED');
  await panel.waitForTimeout(600);
  await panel.click('#dryBtn');
  const dry=await waitForRunFinish(panel,0,true,20000);
  assert.equal(dry.materials.length,1);
  assert.ok(dry.candidates.length>0 && dry.candidates.every(c=>c.material?.name==='桌面研发 · 自荐信'));
  assert.equal((await getStorage(panel)).history.records.length,0);
  await panel.click('[data-tab="settings"]');
  await panel.fill('#dailyMax','1');
  await panel.click('#untilLimitBtn');
  const realMode=await waitForRunFinish(panel,dry.startedAt,false,25000);
  assert.equal(realMode.reason,'daily_limit_local');
  const history=(await getStorage(panel)).history;
  assert.equal(history.records.length,1);
  assert.equal(history.records[0].greetingText,'您好，附上工业软件项目的相关经历。');
  assert.equal(history.records[0].material.name,'桌面研发 · 自荐信');
  await panel.click('[data-tab="roles"]');
  await panel.selectOption('#rolePreset',{label:'视觉设计'});
  await panel.fill('#sampleTitle','视觉设计师');
  assert.match(await panel.innerText('#matchExplanation'),/视觉设计/);
  await panel.click('#saveRole');
  await panel.waitForFunction(()=>document.querySelectorAll('.role-option').length===4);
  await panel.click('[data-tab="filters"]');
  await panel.selectOption('#roleScope',{label:'视觉设计'});
  await panel.waitForTimeout(600);
  assert.match(await panel.innerText('#scopeNote'),/UI设计师/);

  // 隔离网页夹具由 Playwright 传递文档，不授予真实网站额外访问权。
  await context.route('https://jobs.example.test/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',
    body:'<h1>Qt 开发</h1><form method="post"><label>求职信<textarea></textarea></label><label>作品图<input type="file" accept="image/*"></label><label>项目包<input type="file" accept=".zip"></label><input type="password" disabled></form>'}));
  const form=await context.newPage();
  await form.goto('https://jobs.example.test/apply');
  await form.addScriptTag({content:fs.readFileSync(path.join(ROOT,'../studio/form.js'),'utf8')});
  assert.equal((await form.evaluate(()=>RecruitmentForm(null))).fields.length,0);
  await form.evaluate(()=>document.querySelector('[type=password]').remove());
  const changedField = await form.evaluate(()=>{
    const spec=RecruitmentForm(null);
    const [box,file]=[document.querySelector('textarea'),document.querySelector('[type=file]')];
    box.addEventListener('input',()=>file.setAttribute('aria-label','证件照'),{once:true});
    const response=RecruitmentForm({spec,entries:[
      {index:0,kind:'text',text:'模拟介绍'},
      {index:1,kind:'image',name:'demo.png',type:'image/png',data:'data:image/png;base64,YQ=='}
    ]});
    box.value='';file.removeAttribute('aria-label');
    return [!!response.error,file.files.length];
  });
  assert.deepEqual(changedField,[true,0],'填入中字段发生变化，不上传后续文件');
  const id=await page.evaluate(async()=> (await chrome.tabs.query({url:'https://jobs.example.test/*'}))[0].id);
  await page.exposeFunction('testDocument', async request=>form.evaluate(arg=>RecruitmentForm(arg),request));
  await page.goto(page.url().split('#')[0]+'?tab='+id);
  await page.waitForSelector('#scan');
  assert.equal(await page.inputValue('#scope'),'','站外表单不继承 BOSS 上一次选择的单一职业');
  await page.evaluate(()=>{
    chrome.scripting.executeScript=async options=>[{
      documentId:'fixture',result:await window.testDocument(options.args[0])}];
  });
  await click('scan');
  await page.waitForSelector('#maps select');
  for(const [i,select] of (await page.locator('#maps select').all()).entries()) await select.selectOption(String(i));
  await form.evaluate(()=>{document.querySelector('textarea').value='保留草稿';});
  await click('fill');
  await page.waitForFunction(()=>document.querySelector('#site').innerText.includes('未确认'));
  assert.deepEqual(await form.evaluate(()=>[document.querySelector('textarea').value,document.querySelector('[type=file]').files.length]),['保留草稿',0]);
  await form.evaluate(()=>{document.querySelector('textarea').value='';});
  await click('scan');
  await page.waitForSelector('#maps select');
  for(const [i,select] of (await page.locator('#maps select').all()).entries()) await select.selectOption(String(i));
  await click('fill');
  await page.waitForFunction(()=>document.querySelector('#site').innerText.includes('填入 3 份'));
  assert.deepEqual(await form.evaluate(()=>[document.querySelector('textarea').value,...[...document.querySelectorAll('[type=file]')].map(n=>n.files[0].name)]),
    ['您好，附上工业软件项目的相关经历。','icon128.png','demo.zip']);
  const restored=await page.evaluate(async()=>{
    const v=MaterialVault,backup=await v.backup();
    for(const r of await v.list())await v.remove(r);
    const restored=await v.restore(backup);
    return [restored.length,restored.every(r=>!r.enabled&&!r.auto),(await v.get(restored.find(r=>r.kind==='zip'))).size];
  });
  assert.deepEqual(restored,[3,true,100]);
}

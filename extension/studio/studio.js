(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const kit=ApplicationKit, vault=MaterialVault, P=BossProfiles;
  const target=Number(new URLSearchParams(location.search).get('tab'));
  let config,rows=[],editing=null,previewURL,timer,formView=null,libraryRevision=0,loaded=false,dirty=false,busy=false;
  const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.ceil(n/1024)+' KB':n+' B';
  const roleName=id=>id?(config.roleBook.items.find(r=>r.id===id)?.label||'职业已移除'):'跨职业';
  const badgeText={text:'Aa',image:'IMG',zip:'ZIP'};
  const typeNote=r=>r.kind==='text'?r.text.length+' 字':bytes(r.size);
  const el=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text!==undefined) node.textContent=text;
    if(cls) node.className=cls;
    return node;
  };
  function tell(message,bad=false) {
    if($('editor').open && bad){$('error').textContent=message;return;}
    clearTimeout(timer);
    $('status').textContent=message;
    $('status').classList.toggle('bad',bad);
    $('status').hidden=false;
    timer=setTimeout(()=>$('status').hidden=true,bad?9000:4200);
  }
  const act=fn=>async e=>{
    try{await fn(e);}catch(error){tell(error.message||'未能完成操作。',true);}
  };
  function button(text,fn,cls='link'){
    const b=el('button',text,cls);
    b.type='button';b.addEventListener('click',act(fn));
    return b;
  }
  function entry(row,info){
    const line=el('div',undefined,'entry'),name=el('div');
    name.append(el('strong',row.name),el('small',info));
    line.append(el('span',badgeText[row.kind],'badge '+row.kind),name);
    return line;
  }
  function view(id) {
    if(!['library','matcher','channels'].includes(id))return;
    document.querySelectorAll('main>section').forEach(s=>s.hidden=s.id!==id);
    for(const b of document.querySelectorAll('nav button')){
      if(b.dataset.view===id) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    if(id==='matcher') simulate();
    history.replaceState(null,'','#'+id);
  }
  function setOptions(id,first,includeOff=false){
    const node=$(id), previous=node.value;
    node.replaceChildren(new Option(first,''),...config.roleBook.items.filter(r=>includeOff||r.enabled)
      .map(r=>new Option(r.label+(r.enabled?'':' · 停用'),r.id)));
    if([...node.options].some(o=>o.value===previous)) node.value=previous;
  }
  async function refresh(){
    const version=++libraryRevision;
    const [index,local]=await Promise.all([vault.list(),chrome.storage.local.get('config')]);
    if(version!==libraryRevision)return;
    config=BossShared.normalizeConfig(local.config);
    rows=index.sort((a,b)=>b.updatedAt-a.updatedAt);
    setOptions('roleFilter','全部职业',true);
    setOptions('scope','自动匹配职业');
    if(!loaded) $('scope').value=target?'':config.roleBook.selected;
    loaded=true;
    render();
    simulate();
  }
  function render(){
    const term=$('query').value.trim().toLowerCase(),role=$('roleFilter').value,kind=$('kindFilter').value;
    const size=rows.reduce((n,r)=>n+(r.size||0),0);
    $('total').textContent=rows.length;
    $('usage').textContent=bytes(size)+' / 60 MB';
    $('meter').value=size;
    $('summary').replaceChildren(...Object.entries(kit.kinds).map(([key,label])=>{
      const b=button('',()=>{$('kindFilter').value=kind===key?'':key;render();},'');
      const info=el('div',label);
      info.append(el('strong',rows.filter(r=>r.kind===key).length));
      b.append(el('span',badgeText[key],'badge '+key),info);
      b.setAttribute('aria-pressed',String(kind===key));
      return b;
    }));
    const filtered=rows.filter(r=>(!role||role===r.role)&&(!kind||kind===r.kind)&&
      [r.name,r.fileName||'',roleName(r.role),...r.keywords].join(' ').toLowerCase().includes(term));
    $('listCount').textContent='显示 '+filtered.length+' / '+rows.length+' 份资料';
    $('empty').hidden=!!filtered.length;
    $('emptyTitle').textContent=rows.length?'没有找到匹配资料':'准备你的第一份资料';
    $('emptyText').textContent=rows.length?'尝试清除筛选条件，或者添加一条资料。':'已有岗位话术继续生效。添加资料后，可以先试算再启用。';
    $('first').textContent=rows.length?'清除筛选':'选择资料类型';
    $('list').replaceChildren(...filtered.map(r=>{
      const row=el('div',undefined,'listRow');
      const rules=el('div',roleName(r.role));
      rules.append(el('small',r.keywords.join(' · ')));
      const channel=el('div',kit.platforms[r.platform]?.label||'全部平台');
      if(r.auto) channel.append(el('small','BOSS 替换话术'));
      const enabled=r.enabled&&(!r.role||config.roleBook.items.some(x=>x.id===r.role&&x.enabled));
      const state=el('div');
      state.append(el('span',enabled?'已启用':r.enabled?'方案失效':'已停用','pill'+(enabled?'':' off')));
      const actions=el('div',undefined,'actions');
      actions.append(button('编辑',()=>edit(r)),button('下载',()=>download(r)));
      row.append(entry(r,typeNote(r)+' · 优先级 '+r.priority),rules,channel,state,actions);
      return row;
    }));
  }
  function exportFile(blob,name){
    const a=el('a');
    const url=URL.createObjectURL(blob);
    a.href=url;a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  async function download(row){
    const value=await vault.get(row);
    if(row.kind==='text') exportFile(new Blob([value],{type:'text/plain;charset=utf-8'}),row.name.replace(/[\\/:*?"<>|]/g,'_')+'.txt');
    else exportFile(value,row.fileName);
  }
  function showPreview(blob){
    if(previewURL) URL.revokeObjectURL(previewURL);
    $('imagePreview').replaceChildren();
    if(!blob)return;
    const img=el('img');img.alt='图片预览';img.src=previewURL=URL.createObjectURL(blob);
    $('imagePreview').append(img);
  }
  function fields(){
    const kind=$('kind').value, text=kind==='text';
    $('textField').hidden=!text;$('fileField').hidden=text;
    $('file').accept=kind==='zip'?'.zip':'.png,.jpg,.jpeg,.webp';
    $('fileNote').textContent=editing?.fileName?'当前文件 · '+editing.fileName+'，留空保留原文件':$('file').accept+' · 单份最多 10 MB';
    $('autoLine').hidden=!text||$('channel').value==='form';
    if($('autoLine').hidden)$('auto').checked=false;
    $('notice').textContent=text?'替换后使用完整正文，不附加原话术。并列或超长时暂停该岗位。':
      '图片和 ZIP 仅在明确确认后填入兼容表单。BOSS 自动投递不会发送这些文件。';
  }
  async function edit(r=null){
    editing=r;dirty=false;
    $('edit').reset();showPreview();$('error').textContent='';
    $('editorTitle').textContent=r?'编辑资料':'新建资料';
    $('delete').hidden=!r;
    $('kind').disabled=!!r;
    $('kind').value=r?.kind||$('kindFilter').value||'text';
    $('name').value=r?.name||'';$('body').value=r?.text||'';
    setOptions('assign','全部职业',true);
    $('assign').value=r?.role??$('roleFilter').value;
    $('channel').value=r?.platform||'all';
    $('words').value=r?.keywords.join('，')||'';
    $('exclude').value=r?.avoid.join('，')||'';
    $('priority').value=r?.priority??10;
    $('enabled').checked=r?.enabled??true;
    $('auto').checked=r?.auto??false;
    fields();
    $('editor').showModal();
    if(r?.kind==='image'){
      const blob=await vault.get(r);
      if(editing===r&&$('editor').open&&!$('file').files.length)showPreview(blob);
    }
  }
  function close(force=false){
    if(force||!busy&&(!dirty||confirm('放弃尚未保存的修改？'))){
      $('editor').close();showPreview();dirty=false;editing=null;
    }
  }
  async function mutate(operation,msg){
    if(busy)return;
    busy=true;
    $('save').disabled=$('delete').disabled=true;
    try{await operation();close(true);await refresh();tell(msg);}
    finally{busy=false;$('save').disabled=$('delete').disabled=false;}
  }
  async function save(e){
    e.preventDefault();
    const raw={id:editing?.id,revision:editing?.revision,name:$('name').value,kind:$('kind').value,
      text:$('body').value,role:$('assign').value,platform:$('channel').value,keywords:$('words').value,
      avoid:$('exclude').value,priority:$('priority').value,enabled:$('enabled').checked,auto:$('auto').checked};
    if(editing?.role && !$('assign').value && !config.roleBook.items.some(r=>r.id===editing.role))
      throw Error('原岗位方案已删除，请重新选择职业。');
    if(raw.auto&&raw.enabled&&!confirm('确认在 BOSS 后续新任务中用这段文字替换命中岗位的原交流词？'))return;
    await mutate(()=>vault.save(raw,$('file').files[0]),'资料已保存在本机。');
  }
  function simulate(){
    if(!config)return;
    const job={title:$('job').value.trim(),tags:P.split($('tags').value)};
    const book={items:config.roleBook.items,selected:$('scope').value};
    const platform=$('platform').value;
    const form=platform==='form';
    const base=P.choose(job,config.greeting.includeClosing,Infinity,book,true);
    const role=base?.id||'';
    const plan=kit.match(rows,job,role,platform);
    const text=form?plan.chosen.find(c=>c.row.kind==='text')?.row:kit.personalize(base,job,rows);
    $('role').textContent=base?.label || (job.title?'无唯一职业方案':'输入职位名开始匹配');
    $('why').textContent=base?'命中 '+base.hits.join('、'):'可在投递面板的「岗位与话术」中添加职业和关键词。';
    $('info').textContent=kit.platforms[platform].detail;
    $('formTools').hidden=!form;
    $('picks').replaceChildren();
    for(const c of plan.chosen){
      const line=entry(c.row,'命中 '+c.hits.join('、')+' · '+(c.available?(form?'可填入':c.row.auto?'允许替换':'仅预览'):'仅下载'));
      line.append(button('下载',()=>download(c.row)));
      $('picks').append(line);
    }
    for(const conflict of plan.conflicts) $('picks').append(el('p',kit.kinds[conflict.kind]+'并列，未代选 · '+conflict.names.join('、'),'warning'));
    if(!$('picks').childElementCount)$('picks').append(el('p','暂无匹配的资料。'));
    $('message').textContent=text?.text || (form?'未选择表单文字。':base?'存在自动文字冲突，跳过此岗位。':'未选用 BOSS 交流词。');
    $('resume').textContent=form?'表单模式只填入明确选择的资料。':base?
      '站内简历 · '+(base.resume||'按原有简历规则')+'　话术来源 · '+(text?.material?.name||(text?'岗位方案':'无')):'';
    drawMap(plan);
  }
  function drawMap(plan){
    $('maps').replaceChildren();
    $('fill').disabled=true;
    if(!formView)return;
    const spec=formView.spec;
    for(const {row} of plan.chosen){
      const select=el('select'),label=el('label',row.name+' · '+typeNote(row));
      select.dataset.row=row.id;
      select.append(new Option('不填入',''));
      spec.fields.forEach((f,i)=>{
        if(f.file!==(row.kind!=='text'))return;
        const option=new Option('表单 '+(f.form+1)+' · '+f.label+(f.busy?'（已有内容）':f.accept?' · '+f.accept:''),String(i));
        option.disabled=f.busy;
        select.append(option);
      });
      label.append(select);
      $('maps').append(label);
    }
    $('maps').onchange=()=>{
      $('fill').disabled=busy || ![...$('maps').querySelectorAll('select')].some(n=>n.value!=='');
    };
  }
  async function callForm(doc,request){
    const active=await chrome.tabs.get(target);
    const url=new URL(active.url);
    if(url.protocol!=='https:'||/(^|\.)zhipin\.com$/i.test(url.hostname)||active.pendingUrl||active.discarded||active.frozen)
      throw Error('仅支持加载完成的 HTTPS 企业招聘表单。BOSS 请使用投递面板。');
    const destination=doc?{tabId:target,documentIds:[doc]}:{tabId:target,frameIds:[0]};
    const results=await chrome.scripting.executeScript({target:destination,func:RecruitmentForm,args:[request||null]});
    if(results.length!==1 || !results[0].documentId || !results[0].result) throw Error('未能核实页面身份，停止填入。');
    if(results[0].result.error)throw Error(results[0].result.error);
    return results[0];
  }
  async function scan(){
    if(busy)return;
    formView=null;simulate();
    $('site').textContent='正在识别表单…';
    try{
      const r=await callForm();
      const spec=r.result;
      const site=new URL(spec.url).origin;
      $('site').textContent=site+' · '+spec.title+' · 可识别字段 '+spec.fields.length+' 个';
      if(!spec.fields.length)return;
      formView={spec,doc:r.documentId};
      $('job').value=spec.title;
      $('tags').value='';
      simulate();
    }catch(e){
      $('site').textContent='当前页面不支持或授权已失效，请从原招聘页的扩展图标重新打开。';
      throw e;
    }
  }
  async function fill(){
    if(busy||!formView)return;
    const {spec,doc}=formView;
    const selection=[...$('maps').querySelectorAll('select')].filter(el=>el.value!=='').map(n=>({
      index:Number(n.value),row:rows.find(r=>r.id===n.dataset.row)
    }));
    if(!selection.length)return;
    const names=selection.map(({index,row})=>row.name+' → '+spec.fields[index].label);
    const host=new URL(spec.url).origin;
    if(!confirm('向 '+host+' 的「'+spec.title+'」填入以下资料？\n\n'+names.join('\n')+'\n\n网页可能立即上传文件。扩展不点击提交。'))return;
    busy=true;$('fill').disabled=true;$('scan').disabled=true;
    try{
      const entries=[];
      for(const {index,row} of selection){
        const value=await vault.get(row);
        const data=row.kind==='text'?{text:value}:{data:await vault.dataURL(value),type:row.type,name:row.fileName};
        entries.push({index,kind:row.kind,...data});
      }
      const result=await callForm(doc,{spec,entries});
      $('site').textContent='已向 '+host+' 填入 '+result.result.count+' 份资料。请返回原页面检查并提交。';
      tell('已填入，尚未提交。');
    } catch(e){
      $('site').textContent='未确认完整填入。请先核对原页面，避免重复上传。';
      throw e;
    } finally{
      busy=false;$('scan').disabled=false;formView=null;simulate();
    }
  }
  async function init(){
    for(const b of document.querySelectorAll('nav button,[data-open]'))b.onclick=()=>view(b.dataset.view||b.dataset.open);
    for(const [id,platform] of Object.entries(kit.platforms)){
      const panel=el('div',undefined,'box pane');
      panel.append(el('span',platform.automatic?'后台自动化':'按次授权','pill'),el('h2',platform.label),el('p',platform.detail),
        el('p',platform.types.map(k=>kit.kinds[k]).join(' · ')+(platform.resume?' · 站内简历':'')),
        button('试算此平台 →',()=>{$('platform').value=id;view('matcher');}));
      $('adapters').append(panel);
    }
    $('new').onclick=act(()=>edit());
    $('first').onclick=act(()=>{
      if(!rows.length)return edit();
      $('query').value=$('kindFilter').value=$('roleFilter').value='';render();
    });
    for(const id of ['query','kindFilter','roleFilter'])$(id).oninput=render;
    for(const id of ['platform','scope','job','tags'])$(id).oninput=simulate;
    $('edit').onsubmit=act(save);
    $('edit').oninput=()=>{dirty=true;$('error').textContent='';};
    $('delete').onclick=act(()=>{if(confirm('从本机永久删除「'+editing.name+'」？正在执行的任务仍使用原快照。'))
      return mutate(()=>vault.remove(editing),'资料已删除。');});
    $('editor').oncancel=e=>{e.preventDefault();close();};
    for(const b of document.querySelectorAll('.close')) b.onclick=()=>close();
    $('kind').onchange=()=>{$('file').value='';showPreview();fields();};
    $('channel').onchange=fields;
    $('readTxt').onclick=()=>$('txt').click();
    $('txt').onchange=act(async()=>{
      const file=$('txt').files[0];$('txt').value='';
      if(!file)return;
      if(!/\.txt$/i.test(file.name)||file.size>16*1024)throw Error('请选择 16 KB 内的 UTF-8 TXT 文件。');
      const value=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).trim();
      if(!value||value.length>1500||value.includes('\0')) throw Error('请选择 1–1500 字的纯文本文件。');
      if($('body').value&&!confirm('使用文件内容替换当前正文？'))return;
      $('body').value=value;
      if(!$('name').value)$('name').value=file.name.slice(0,-4).slice(0,64);
      dirty=true;
    });
    $('file').onchange=act(async()=>{
      const file=$('file').files[0];showPreview();if(!file)return;
      const kind=$('kind').value;
      await kit.inspectFile(file,kind);
      if(!$('name').value)$('name').value=file.name.replace(/\.[^.]+$/,'').slice(0,64);
      if(kind==='image')showPreview(file);
    });
    $('backup').onclick=act(async()=>{
      if(!rows.length)throw Error('资料库为空。');
      if(confirm('备份包含所有文字和原始文件，未加密。请妥善保存，确认导出？'))
        exportFile(await vault.backup(),'投递资料-'+BossShared.todayKey(new Date())+'.json');
    });
    $('restore').onclick=()=>$('archive').click();
    $('archive').onchange=act(async()=>{
      const file=$('archive').files[0];$('archive').value='';
      if(!file||!confirm('导入备份？同名将取消整批导入，全部新增项默认停用。'))return;
      const saved=await vault.restore(file);
      await refresh();tell('已导入 '+saved.length+' 份未启用资料，请检查职业和关键词。');
    });
    $('scan').onclick=act(scan);$('fill').onclick=act(fill);
    $('scan').disabled=!target;
    $('site').textContent=target?'点击识别，只检查原页面的职位标题和字段结构。':'请从招聘网页的扩展图标打开「资料与平台」。';
    await refresh();
    if(target) $('platform').value='form';
    view(location.hash.slice(1)||(target?'matcher':'library'));
    const changes=new BroadcastChannel('vault');
    changes.onmessage=act(refresh);
    chrome.storage.onChanged.addListener((c,area)=>{if(area==='local'&&c.config) act(refresh)();});
    window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue='';}});
  }
  act(init)();
})();

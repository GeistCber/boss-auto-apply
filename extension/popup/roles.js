// 独立的方案编辑器。草稿、已保存方案和运行中的配置快照相互隔离。
window.BossRoleEditor = ({ state, saveConfig, switchTab }) => {
  const S = window.BossShared, P = S.profiles;
  const $ = id => document.getElementById(id);
  const fields = {label:'roleName', queries:'roleQueries', keywords:'roleKeywords', must:'roleMust',
    avoid:'roleAvoid', body:'roleBody', short:'roleShort', closing:'roleClosing', resume:'roleResume'};
  const lists = ['queries','keywords','must','avoid'];
  const templates = P.defaults();
  let saved, editing, dirty = false, armed = '', saving = false, conflict = null;
  const warn = (message, error = false) => {
    $('roleStatus').textContent = message;
    $('roleStatus').classList.toggle('error',error);
  };
  function draft() {
    const item = {id:editing, enabled:$('roleEnabled').checked};
    for (const [key,id] of Object.entries(fields)) item[key] = lists.includes(key) ? P.split($(id).value) : $(id).value.trim();
    return item;
  }
  function staged() {
    const row = draft();
    return saved.items.some(r=>r.id === row.id) ? saved.items.map(r=>r.id===row.id ? row : r) : [...saved.items, row];
  }
  function preview() {
    const book = {selected:'', items:staged()};
    const item = draft();
    const sample = {title:$('sampleTitle').value, tags:P.split($('sampleTags').value)};
    const compare = P.compare(sample,book,true);
    const match = P.choose(sample,$('includeClosing').checked,Infinity,book,true);
    const text = P.compose(item,$('includeClosing').checked);
    $('roleLength').textContent = item.body.length + ' / 1500';
    $('previewLength').textContent = text.length + ' 字符';
    $('messageText').textContent = text || '填写正文后在这里预览。';
    $('matchExplanation').textContent = match ? '自动匹配　' + match.label + ' · 命中 ' + match.hits.join('、') :
      compare[0]?.score ? '最高分相同，暂不选用话术。' : '当前示例没有命中启用的方案。';
    $('rankedRoles').replaceChildren(...compare.map(({role,reason}) => {
      const row = document.createElement('div'), score = document.createElement('b');
      score.textContent = reason;
      row.append(role.label || '新方案', score);
      return row;
    }));
    $('messageText').parentElement.querySelector('b').textContent = (item.label || '本方案') + ' · 预览';
  }
  function list() {
    $('roleList').replaceChildren(...saved.items.map(role=>{
      const b = document.createElement('button'), icon=document.createElement('em');
      b.type='button';
      b.className='role-option';
      b.dataset.id=role.id;
      b.setAttribute('aria-pressed',String(role.id===editing));
      icon.textContent=({qt:'Qt',cad:'C#',ai:'AI'})[role.id] || role.label.slice(0,2);
      const info=document.createElement('span'),label=document.createElement('b'),status=document.createElement('small');
      label.textContent=role.label;
      status.textContent=(role.enabled?'':'已停用 · ') + role.queries.length+' 搜索词 · '+role.keywords.length+' 关键词';
      info.append(label,status); b.append(icon, info);
      b.addEventListener('click',()=>{ if (canLeave()) open(role); });
      return b;
    }));
  }
  function open(role) {
    editing=role.id;
    $('editorTitle').textContent=role.label || '创建岗位方案';
    for (const [key,id] of Object.entries(fields)) $(id).value=lists.includes(key)?(role[key] || []).join(', '):role[key] || '';
    $('roleEnabled').checked=role.enabled!==false;
    $('sampleTitle').value=role.queries?.[0] || '';
    $('sampleTags').value=role.keywords?.slice(0,2).join(', ') || '';
    const preset=templates.some(r=>r.id===editing);
    $('resetRole').hidden=!preset;
    $('deleteRole').hidden=preset || !saved.items.some(r=>r.id===editing);
    dirty=false; armed=''; warn(''); list(); preview();
  }
  function canLeave(name) {
    if (!saving && (!dirty || name==='roles')) return true;
    warn('请先保存方案或撤销修改，再切换页面。',true);
    return false;
  }
  function renderScope(){
    const options = saved.items.filter(r=>r.enabled).map(r=>new Option(r.label,r.id));
    $('roleScope').replaceChildren(new Option('全部方案 · 自动匹配',''),...options);
    $('roleScope').value=saved.selected;
    summary();
  }
  function summary(){
    if (!saved) return;
    const r=saved.items.find(row=>row.id===saved.selected);
    const cities=state.config.search.cities.map(c=>c.city).join('、');
    $('scopeNote').textContent=r ? '仅搜索 ' + r.queries.join('、') + '，使用本方案的匹配规则和交流词。' :
      '使用下方搜索词，在 ' + saved.items.filter(i=>i.enabled).length + ' 个启用方案中自动选择话术。';
    $('searchKeywords').disabled=Boolean(r);
    $('searchKeywords').closest('.field').hidden=Boolean(r);
    $('launchSummary').textContent=(r?.label || '自动匹配')+' · '+cities+' · '+(r?.queries.length ?? S.deriveSearchKeywords(state.config).length)+' 个搜索词';
  }
  async function persist(items, selected, next) {
    if (saving) return;
    if (conflict) return warn('其他面板更新了方案。请保留需要的文字，再点撤销修改以读取新版本。', true);
    const book=P.normalize({items,selected});
    const error=P.validate(book);
    if(error) return warn(error,true);
    saving=true;
    const old=saved;
    try {
      saved=book;
      await saveConfig();
      renderScope();
      open(saved.items.find(i=>i.id===next) || saved.items[0]);
      warn('已保存，下次任务生效。');
    } catch(e) {
      saved=old;warn('保存失败，请重试。',true);
    } finally { saving=false; }
  }
  function init() {
    saved=P.normalize(state.config.roleBook);
    renderScope();
    open(saved.items.find(i=>i.id===saved.selected) || saved.items[0]);
    $('roleScope').addEventListener('change',()=>{
      saved={...saved,selected:$('roleScope').value};
      renderScope();
      open(saved.items.find(r=>r.id===saved.selected) || saved.items[0]);
    });
    $('editRoles').addEventListener('click',()=>switchTab('roles'));
    $('newRole').addEventListener('click',()=>{
      if(!canLeave()) return;
      open({id:crypto.randomUUID(),enabled:true}); dirty=true; $('roleName').focus();
    });
    $('tab-roles').addEventListener('input',e=>{
      if (!e.target.id.startsWith('sample')) {dirty=true; armed='';warn('草稿尚未保存');}
      preview();
    });
    $('includeClosing').addEventListener('change',preview);
    $('saveRole').addEventListener('click',()=>persist(staged(),saved.selected,editing));
    $('cancelRole').addEventListener('click',()=>{
      if (conflict) {saved=conflict;conflict=null;renderScope();}
      open(saved.items.find(i=>i.id===editing) || saved.items[0]);
    });
    $('resetRole').addEventListener('click',()=>{
      const item=templates.find(i=>i.id===editing);
      if(item){open(item);dirty=true;warn('已恢复预设草稿，保存后生效。');}
    });
    $('deleteRole').addEventListener('click',()=>{
      if(templates.some(i=>i.id===editing) || saving) return;
      if(armed!==editing){armed=editing;return warn('再次点击删除，移除此自定义方案。',true);}
      persist(saved.items.filter(i=>i.id!==editing),saved.selected,'');
    });
  }
  function sync(book) {
    if (!saved || saving || JSON.stringify(saved) === JSON.stringify(book)) return;
    if (dirty) {
      conflict=book;
      warn('其他面板更新了方案，请先保留需要的文字。',true);
      return;
    }
    saved=book;
    renderScope();
    open(saved.items.find(r=>r.id===saved.selected) || saved.items[0]);
  }
  return {init,summary,canLeave,sync,book:()=>conflict || saved || state.config.roleBook};
};

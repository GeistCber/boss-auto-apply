// 只在用户从扩展按钮授权的当前文档执行。读取字段结构，不读取用户已填写的内容。
function recruitmentForm(request) {
  'use strict';
  if(location.protocol!=='https:' || /(^|\.)zhipin\.com$/i.test(location.hostname)) return {error:'此页面不适用企业表单模式。'};
  const visible=el=>el.isConnected && el.getClientRects().length>0 && getComputedStyle(el).visibility==='visible' &&
    !el.matches(':disabled,[readonly],[aria-disabled=true]') && !el.closest('[hidden],[inert],[aria-hidden=true]');
  const clean=text=>String(text||'').replace(/\s+/g,' ').trim().slice(0,100);
  const labelOf=el=>clean(el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.placeholder || el.name);
  const fields=[];
  const controls=[];
  const pageTitle=clean(document.querySelector('h1')?.innerText || document.title);
  for (const el of document.querySelectorAll('textarea,input[type=file]')) {
    const form=el.form;
    if (!form || !visible(el) || el.hasAttribute('webkitdirectory') || form.querySelector('input[type=password]')) continue;
    const target=new URL(form.action || location.href,location.href);
    if(target.origin!==location.origin) continue;
    const label=labelOf(el);
    if(!label || /密码|验证码|身份证|证件照|护照|登录|password|captcha|passport/i.test(label)) continue;
    const file=el.type==='file';
    if(!/自荐|自我介绍|求职|应聘|作品|项目|附件|补充|简历|个人介绍|上传|cover.?letter|portfolio|resume|attach|application|introduction|work.?sample/i.test(label)) continue;
    fields.push({label,file,name:el.name,accept:file?el.accept:'',limit:file?-1:el.maxLength,
      busy:file?el.files.length>0:Boolean(el.value),form:Array.from(document.forms).indexOf(form),action:target.href,method:form.method});
    controls.push(el);
  }
  const spec={url:location.href,title:pageTitle,fields};
  if(!request) return spec;
  if (JSON.stringify(spec)!==JSON.stringify(request.spec) || !request.entries.length) return {error:'页面或字段发生变化，请重新识别。'};
  const used = new Set();
  const changes=[];
  let form;
  for(const entry of request.entries){
    const el=controls[entry.index], field=fields[entry.index];
    if(!el || field.busy || used.has(el) || (form && form!==el.form) || !visible(el)) return {error:'请在同一表单内为每份资料选择不同的空字段。'};
    used.add(el);
    form=el.form;
    if(!field.file){
      if(entry.kind!=='text'||!entry.text||field.limit>=0 && entry.text.length>field.limit) return {error:'文字长度或字段不匹配。'};
      changes.push({el,field,text:entry.text});
    }else{
      if(!entry.data || !['image','zip'].includes(entry.kind))return {error:'附件不存在。'};
      const accept=field.accept.toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
      if(accept.length&&!accept.some(s=>s===entry.type||s==='*/*'||s==='image/*'&&entry.kind==='image'||
        s.startsWith('.')&&entry.name.toLowerCase().endsWith(s))) return {error:'网页不接受该文件格式。'};
      const binary=atob(entry.data.slice(entry.data.indexOf(',')+1));
      const bytes=new Uint8Array(binary.length);
      for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
      const dt=new DataTransfer();
      dt.items.add(new File([bytes],entry.name,{type:entry.type}));
      changes.push({el,field,dt});
    }
  }
  function intact(c) {
    return visible(c.el)&&c.el.form===form && location.href===spec.url &&
      !form.querySelector('input[type=password]') && !c.el.hasAttribute('webkitdirectory') &&
      labelOf(c.el)===c.field.label && c.field.file===(c.el.type==='file') &&
      c.field.action===form.action && c.field.method===form.method && c.field.name===c.el.name &&
      pageTitle===clean(document.querySelector('h1')?.innerText||document.title);
  }
  for(const c of changes) {
    if(!intact(c) || (c.dt?c.el.files.length || c.el.accept!==c.field.accept:c.el.value || c.el.maxLength!==c.field.limit))
      return {error:'字段或页面发生变化，已停止，请核对原页面。'};
    if(c.dt) c.el.files=c.dt.files;
    else Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(c.el,c.text);
    c.el.dispatchEvent(new Event('input',{bubbles:true}));
    c.el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  if(changes.some(c=>!intact(c) || (c.dt ? c.el.files.length!==1 || c.el.files[0].name!==c.dt.files[0].name ||
    c.el.files[0].size!==c.dt.files[0].size : c.el.value!==c.text))) return {error:'页面未能回读所有字段，可能已有部分填入，请核对原页面。'};
  return {count:changes.length};
}
globalThis.RecruitmentForm=recruitmentForm;

// 从这两个 Markdown 源文件生成可离线阅读的 HTML 和带目录的 PDF。只使用隔离的无头 Edge。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../..');
const output=path.join(root,'output','pdf');
fs.mkdirSync(output,{recursive:true});
const version=JSON.parse(fs.readFileSync(path.join(root,'extension/manifest.json'),'utf8')).version;
const read=s=>fs.readFileSync(path.join(here,s),'utf8').replaceAll('\r','');
const image=name=>'data:image/png;base64,'+fs.readFileSync(path.join(here,name)).toString('base64');
const no=n=>String(n).padStart(2,'0');
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const inline=s=>esc(s).replace(/\x60([^\x60]+)\x60/g,'<code>$1</code>').replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/\[([^\]]+)\]\((https:\/\/[^)]+)\)/g,'<a target="_blank" rel="noopener" href="$2">$1</a>');
const figure=(src,caption)=>'<figure><img src="'+image(src)+'" alt="'+esc(caption)+'" tabindex="0">'+(caption?'<figcaption>'+inline(caption)+'</figcaption>':'')+'</figure>';
function convert(body){
 const lines=body.split('\n');
 let html='';
 const add=content=>{html+=content;};
 for(let i=0;i<lines.length;){
   const s=lines[i++].trim();
   if(!s)continue;
   if(s.startsWith('<!-- pair ')){
     const n=Number(s.split(' ')[2]);
     const right=lines.indexOf('<!-- right -->',i),end=lines.indexOf('<!-- /pair -->',right);
     assert.ok(right>i&&end>right);
     add('<div class="pair" style="--side:'+n+'%"><div>'+convert(lines.slice(i,right).join('\n'))+'</div><div>'+convert(lines.slice(right+1,end).join('\n'))+'</div></div>');
     i=end+1;
   }else if(s==='<!-- flow -->'){
     const steps=lines[i++].split(' / ');i++;
     add('<div class="flow">'+steps.map((str,j)=>'<div><b>'+no(j+1)+'</b>'+esc(str)+'</div>').join('')+'</div>');
   }else if(s.startsWith('\x60\x60\x60')){
     const lang=s.slice(3);const arr=[];
     while(i<lines.length&&!lines[i].startsWith('\x60\x60\x60'))arr.push(lines[i++]); i++;
     add('<pre><b>'+esc(lang)+'</b>'+esc(arr.join('\n'))+'</pre>');
   }else if(s.startsWith('![')){
     const m=s.match(/^!\[(.*?)\]\((.*?)\)/);add(figure(m[2],m[1]));
   }else if(s.startsWith('### ')){
     add('<h3>'+inline(s.slice(4))+'</h3>');
   }else if(s.startsWith('> ')){
     const warn=s.startsWith('> ! ');add('<aside class="'+(warn?'warning':'note')+'">'+inline(s.slice(warn?4:2))+'</aside>');
   }else if(s.startsWith('|')){
     const tr=row=>row.slice(1,-1).split('|').map(v=>v.trim());
     const labels=tr(s);i++;
     let table='<table><thead><tr>'+labels.map(l=>'<th>'+inline(l)+'</th>').join('')+'</tr></thead><tbody>';
     while(lines[i]?.startsWith('|')){
       const cells=tr(lines[i++]);assert.equal(cells.length,labels.length);
       table+='<tr>'+cells.map(l=>'<td>'+inline(l)+'</td>').join('')+'</tr>';
     }
     add(table+'</tbody></table>');
   }else if(/^(?:\d+\.|-) /.test(s)){
     const ordered=s[0]!=='-',tag=ordered?'ol':'ul';
     let list='<'+tag+'>',part=s;
     do {
       const m=part.match(/^(\d+\.|-) (.+)$/);
       list+='<li data-idx="'+m[1].replace('.','')+'">'+inline(m[2])+'</li>';
       if(!/^(?:\d+\.|-) /.test(lines[i]||''))break;
       part=lines[i++];
     }while(true);
     add(list+'</'+tag+'>');
   }else add('<p>'+inline(s)+'</p>');
 }
 return html;
}
const logo='<svg viewBox="0 0 52 52" aria-hidden="true"><rect width="52" height="52" rx="15" fill="currentColor"/><path d="M8 23 42 10 32 43l-8-13z" fill="#fff"/><path d="M42 10 24 30 18 27z" fill="#89cfbb"/></svg>';
function make(kind){
 const dev=kind==='developer', input=read(kind+'.md');
 const parts=input.split(/^## /m),[fullTitle,subtitle,desc]=parts.shift().split('\n').filter(Boolean);
 const name=fullTitle.substring(2),title=dev?'开发接手指南':'个人版操作手册';
 const pages=parts.map(p=>{
   const [info,...lines]=p.split('\n'),[group,head]=info.split('｜');
   return {group,head,body:convert(lines.join('\n'))};
 });
 const total=pages.length+2;
 const header=(n,label)=>'<header><a href="#p02">'+logo+'投递工作台　<span>/　'+title+'</span></a><b>'+label+'　·　'+no(n)+'</b></header>';
 const footer=n=>'<footer><a href="#p02">返回目录</a><span>EDGE　 /　 V'+version+'</span><b>'+no(n)+'　/　'+total+'</b></footer>';
 const paper=(n,label,h,inner)=>'<section class="sheet" id="p'+no(n)+'" data-page="'+n+'">'+header(n,label)+'<div class="story"><h2>'+h+'</h2>'+inner+'</div>'+footer(n)+'</section>';
 const routes=dev?[[3,'首次接手','启动与架构'],[8,'开发示例','新增职业与匹配'],[16,'上线前','回归与发行']]:[[5,'已安装','从大面板开始'],[3,'首次安装','从 ZIP 开始'],[9,'先练一遍','仅筛选，不发送']];
 const front='<section class="sheet cover" id="p01"><div class="band">'+logo+'<b>投递工作台</b><small>'+ (dev?'DEVELOPER GUIDE':'USER GUIDE')+'</small></div>'+
 '<div class="intro"><div class="tag">MICROSOFT EDGE　 /　 '+(dev?'MANIFEST V3':'WINDOWS')+'</div><h1>'+title+'</h1><p>'+inline(desc)+'</p></div>'+
 (dev?'<div class="devmap"><div class="line"><b>UI</b><strong>popup</strong><span>用户配置</span></div><i>↓</i><div class="line mid"><b>MV3</b><strong>background</strong><span>任务与状态</span></div><i>↓</i><div class="line"><b>DOM</b><strong>content　/　chat</strong><span>页面与回执</span></div></div>':'<div class="frontshot">'+figure('images/home.png','')+'</div>')+
 '<div class="routes">'+routes.map(([n,t,s])=>'<a href="#p'+no(n)+'"><small>第 '+no(n)+' 页　↗</small><strong>'+t+'</strong>'+s+'</a>').join('')+'</div>'+
 '<div class="base">'+subtitle+'</div></section>';
 const index=paper(2,'导航','阅读目录','<p>'+(dev?'按目标选章节。所有源码路径相对于项目根目录，默认命令在 PowerShell 中执行。':'点击标题跳到相应页。截图中的编号对应旁边的操作说明，网页版可点图放大。')+'</p><div class="toc">'+pages.map((r,i)=>'<a href="#p'+no(i+3)+'"><span>'+r.group+'</span><b>'+r.head+'</b><em>'+no(i+3)+'</em></a>').join('')+'</div><aside>'+(dev?'代码示例使用本地样例。身份、发送授权和结果核验应分别测试，提交结果未知时保留操作记录。':'截图来自个人版安装包及独立 Edge 环境。职位、回执、额度和企业表单使用模拟数据。图中的按钮或编号不可实际投递。')+'</aside>');
 return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+name+' · '+version+'</title><style>'+read('book.css')+'</style></head><body class="'+kind+'"><nav><a href="#p01">封面</a><a href="#p02">目录</a><button id="print">打印 / 存为 PDF</button></nav><main>'+front+index+
 pages.map((p,i)=>paper(i+3,p.group,p.head,p.body)).join('')+'</main><dialog><button>关闭　×</button><img alt="放大的操作截图"></dialog><script>'+read('reader.js')+'</script></body></html>';
}
const edge=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if(!edge)throw Error('找不到本机 Edge');
const browser=await chromium.launch({executablePath:edge,headless:true,args:['--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server']});
try{
 for(const kind of ['user','developer']){
  const filename=kind==='user'?'个人版操作手册':'开发接手指南';
  const file=path.join(output,filename+'-v'+version);
  const html=make(kind);
  const page=await browser.newPage({offline:true,viewport:{width:1100,height:1380}});
  await page.emulateMedia({media:'print'});
  await page.setContent(html);
  await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images).filter(n=>n.src).map(n=>n.decode()));});
  const layout=await page.evaluate(()=>{
    const report=[];
    for(const p of document.querySelectorAll('.sheet:not(.cover)')){
      const section=p.querySelector('.story'),f=p.querySelector('footer');
      const bottom=()=>f.getBoundingClientRect().top-section.getBoundingClientRect().bottom;
      let step=0;
      for(;step<42;step++){
        const t=step/41;
        p.style.setProperty('--size',(17.3-3.45*t).toFixed(2)+'px');
        p.style.setProperty('--gap',(20-10.8*t).toFixed(2)+'px');
        p.style.setProperty('--height',(1.76-.25*t).toFixed(3));
        p.style.setProperty('--cell',(11.2-6.2*t).toFixed(2)+'px');
        if(bottom()>19) break;
      }
      report.push([p.dataset.page,step,Math.floor(bottom()),p.scrollWidth-p.clientWidth]);
    }
    return report;
  });
  console.log(kind,layout.map(([n,s,gap,w])=>n+'/'+s+'/'+gap+(w>1?' W'+w:'')).join(' '));
  if(layout.some(([,s,gap,w])=>gap<10||w>1))throw Error('版面超出页边界');
  const valid=await page.evaluate(()=>Array.from(document.querySelectorAll('a[href^="#"]')).every(a=>document.querySelector(a.hash)));
  assert.ok(valid,'目录链接有误');
  await page.pdf({path:file+'.pdf',printBackground:true,preferCSSPageSize:true,tagged:true,outline:true});
  fs.writeFileSync(file+'.html','<!doctype html>\n'+await page.evaluate(()=>document.documentElement.outerHTML));
  await page.emulateMedia({media:'screen'});
  await page.setViewportSize({width:390,height:844});
  const overflow=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
  console.log(filename,'mobile',overflow);
  if(overflow[0]>overflow[1]+2)throw Error('手机宽度溢出');
  await page.close();
 }
}finally{await browser.close()}

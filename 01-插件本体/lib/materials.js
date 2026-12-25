// 平台能力及匹配策略。此模块不触碰 DOM、浏览器权限或文件内容。
(function (root) {
  'use strict';
  const P = root.BossProfiles || require('./profiles.js');
  const platforms = Object.freeze({
    boss: { label:'BOSS 直聘', automatic:true, types:['text'], resume:true,
      detail:'快速投递并发送固定开场白，后续由你在手机上沟通。图片、ZIP 仅在资料库内备选。' },
    form: { label:'企业招聘表单', automatic:false, types:['text','image','zip'], resume:false,
      detail:'在当前 HTTPS 招聘页识别标准表单。确认后填入自荐文字及作品附件，由你在原站提交。' }
  });
  const kinds = {text:'文字',image:'图片',zip:'ZIP'};
  const norm = s => String(s || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const limit = 10 * 1024 * 1024;
  function validate(raw) {
    if (!Object.hasOwn(kinds, raw.kind) || !['all',...Object.keys(platforms)].includes(raw.platform))
      throw Error('请选择支持的资料类型和平台。');
    const name = String(raw.name || '').trim();
    const keywords=P.split(raw.keywords), avoid=P.split(raw.avoid);
    if (!name || name.length>64 || !keywords.length) throw Error('请填写资料名称及至少一个关键词。');
    if ([keywords,avoid].some(list=>list.length>40 || list.some(w=>w.length>60)))
      throw Error('每组最多 40 个关键词，每个最多 60 字。');
    if (keywords.some(k=>avoid.map(norm).includes(norm(k)))) throw Error('匹配词和排除词不能相同。');
    const role=String(raw.role||''), priority=Number(raw.priority);
    if ((role && !/^[a-z0-9_-]{1,80}$/i.test(role)) || !Number.isInteger(priority) || priority<0 || priority>99)
      throw Error('请检查岗位方案和优先级（0–99）。');
    const text=raw.kind==='text'?String(raw.text || '').trim():'';
    if (raw.kind==='text' && (!text || text.length>1500)) throw Error('请填写 1–1500 字正文。');
    return {name,kind:raw.kind,role,priority,platform:raw.platform,keywords,avoid,text,enabled:raw.enabled===true,
      auto:raw.kind==='text' && raw.platform!=='form' && raw.auto===true};
  }
  function match(rows,job,role,platform,automatic=false) {
    if(!Object.hasOwn(platforms,platform)) throw Error('未知平台，未选择资料。');
    const title=norm(job.title), tags=norm((job.tags||[]).join(' '));
    const includes = word => P.literal(title,word) || P.literal(tags,word);
    const chosen=[], conflicts=[];
    for(const kind of Object.keys(kinds)){
      if(automatic && !platforms[platform].types.includes(kind)) continue;
      const rank=[];
      for(const r of rows){
        if(!r.enabled || kind!==r.kind || (r.role && r.role!==role) ||
          (r.platform!=='all' && r.platform!==platform) || (automatic && !r.auto) ||
          r.avoid.some(includes)) continue;
        const hits=r.keywords.filter(includes);
        if(!hits.length) continue;
        const score=r.priority*100000 + (r.role?10000:0) + (r.platform===platform?5000:0) +
          hits.filter(w=>P.literal(title,w)).length*100 + hits.length;
        rank.push({row:r,hits,score,available:platforms[platform].types.includes(kind)});
      }
      rank.sort((a,b)=>b.score-a.score);
      if(rank.length && rank[0].score===rank[1]?.score) {
        conflicts.push({kind,names:rank.filter(i=>i.score===rank[0].score).map(i=>i.row.name)});
      } else if(rank.length) chosen.push(rank[0]);
    }
    return {chosen,conflicts};
  }
  // BOSS 后台仅获取用户明确启用的文字。任何附件都不进入自动外发通道。
  function personalize(base,job,rows,maxLength=Infinity) {
    if(!base || !rows?.length) return base;
    const plan = match(rows,job,base.id,'boss',true);
    if(plan.conflicts.length) return null;
    const pick=plan.chosen[0];
    if(!pick) return base;
    const {id,name,text,revision}=pick.row;
    if(!text || text.length>maxLength) return null;
    return {...base,text,shortened:false,material:{id,name,revision,hits:pick.hits}};
  }
  const types={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',zip:'application/zip'};
  async function inspectFile(file,kind) {
    const ext=file?.name?.toLowerCase().split('.').pop();
    if(!file || !Object.hasOwn(types,ext) || (kind==='image' ? ext==='zip' : kind!=='zip'||ext!=='zip') ||
      !/^[^\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]{1,160}\.[a-z0-9]+$/i.test(file.name))
      throw Error('文件名或类型不正确。支持 PNG、JPG、WebP 和 ZIP。');
    if(!file.size || file.size>limit) throw Error('文件为空或超过 10 MB。');
    const b=new Uint8Array(await file.slice(0,16).arrayBuffer());
    const starts=(...bytes)=>bytes.every((v,i)=>b[i]===v);
    const isImage=ext==='png'?starts(137,80,78,71,13,10,26,10):ext==='webp'?
      starts(82,73,70,70)&&String.fromCharCode(...b.slice(8,12))==='WEBP':starts(255,216,255);
    if(kind==='zip'){
      // 只检查容器头和中央目录边界，永不解压或执行内部文件。
      if(!starts(80,75,3,4)) throw Error('请使用非空、完整的 ZIP 文件。');
      const tail=new DataView(await file.slice(-65557).arrayBuffer());
      let valid=false;
      for(let i=tail.byteLength-22;i>=0;i--){
        if(tail.getUint32(i,true)!==0x06054b50 || i+22+tail.getUint16(i+20,true)!==tail.byteLength) continue;
        const offset=tail.getUint32(i+16,true), length=tail.getUint32(i+12,true);
        if(tail.getUint16(i+10,true)>0 && length>=46 && offset+length===file.size-tail.byteLength+i) {
          const central=new DataView(await file.slice(offset,offset+4).arrayBuffer());
          valid=central.getUint32(0,true)===0x02014b50;
        }
        break;
      }
      if(!valid) throw Error('ZIP 中央目录不完整或格式不受支持。');
    } else if(!isImage) throw Error('图片内容与扩展名不一致。');
    return {fileName:file.name,size:file.size,type:types[ext]};
  }
  const api={platforms,kinds,validate,match,personalize,inspectFile,limit};
  root.ApplicationKit=api;
  if(typeof module!=='undefined'&&module.exports) module.exports=api;
})(globalThis);

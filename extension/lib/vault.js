// 单次交易共同写入索引与文件。业务端只读取索引，二进制不进入运行日志。
(() => {
  'use strict';
  const kit=globalThis.ApplicationKit;
  const MAX=60*1024*1024;
  const req=r=>new Promise((resolve,reject)=>{
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
  let connection;
  async function open(){
    if(!connection) connection=new Promise((resolve,reject)=>{
      const r=indexedDB.open('apply-materials',1);
      r.onupgradeneeded=()=>{
        r.result.createObjectStore('items',{keyPath:'id'});
        r.result.createObjectStore('files');
      };
      r.onsuccess=()=>{
        const db=r.result;
        db.onversionchange=()=>{db.close();connection=null;};
        resolve(db);
      };
      r.onerror=()=>reject(r.error);
    }).catch(e=>{connection=null;throw e;});
    return connection;
  }
  async function tx(write,fn){
    const db=await open();
    const t=db.transaction(['items','files'],write?'readwrite':'readonly');
    const done=new Promise((resolve,reject)=>{
      t.oncomplete=resolve;
      t.onabort=()=>reject(t.error||Error('本地写入失败，旧数据已保留。'));
    });
    try{
      const result=await fn(t.objectStore('items'),t.objectStore('files'));
      await done;
      return result;
    } catch(e){
      try{t.abort();}catch{}
      await done.catch(()=>{});
      throw e;
    }
  }
  function list(){return tx(false,items=>req(items.getAll()));}
  async function get(row){
    return tx(false,async(items,files)=>{
      const current=await req(items.get(row.id));
      if(!current || row.revision!==current.revision) throw Error('资料已更新，请重新选择。');
      if(row.kind==='text') return current.text;
      const file=await req(files.get(row.id));
      if(!file || file.size!==current.size) throw Error('文件内容缺失，请重新添加。');
      return file;
    });
  }
  async function prepare(raw,file){
    const item=kit.validate(raw);
    if(file && item.kind!=='text'){
      const info=await kit.inspectFile(file,item.kind);
      if(item.kind==='image'){
        const image=await createImageBitmap(file);
        const pixels=image.width*image.height;
        image.close();
        if(pixels>24000000) throw Error('图片超过 2400 万像素，请缩小后再添加。');
      }
      Object.assign(item,info);
    }
    return {item,file,id:raw.id,revision:raw.revision};
  }
  const notify=()=>{const channel=new BroadcastChannel('vault');channel.postMessage('changed');channel.close();};
  async function write(entries){
    const result=await tx(true,async(items,files)=>{
      const rows=new Map((await req(items.getAll())).map(r=>[r.id,r]));
      const saved=[];
      for(const {item,id,revision,file} of entries){
        const old=rows.get(id);
        if(id && (!old || revision!==old.revision)) throw Error('其他窗口已更新这条资料，请刷新后重试。');
        if(old && old.kind!==item.kind) throw Error('修改类型请新建资料。');
        if(Array.from(rows.values()).some(r=>r.id!==id && r.name===item.name)) throw Error('资料名称重复，请更换名称。');
        if(item.kind!=='text' && !file && !old) throw Error('请先选取文件。');
        const row={...old,...item,id:id||crypto.randomUUID(),revision:(old?.revision||0)+1,updatedAt:Date.now()};
        rows.set(row.id,row);
        if(rows.size>200 || Array.from(rows.values()).reduce((sum,r)=>sum+(r.size||0),0)>MAX)
          throw Error('本机资料库最多 200 条，文件总量不能超过 60 MB。');
        if(file && item.kind!=='text') files.put(file.slice(0,file.size,item.type),row.id);
        items.put(row);
        saved.push(row);
      }
      return saved;
    });
    notify();
    return result;
  }
  async function save(raw,file){return (await write([await prepare(raw,file)]))[0];}
  async function remove(row){
    await tx(true,async(items,files)=>{
      const current=await req(items.get(row.id));
      if(!current || current.revision!==row.revision) throw Error('资料已更改，取消删除。');
      files.delete(row.id);items.delete(row.id);
    });
    notify();
  }
  const dataURL=blob=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
  async function backup(){
    const rows=await list();
    for(const row of rows) if(row.kind!=='text') row.data=await dataURL(await get(row));
    return new Blob([JSON.stringify({format:'apply.materials.1',rows})],{type:'application/json'});
  }
  async function restore(archive){
    if(!archive || archive.size>90*1024*1024) throw Error('请选择 90 MB 以内的资料库备份。');
    const doc=JSON.parse(await archive.text());
    if(doc?.format!=='apply.materials.1'||!Array.isArray(doc.rows)||!doc.rows.length||doc.rows.length>200)
      throw Error('备份格式或数量无效。');
    const entries=[];
    for(const row of doc.rows){
      let file=null;
      if(row.kind!=='text'){
        if(typeof row.data!=='string'||!/^data:(image\/(jpeg|png|webp)|application\/zip);base64,/.test(row.data)||
          row.data.length>14*1024*1024) throw Error('备份附件无效。');
        const binary=atob(row.data.slice(row.data.indexOf(',')+1));
        const bytes=new Uint8Array(binary.length);
        for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
        file=new File([bytes],row.fileName);
      }
      entries.push(await prepare({...row,enabled:false,auto:false,id:null},file));
    }
    return write(entries);
  }
  globalThis.MaterialVault={list,save,get,remove,backup,restore,dataURL,MAX};
})();

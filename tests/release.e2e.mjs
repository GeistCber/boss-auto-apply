import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root=path.resolve('.');
const version=JSON.parse(fs.readFileSync('package.json')).version;
const edge=['C:\\Program Files (x86)','C:\\Program Files'].map(dir=>path.join(dir,'Microsoft','Edge','Application','msedge.exe')).find(f=>fs.existsSync(f));
assert.ok(edge);
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'apply-studio-check-'));
const seen=new Set();
try{
  for(const edition of ['boss-auto-apply','apply-studio-public']){
    const candidates=fs.readdirSync('dist').filter(p=>p.startsWith(edition+'-'+version)&&p.endsWith('.zip'))
      .map(f=>path.join(root,'dist',f)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
    const packed=candidates[0];assert.ok(packed,'请先运行两个打包脚本');
    const bundle=path.join(stage,edition);
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:TEST_ZIP,$env:TEST_DIRECTORY)'],
      {windowsHide:true,env:{...process.env,TEST_ZIP:packed,TEST_DIRECTORY:bundle}});
    const publicBuild=edition==='apply-studio-public';
    const manifest=JSON.parse(fs.readFileSync(path.join(bundle,'manifest.json')));
    assert.equal(manifest.version,version);
    assert.equal(!manifest.key,publicBuild);
    assert.deepEqual(manifest.host_permissions,['https://www.zhipin.com/*','https://*.zhipin.com/*']);
    for(const name of fs.readdirSync(bundle,{recursive:true})){
      const file=path.join(bundle,name);
      if(fs.statSync(file).isDirectory())continue;
      const source=publicBuild&&['manifest.json','lib/edition.js'].includes(name.replaceAll('\\','/'))?'scripts/public':'extension';
      assert.ok(fs.readFileSync(file).equals(fs.readFileSync(path.join(source,name))),'有未打包变更 '+name);
    }
    const ctx=await chromium.launchPersistentContext(bundle+'-user',{headless:true,executablePath:edge,
      args:['--disable-extensions-except='+bundle,'--load-extension='+bundle,'--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server','--disable-features=msEdgeFirstRunExperience']});
    try{
      await ctx.setOffline(true);
      const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
      const id=new URL(sw.url()).host;
      assert.ok(!seen.has(id));seen.add(id);
      const panel=await ctx.newPage(),errors=[];
      ctx.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
      panel.on('pageerror',e=>errors.push(e.message));
      await panel.setViewportSize({width:480,height:600});
      await panel.goto('chrome-extension://'+id+'/popup/popup.html');
      await panel.waitForSelector('#untilLimitBtn:enabled',{timeout:8000});
      assert.ok(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const data=await panel.evaluate(async()=>chrome.storage.local.get(null));
      assert.equal(data.config.enabled,false);
      assert.equal(data.runState.active,false);
      assert.equal(data.history.records.length,0);
      assert.equal(JSON.stringify(data.config).includes('第一段实习'),!publicBuild);
      assert.equal(await panel.locator('#rolePreset option').count(),9);
      const pending=ctx.waitForEvent('page');
      await panel.click('#openStudio');
      const studio=await pending;
      await studio.waitForSelector('#first',{timeout:8000});
      await studio.click('[data-view=channels]');
      assert.equal(await studio.locator('#adapters .pane').count(),2);
      assert.deepEqual(errors,[]);
      console.log(edition,'验证通过',version);
    } finally {await ctx.close();}
  }
}finally{
  const absolute=fs.realpathSync(stage);
  assert.equal(path.dirname(absolute),fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(absolute).startsWith('apply-studio-check-'));
  fs.rmSync(absolute,{recursive:true,force:true,maxRetries:4});
}

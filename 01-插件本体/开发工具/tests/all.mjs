// 全量检查只在独立 Edge 配置和本地模拟页面运行，不安装或删除用户计划任务。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const base = fileURLToPath(new URL('../',import.meta.url));
const output = path.join(base,'tests','artifacts');
fs.mkdirSync(output,{recursive:true});
const report = {version:JSON.parse(fs.readFileSync(path.join(base,'package.json'))).version,
  startedAt:new Date().toISOString(), environment:'isolated-offline', stages:[]};
const record=()=>fs.writeFileSync(path.join(output,'quality.json'),JSON.stringify(report,null,2));
const env={...process.env,E2E_HEADED:'0',E2E_KEEP_PROFILE:'0'};
function run(name,exe,args,timeout=180000) {
  const start=Date.now();
  const r=spawnSync(exe,args,{cwd:base,env,windowsHide:true,timeout,encoding:'utf8',maxBuffer:4*1024*1024});
  const ok=r.status===0&&!r.error;
  const result={name,ok,ms:Date.now()-start};
  if(r.error)result.error=r.error.code;
  report.stages.push(result);record();
  console.log(ok?'PASS':'FAIL',name,result.ms+'ms');
  if(!ok) console.error(((r.stdout||'')+'\n'+(r.stderr||'')).slice(-2200));
  return ok;
}
const ps=(name,script,...args)=>run(name,'powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/'+script+'.ps1',...args]);
ps('entry','open-setup','-CheckOnly');
run('scripts syntax','powershell.exe',['-NoProfile','-NonInteractive','-Command',
  'foreach($s in Get-ChildItem -LiteralPath scripts -Filter *.ps1){$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($s.FullName,[ref]$null,[ref]$errors);if($errors){throw $errors[0]}}']);
run('unit',process.execPath,['--test',...fs.readdirSync(path.join(base,'tests')).filter(n=>n.endsWith('.test.cjs')).map(n=>'tests/'+n)]);
for(const args of ['--quality','--profiles','--studio','--quick','--goal','--single','--follow','--follow --newest',
  '--audit','--audit --retry','--quota','--until-limit','--handoff','--recovery','--switch','--redirect','']){
  run(args||'integrated',process.execPath,['tests/e2e.extension.mjs',...args.split(' ').filter(Boolean)],args?180000:300000);
}
const privateOK=ps('pack personal','pack-extension');
const publicOK=ps('pack public','pack-extension','-Public');
if(privateOK&&publicOK) run('release',process.execPath,['tests/release.e2e.mjs']);
report.finishedAt=new Date().toISOString();
report.ok=report.stages.every(s=>s.ok)&&report.stages.length===23;
record();
if(!report.ok)process.exitCode=1;
console.log('Passed '+report.stages.filter(s=>s.ok).length+'/'+report.stages.length);

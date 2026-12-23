param([switch]$CheckOnly)
$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$extensionDir = Join-Path $projectRoot "extension"

$manifest = Get-Content -LiteralPath (Join-Path $extensionDir "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($file in @($manifest.background.service_worker, $manifest.action.default_popup, 'popup/roles.js', 'popup/workspace.css', 'lib/profiles.js', 'lib/follow.js', 'lib/watchdog.js', 'lib/materials.js', 'lib/vault.js', 'studio/index.html', 'studio/studio.css', 'studio/studio.js', 'studio/form.js') + @($manifest.content_scripts | ForEach-Object { $_.js })) {
  if (-not (Test-Path -LiteralPath (Join-Path $extensionDir $file) -PathType Leaf)) {
    throw "缺少扩展文件 $file"
  }
}
Write-Host "BOSS 自动投递助手 v$($manifest.version)"
Write-Host "1. 在 Edge 扩展页打开右上角「开发人员模式」。"
Write-Host "2. 已安装请点击「重新加载」。首次加载请选择解压缩的目录 $extensionDir"
Write-Host "3. 把「BOSS 自动投递助手」固定到工具栏，打开弹窗设置条件。"
Write-Host "4. 点「仅筛选」预览岗位。准备好真实沟通后点「一键投到上限」，或点右侧的定量按钮。"

$edgeCandidates = @(
  (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe")
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
$edge = $edgeCandidates | Select-Object -First 1

if ($CheckOnly) {
  if (-not $edge) { throw "未找到 Microsoft Edge" }
  Write-Host "已检查扩展入口与 Edge 路径，未启动窗口。"
  return
}
if ($edge) {
  Start-Process -FilePath $edge -ArgumentList "edge://extensions"
} else {
  Write-Host "未找到 Microsoft Edge，请手动打开 edge://extensions。"
}
Start-Process explorer.exe -ArgumentList "/select,`"$extensionDir\manifest.json`""

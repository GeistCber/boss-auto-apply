param([switch]$Public)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'extension'
$manifest = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+(\.\d+){1,3}$') { throw '无效的扩展版本号' }
$out = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$prefix=if ($Public) {'apply-studio-public'} else {'boss-auto-apply'}
$zip = Join-Path $out "$prefix-$version.zip"
if (Test-Path -LiteralPath $zip) {
  $zip = Join-Path $out "$prefix-$version-$(Get-Date -Format 'yyyyMMdd-HHmmss').zip"
}
# 仅打包扩展运行文件，不包含真实会话、测试产物或工作区配置。
$files = @('manifest.json', 'background.js', 'popup/popup.html', 'popup/popup.js', 'popup/popup.css',
  'popup/workspace.css', 'popup/roles.js', 'lib/edition.js', 'lib/profiles.js',
  'lib/materials.js','lib/vault.js','studio/index.html','studio/studio.css','studio/studio.js','studio/form.js',
  'lib/shared.js', 'lib/follow.js', 'lib/watchdog.js', 'content/content.js', 'content/chat.js',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png')
$entries=@{}
foreach ($name in $files) {
  $entries[$name]=Join-Path $source $name
  if ($Public -and ($name -in 'lib/edition.js','manifest.json')) {
    $entries[$name]=Join-Path (Join-Path $PSScriptRoot 'public') $name
  }
  if (-not (Test-Path -LiteralPath $entries[$name] -PathType Leaf)) { throw "缺少文件 $name" }
  if ($Public -and $name -notlike '*.png' -and (Select-String -LiteralPath $entries[$name] -Pattern '第一段实习|第二段实习|手绘5条|两段实习|制作成了演示视频|BEGIN PRIVATE KEY' -Quiet)) { throw "含有个人版内容 $name" }
}
if ($Public) {
  $publicManifest = Get-Content -LiteralPath $entries['manifest.json'] -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($publicManifest.version -ne $version -or $publicManifest.key) {throw '通用版版本或扩展标识有误'}
}
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  foreach ($name in $files) {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entries[$name], $name) | Out-Null
  }
} finally { $archive.Dispose() }
$verify = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  if ($verify.Entries.Count -ne $files.Count) { throw '文件数不匹配' }
  foreach ($name in $files) {
    $sourceStream = [IO.File]::OpenRead($entries[$name])
    $stream = $verify.GetEntry($name).Open()
    $hash = [System.Security.Cryptography.SHA256]::Create()
    try {
      $expected = [BitConverter]::ToString($hash.ComputeHash($sourceStream))
      $actual = [BitConverter]::ToString($hash.ComputeHash($stream))
      if ($expected -ne $actual) { throw "校验失败 $name" }
    } finally { $stream.Dispose(); $sourceStream.Dispose(); $hash.Dispose() }
  }
} finally { $verify.Dispose() }
Write-Host "已打包并校验 $($files.Count) 个文件：$zip"

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'extension'
$manifest = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+(\.\d+){1,3}$') { throw '无效的扩展版本号' }
$out = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$zip = Join-Path $out "boss-auto-apply-$version.zip"
if (Test-Path -LiteralPath $zip) {
  $zip = Join-Path $out "boss-auto-apply-$version-$(Get-Date -Format 'yyyyMMdd-HHmmss').zip"
}
# 仅打包扩展运行文件，不包含真实会话、测试产物或工作区配置。
$files = @('manifest.json', 'background.js', 'popup/popup.html', 'popup/popup.js', 'popup/popup.css',
  'popup/workspace.css', 'popup/roles.js', 'lib/profiles.js',
  'lib/shared.js', 'lib/follow.js', 'lib/watchdog.js', 'content/content.js', 'content/chat.js',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png')
foreach ($name in $files) {
  if (-not (Test-Path -LiteralPath (Join-Path $source $name) -PathType Leaf)) { throw "缺少文件 $name" }
}
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  foreach ($name in $files) {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $source $name), $name) | Out-Null
  }
} finally { $archive.Dispose() }
$verify = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  if ($verify.Entries.Count -ne $files.Count) { throw '文件数不匹配' }
  foreach ($name in $files) {
    $sourceStream = [IO.File]::OpenRead((Join-Path $source $name))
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

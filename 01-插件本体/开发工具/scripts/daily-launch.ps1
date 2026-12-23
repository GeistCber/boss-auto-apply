param(
  [string]$ProfileDirectory = ""
)

$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $projectRoot "logs"
if (-not (Test-Path -LiteralPath $logDir)) {
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$logFile = Join-Path $logDir "daily-task.log"
$startedAt = Get-Date -Format "yyyy-MM-dd HH:mm:ss"

$candidates = @(
  (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
  (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe")
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

$edge = $candidates | Select-Object -First 1
if (-not $edge) {
  Add-Content -LiteralPath $logFile -Value "[$startedAt] 未找到 Microsoft Edge，无法启动每日投递后备入口。" -Encoding UTF8
  throw "未找到 Microsoft Edge。"
}

$url = "https://www.zhipin.com/web/geek/jobs?bossAutoApply=1"
$arguments = @()
if ($ProfileDirectory) {
  $arguments += "--profile-directory=`"$ProfileDirectory`""
}
$arguments += $url

Start-Process -FilePath $edge -ArgumentList $arguments
Add-Content -LiteralPath $logFile -Value "[$startedAt] 已打开 BOSS 自动投递入口。ProfileDirectory=$ProfileDirectory" -Encoding UTF8

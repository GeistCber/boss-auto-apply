param(
  [string]$TaskName = "BossAutoApplyDaily"
)

$ErrorActionPreference = "Stop"

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "已移除 Windows 计划任务：$TaskName"
  exit 0
}

& schtasks.exe /Delete /TN $TaskName /F 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  Write-Host "已移除 Windows 计划任务：$TaskName"
} else {
  Write-Host "未找到计划任务：$TaskName（可能尚未安装或已移除）"
}

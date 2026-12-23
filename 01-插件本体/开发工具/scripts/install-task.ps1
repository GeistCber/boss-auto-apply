param(
  [string]$Time = "09:30",
  [string]$ProfileDirectory = "",
  [string]$TaskName = "BossAutoApplyDaily"
)

$ErrorActionPreference = "Stop"

if ($Time -notmatch '^(?:[01]?\d|2[0-3]):[0-5]\d$') {
  throw "时间格式应为 HH:mm，例如 09:30。收到：$Time"
}

$timeParts = $Time.Split(":")
$normalizedTime = "{0:D2}:{1:D2}" -f [int]$timeParts[0], [int]$timeParts[1]
$triggerAt = (Get-Date).Date.AddHours([int]$timeParts[0]).AddMinutes([int]$timeParts[1])
$launcher = Join-Path $PSScriptRoot "daily-launch.ps1"
if (-not (Test-Path -LiteralPath $launcher)) {
  throw "找不到启动脚本：$launcher"
}

$shell = Get-Command pwsh.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $shell) {
  $shell = Get-Command powershell.exe -ErrorAction Stop | Select-Object -First 1
}
$shellPath = $shell.Source
$projectRoot = Split-Path -Parent $PSScriptRoot
$taskArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcher`""
if ($ProfileDirectory) {
  $taskArgs += " -ProfileDirectory `"$ProfileDirectory`""
}

$registered = $false
try {
  $action = New-ScheduledTaskAction -Execute $shellPath -Argument $taskArgs -WorkingDirectory $projectRoot
  $trigger = New-ScheduledTaskTrigger -Daily -At $triggerAt
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "每天打开 BOSS 直聘并触发已启用的浏览器扩展自动投递" -Force | Out-Null
  $registered = $true
} catch {
  $registered = $false
}

if (-not $registered) {
  $comspec = Join-Path $env:SystemRoot "System32\cmd.exe"
  $tr = "`"$comspec`" /c `"`"$shellPath`" $taskArgs`""
  & schtasks.exe /Create /F /TN $TaskName /SC DAILY /ST $normalizedTime /TR $tr | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "创建 Windows 计划任务失败（退出码 $LASTEXITCODE）。请以当前用户身份重试，或手动在「任务计划程序」中创建。"
  }
}

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$nextRun = ""
if ($task) {
  $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($info -and $info.NextRunTime) {
    $nextRun = $info.NextRunTime.ToString("yyyy-MM-dd HH:mm")
  }
}

Write-Host "已创建 Windows 计划任务：$TaskName"
Write-Host "每天触发时间：$normalizedTime"
if ($ProfileDirectory) { Write-Host "Edge 配置文件目录：$ProfileDirectory" }
if ($nextRun) { Write-Host "下次触发时间：$nextRun" }
Write-Host "说明：计划任务只是后备启动器，会打开带有 bossAutoApply=1 的 BOSS 职位页；只有扩展里已开启“每日自动投递”且今天尚未执行时，才会真正开始投递。"
Write-Host "修改时间请重新执行本脚本；移除任务请运行 scripts\uninstall-task.ps1。"

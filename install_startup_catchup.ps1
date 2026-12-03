$ErrorActionPreference = "Stop"

$workDir = $PSScriptRoot
$vbsPath = Join-Path $workDir "启动下班归档.vbs"
$desktop = [Environment]::GetFolderPath("Desktop")
$lnkPath = Join-Path $desktop "下班归档.lnk"

# 1. Create Desktop Shortcut
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($lnkPath)
$shortcut.TargetPath = "wscript.exe"
$shortcut.Arguments = "`"$vbsPath`""
$shortcut.WorkingDirectory = $workDir
$icoPath = Join-Path $workDir "app.ico"
if (Test-Path $icoPath) {
    $shortcut.IconLocation = "$icoPath,0"
}
$shortcut.Description = "下班归档：自动扫描飞书待办与生成明日早会"
$shortcut.Save()
Write-Output "Desktop shortcut created: $lnkPath"

# 2. Register logon catchup check task (runs silently at user logon)
$pythonw = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $pythonw) {
    $pythonw = (Get-Command python.exe).Source
}
$action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$workDir\catchup_check.py`"" -WorkingDirectory $workDir
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$triggerMorning = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At "08:30"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -WakeToRun:$false
Register-ScheduledTask -TaskName "OffworkRadarCatchup" -Action $action -Trigger @($triggerLogon, $triggerMorning) -Settings $settings -Description "开机登录或工作日早间自动检查昨日是否漏点下班归档" -Force | Out-Null
Write-Output "Scheduled task registered: OffworkRadarCatchup (AtLogOn + Mon-Fri 08:30)"

# 3. Register periodic silent Feishu sync (Mon-Fri 09:00..23:00 every 2 hours)
$periodicAction = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$workDir\silent_sync.py`"" -WorkingDirectory $workDir
$periodicTrigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At "09:00"
$periodicTrigger.Repetition = (New-ScheduledTaskTrigger -Once -At "09:00" -RepetitionInterval (New-TimeSpan -Hours 2) -RepetitionDuration (New-TimeSpan -Hours 14)).Repetition
Register-ScheduledTask -TaskName "OffworkRadarPeriodicSync" -Action $periodicAction -Trigger $periodicTrigger -Settings $settings -Description "工作日每2小时静默同步一次飞书记录到云端看板" -Force | Out-Null
Write-Output "Scheduled task registered: OffworkRadarPeriodicSync (Mon-Fri every 2h)"

# 4. Register silent background watcher for web-triggered sync requests (AtLogOn + 30m keepalive)
$watcherAction = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$workDir\sync_watcher.py`"" -WorkingDirectory $workDir
$watcherLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$watcherKeepalive = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName "OffworkRadarSyncWatcher" -Action $watcherAction -Trigger @($watcherLogon, $watcherKeepalive) -Settings $settings -Description "后台静默监听云端看板触发的飞书同步请求" -Force | Out-Null
Write-Output "Scheduled task registered: OffworkRadarSyncWatcher"

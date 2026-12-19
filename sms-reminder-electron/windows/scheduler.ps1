param([Parameter(Mandatory=$true)][string]$ConfigPath)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'scheduler-target.ps1')
. (Join-Path $PSScriptRoot 'scheduler-plan.ps1')

function Remove-LukSmsTask([string]$Name) {
  if (Get-ScheduledTask -TaskPath '\' -TaskName $Name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskPath '\' -TaskName $Name -Confirm:$false
  }
}

try {
  $config=Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $admin=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {throw 'Run scheduler setup as Administrator.'}
  $startTask='LUK Dental SMS Electron - Start Monitoring'
  if ($config.mode -eq 'off') {
    Get-LukSmsLegacyTaskNames | ForEach-Object { Remove-LukSmsTask $_ }
    Remove-LukSmsTask $startTask
    $running = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($config.exe)) -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $config.exe }
    if ($running) {
      $stopLaunch=Get-LukSmsLaunch $config @('--stop-reminder-monitoring','--stop-recall-monitoring')
      Start-Process @stopLaunch | Out-Null
    }
    Write-Host 'Windows scheduler and daily monitoring disabled. Online booking SMS is controlled in the app Settings.'
    exit 0
  }

  if ($config.mode -ne 'on') {throw 'Invalid scheduler mode.'}
  if ([string]$config.startTool -notmatch '^([01]\d|2[0-3]):[0-5]\d$') {throw 'Daily startup time must use HH:MM.'}
  if (-not (Test-Path -LiteralPath $config.exe)) {throw 'Electron EXE missing.'}
  $runtime=Join-Path $PSScriptRoot 'scheduler-runtime.ps1'
  if (-not (Test-Path -LiteralPath $runtime)) {throw 'Scheduler runtime script missing.'}
  $user=[string]$config.runAsUser
  if (-not $user) { $user=[string](Get-CimInstance Win32_ComputerSystem).UserName }
  if (-not $user) { $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name }

  Get-LukSmsLegacyTaskNames | ForEach-Object { Remove-LukSmsTask $_ }
  foreach ($name in (Get-LukSmsOlderPowerTaskNames)) {
    $olderTask=Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
    if ($olderTask -and $olderTask.State -ne 'Disabled') {
      Disable-ScheduledTask -InputObject $olderTask | Out-Null
      Write-Host "Disabled legacy SMS task: $name"
    }
  }
  $workingDirectory=if($config.workingDirectory){$config.workingDirectory}else{Split-Path -Parent $config.exe}
  $runtimeDir=Get-LukSmsRuntimeDir $config
  $runtimePath=Join-Path $runtimeDir 'scheduler-runtime.json'
  @{exe=$config.exe;appPath=$config.appPath;workingDirectory=$workingDirectory;runtimeDir=$runtimeDir;autoStartReminder=($config.autoStartReminder -ne $false)} |
    ConvertTo-Json | Set-Content -LiteralPath $runtimePath -Encoding UTF8

  $task=Get-LukSmsTaskPlan $config $runtime $runtimePath $workingDirectory
  $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable
  $action=New-ScheduledTaskAction -Execute $task.exe -Argument $task.args -WorkingDirectory $task.workingDirectory
  $triggers=@(New-ScheduledTaskTrigger -Daily -At $task.time)
  if ($task.atLogon) { $triggers+=New-ScheduledTaskTrigger -AtLogOn -User $user }
  Register-ScheduledTask -TaskPath '\' -TaskName $task.name -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskPath '\' -TaskName $task.name

  Write-Host "24/7 app startup configured for $user. Daily restart and lock tasks were removed."
  exit 0
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
} finally {
  Remove-Item -LiteralPath $ConfigPath -ErrorAction SilentlyContinue
}

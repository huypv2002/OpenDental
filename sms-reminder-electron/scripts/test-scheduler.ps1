param([string]$WindowsDir=([IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'../windows'))))
$ErrorActionPreference='Stop'
foreach($file in [IO.Directory]::GetFiles($WindowsDir,'*scheduler*.ps1')) {
  $tokens=$null;$parseErrors=$null
  [Management.Automation.Language.Parser]::ParseFile($file,[ref]$tokens,[ref]$parseErrors) > $null
  if($parseErrors.Count){throw "PowerShell syntax failed: $file"}
}
. ([IO.Path]::Combine($WindowsDir,'scheduler-target.ps1'))
. ([IO.Path]::Combine($WindowsDir,'scheduler-plan.ps1'))
function Assert-LukEqual($Actual,$Expected){if($Actual -cne $Expected){throw "Expected $Expected; got $Actual"}}
$temp=[IO.Path]::Combine([IO.Path]::GetTempPath(),('luk source scheduler '+[Guid]::NewGuid().ToString()))
[IO.Directory]::CreateDirectory($temp) > $null
try {
  $source=[IO.Path]::Combine($temp,'source app');$windows=[IO.Path]::Combine($source,'windows')
  [IO.Directory]::CreateDirectory($windows) > $null
  [IO.File]::WriteAllText([IO.Path]::Combine($source,'package.json'),'{"name":"luk-dental-sms-electron"}')
  $target=Get-LukSmsTarget ([IO.Path]::Combine($windows,'.'))
  Assert-LukEqual $target.appPath $source
  Assert-LukEqual $target.workingDirectory $source
  Assert-LukEqual $target.runtimeDir $windows
  Assert-LukEqual $target.exe ([IO.Path]::Combine($source,'node_modules/electron/dist/electron.exe'))
  Assert-LukEqual $target.installer ([IO.Path]::Combine($source,'windows/scheduler.ps1'))
  $start=Get-LukSmsLaunch $target @('--start-reminder-monitoring')
  Assert-LukEqual $start.ArgumentList ('"'+$source+'" --start-reminder-monitoring')
  $stop=Get-LukSmsLaunch $target @('--stop-reminder-monitoring','--stop-recall-monitoring')
  Assert-LukEqual $stop.ArgumentList ('"'+$source+'" --stop-reminder-monitoring --stop-recall-monitoring')
  $noMonitoring=Get-LukSmsLaunch $target
  Assert-LukEqual $noMonitoring.ArgumentList ('"'+$source+'"')
  $runtime=[IO.Path]::Combine($windows,'scheduler-runtime.ps1')
  $runtimeConfig=[IO.Path]::Combine($windows,'scheduler-runtime.json')
  $plan=@(Get-LukSmsTaskPlan @{startTool='10:55'} $runtime $runtimeConfig $source)
  Assert-LukEqual $plan.Count 1
  Assert-LukEqual $plan[0].name 'LUK Dental SMS Electron - Start Monitoring'
  Assert-LukEqual $plan[0].time '10:55'
  Assert-LukEqual $plan[0].atLogon $true
  Assert-LukEqual $plan[0].args ('-NoProfile -ExecutionPolicy Bypass -File "'+$runtime+'" -ConfigPath "'+$runtimeConfig+'"')
  $legacy=@(Get-LukSmsLegacyTaskNames)
  foreach($name in @('Daily Restart','Lock Screen','Enable Auto Login','Screen Off','Daily Recall')) {
    if ($legacy -notcontains "LUK Dental SMS Electron - $name") {throw "Missing legacy task cleanup: $name"}
  }
  if ($legacy -contains $plan[0].name) {throw 'Migration must keep the startup task name.'}
  $older=@(Get-LukSmsOlderPowerTaskNames)
  Assert-LukEqual $older.Count 6
  if ($older -contains 'LUK Dental SMS - Start Monitoring' -or $older -contains 'LUK Dental SMS UIAutomation - Start Monitoring') {
    throw 'Migration must only disable restart/lock tasks from older SMS tools.'
  }
  $packaged=[IO.Path]::Combine($temp,'packaged app');[IO.Directory]::CreateDirectory($packaged) > $null
  [IO.File]::WriteAllText([IO.Path]::Combine($packaged,'LUK Dental SMS Electron.exe'),'')
  $target=Get-LukSmsTarget $packaged
  Assert-LukEqual $target.appPath ''
  Assert-LukEqual $target.runtimeDir $packaged
  Assert-LukEqual (Get-LukSmsLaunch $target @('--start-reminder-monitoring')).ArgumentList '--start-reminder-monitoring'
  Assert-LukEqual (Get-LukSmsRuntimeDir @{exe=[IO.Path]::Combine($packaged,'LUK Dental SMS Electron.exe')}) $packaged
  'Scheduler plan passed: logon and daily startup, legacy restart/lock cleanup, and quoted source/package paths. No Windows tasks or SMS executed.'
} finally {[IO.Directory]::Delete($temp,$true)}

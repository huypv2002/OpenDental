# Pure task definitions, shared by the Windows installer and source parity checks.
function Get-LukSmsLegacyTaskNames {
  @('Enable Auto Login','Daily Restart','Lock Screen','Screen Off','Daily Recall') | ForEach-Object {
    "LUK Dental SMS Electron - $_"
  }
}

function Get-LukSmsOlderPowerTaskNames {
  foreach ($prefix in @('LUK Dental SMS','LUK Dental SMS UIAutomation')) {
    foreach ($name in @('Daily Restart','Lock Screen','Screen Off')) { "$prefix - $name" }
  }
}

function Get-LukSmsTaskPlan($Config,[string]$Runtime,[string]$RuntimeConfig,[string]$AppDir) {
  @{
    name='LUK Dental SMS Electron - Start Monitoring'
    time=$Config.startTool
    atLogon=$true
    exe='powershell.exe'
    args="-NoProfile -ExecutionPolicy Bypass -File `"$Runtime`" -ConfigPath `"$RuntimeConfig`""
    workingDirectory=$AppDir
  }
}

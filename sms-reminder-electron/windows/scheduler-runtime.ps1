param([Parameter(Mandatory=$true)][string]$ConfigPath,[ValidateSet('run')][string]$Mode='run')
$ErrorActionPreference='Stop'
$config=Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
. (Join-Path $PSScriptRoot 'scheduler-target.ps1')
$runtimeDir=Get-LukSmsRuntimeDir $config
$log=Join-Path $runtimeDir 'scheduler-run.log'
function Log([string]$Message) {
  $line="[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch { Write-Host $line }
}
try {
  if (-not (Test-Path -LiteralPath $config.exe)) { throw 'Electron EXE missing. Reinstall scheduler after moving the app.' }
  $autoStart=$config.autoStartReminder -ne $false
  $arguments=@()
  if ($autoStart) { $arguments=@('--start-reminder-monitoring') }
  $start=Get-LukSmsLaunch $config $arguments
  $process=Start-Process @start
  Log "Electron launched (PID $($process.Id)); start daily monitoring=$autoStart."
  exit 0
} catch {
  Log "FAILED: $($_.Exception.Message)"
  Write-Error $_.Exception.Message
  exit 1
}

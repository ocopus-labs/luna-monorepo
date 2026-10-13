<#
.SYNOPSIS
  Optional PC-side soak sampler: app + WebView renderer PSS over adb.

.DESCRIPTION
  The on-device sampler (NAT pill -> KDS soak) can't read the WebView
  renderer, which is an isolated process. With the device on USB, this adds
  it: every -IntervalMinutes it runs `dumpsys meminfo` for the app process
  and for the WebView renderer (the newest `sandboxed_process` started after
  the app; close other WebView apps during the soak) and appends a CSV row.

.EXAMPLE
  pwsh tools/soak-adb.ps1 -IntervalMinutes 5 -Hours 12 -Out results/soak-adb.csv
#>
param(
  [double]$IntervalMinutes = 5,
  [double]$Hours = 12,
  [string]$Out = (Join-Path $PSScriptRoot '..\results\soak-adb.csv'),
  [string]$Serial = ''
)
$ErrorActionPreference = 'Stop'
$pkg = 'com.ocopuslabs.luna.spike'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$adbExe = Join-Path $sdk 'platform-tools\adb.exe'
if (-not (Test-Path $adbExe)) { $adbExe = 'adb' }
function adb { if ($Serial) { & $adbExe -s $Serial @args } else { & $adbExe @args } }

function TotalPssKb($procId) {
  if (-not $procId) { return $null }
  $m = adb shell dumpsys meminfo $procId | Out-String
  if ($m -match 'TOTAL PSS:\s+(\d+)') { return [int]$Matches[1] }
  if ($m -match '(?m)^\s*TOTAL\s+(\d+)') { return [int]$Matches[1] }
  return $null
}

New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
if (-not (Test-Path $Out)) { 'ts,elapsed_min,app_pid,app_pss_mb,renderer_pid,renderer_pss_mb,total_mb' | Set-Content $Out }
$start = Get-Date
$end = $start.AddHours($Hours)
while ((Get-Date) -lt $end) {
  $ps = adb shell ps -A -o 'PID,NAME' | Out-String
  $appPid = ((adb shell pidof $pkg) | Out-String).Trim().Split(' ')[0]
  $renderer = ($ps -split "`n" | Where-Object { $_ -match 'sandboxed_process' } | Select-Object -Last 1)
  $rPid = if ($renderer) { ($renderer.Trim() -split '\s+')[0] } else { $null }
  $a = TotalPssKb $appPid
  $r = TotalPssKb $rPid
  $elapsed = [Math]::Round(((Get-Date) - $start).TotalMinutes, 2)
  $row = '{0},{1},{2},{3},{4},{5},{6}' -f (Get-Date).ToUniversalTime().ToString('o'), $elapsed, $appPid,
    $(if ($a) { [Math]::Round($a / 1024, 1) }), $rPid, $(if ($r) { [Math]::Round($r / 1024, 1) }), $(if ($a -and $r) { [Math]::Round(($a + $r) / 1024, 1) })
  Add-Content $Out $row
  Write-Host $row
  Start-Sleep -Seconds ([int]($IntervalMinutes * 60))
}

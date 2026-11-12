<#
.SYNOPSIS
  Scripted cold starts over adb (optional; the on-device way is "Close app" + tap the icon).

.EXAMPLE
  pwsh tools/cold-start-adb.ps1 -Mode remote -Url https://frontend.rohitk06.in/login -Runs 5
  pwsh tools/cold-start-adb.ps1 -Mode bundled -ApiBase https://backend.rohitk06.in -Runs 5

  Each run: force-stop -> `am start -W` with the target as intent extras ->
  wait for the harness to log its start record. Prints Android's own
  TotalTime (activity drawn) next to the harness's process->FCP and
  process->app-ready, then the medians.
#>
param(
  [ValidateSet('remote', 'bundled')][string]$Mode = 'remote',
  [string]$Url = 'https://frontend.rohitk06.in/login',
  [string]$ApiBase = 'https://backend.rohitk06.in',
  [ValidateSet('default', 'legacy')][string]$Variant = 'default',
  [int]$Runs = 5,
  [int]$SettleSeconds = 25,
  [string]$Serial = ''
)
$ErrorActionPreference = 'Stop'
$pkg = 'com.ocopuslabs.luna.spike'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$adbExe = Join-Path $sdk 'platform-tools\adb.exe'
if (-not (Test-Path $adbExe)) { $adbExe = 'adb' }
function adb { if ($Serial) { & $adbExe -s $Serial @args } else { & $adbExe @args } }

$remoteJsonl = "/sdcard/Android/data/$pkg/files/nat00/results.jsonl"
$rows = @()
for ($i = 1; $i -le $Runs; $i++) {
  adb shell am force-stop $pkg | Out-Null
  Start-Sleep -Seconds 2
  $extras = @('--es', 'nat00.mode', $Mode)
  if ($Mode -eq 'remote') { $extras += @('--es', 'nat00.url', "'$Url'") }
  else { $extras += @('--es', 'nat00.apiBase', "'$ApiBase'", '--es', 'nat00.variant', $Variant) }
  $am = adb shell am start -W -n "$pkg/.MainActivity" @extras | Out-String
  $total = if ($am -match 'TotalTime:\s*(\d+)') { [int]$Matches[1] } else { $null }
  Start-Sleep -Seconds $SettleSeconds
  $lines = @(adb exec-out cat $remoteJsonl) | Where-Object { $_ -match '"kind":"start"' }
  $rec = $null
  if ($lines.Count) { try { $rec = $lines[-1] | ConvertFrom-Json } catch {} }
  $row = [pscustomobject]@{
    run           = $i
    amTotalTimeMs = $total
    cold          = if ($rec) { $rec.cold } else { $null }
    fcpFromProcMs = if ($rec) { $rec.fcpFromProcessMs } else { $null }
    readyFromProcMs = if ($rec) { $rec.readyFromProcessMs } else { $null }
    loadFromProcMs = if ($rec) { $rec.loadFromProcessMs } else { $null }
  }
  $rows += $row
  $row | Format-Table -HideTableHeaders | Out-String | Write-Host -NoNewline
}
function Median($xs) {
  $s = @($xs | Where-Object { $_ -ne $null } | Sort-Object)
  if ($s.Count -eq 0) { return $null }
  if ($s.Count % 2) { return $s[[int][Math]::Floor($s.Count / 2)] }
  return [int](($s[$s.Count / 2 - 1] + $s[$s.Count / 2]) / 2)
}
$rows | Format-Table
Write-Host ("median: am TotalTime {0} ms, process->FCP {1} ms, process->app ready {2} ms ({3} {4})" -f `
  (Median $rows.amTotalTimeMs), (Median $rows.fcpFromProcMs), (Median $rows.readyFromProcMs), $Mode, $(if ($Mode -eq 'remote') { $Url } else { "$Variant / $ApiBase" }))

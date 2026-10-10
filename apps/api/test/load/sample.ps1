# Samples the API process and Postgres every $Interval seconds into a CSV.
# CPU columns are % of ONE core (600 = six cores busy). Postgres runs as a
# service, so its CPU comes from performance counters, not Get-Process.
#   powershell -File test/load/sample.ps1 -ApiPort 3100 -Out results/x.csv -Seconds 200
param([string]$ApiPort = '3100', [string]$Out, [int]$Seconds = 180, [int]$Interval = 2)
# -ApiPort accepts a comma list; CPU and RSS are summed over all instances.
$apiPids = $ApiPort.Split(',') | ForEach-Object { (Get-NetTCPConnection -LocalPort ([int]$_) -State Listen | Select-Object -First 1).OwningProcess }
"t,api_cpu_pct_of_core,api_rss_mb,pg_cpu_pct_of_core,pg_procs,total_cpu_pct" | Set-Content $Out
$prevApi = (Get-Process -Id $apiPids | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum
for ($t = 0; $t -lt $Seconds; $t += $Interval) {
  $pg = (Get-Counter '\Process(postgres*)\% Processor Time', '\Processor(_Total)\% Processor Time' -SampleInterval $Interval -MaxSamples 1 -ErrorAction SilentlyContinue).CounterSamples | Where-Object { $_.Status -eq 0 }
  $procs = Get-Process -Id $apiPids
  $api = ($procs | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum
  $rss = ($procs | Measure-Object -Property WorkingSet64 -Sum).Sum
  $pgRows = $pg | Where-Object { $_.Path -like '*\process(postgres*' }
  $pgCpu = ($pgRows | Measure-Object -Property CookedValue -Sum).Sum
  $total = ($pg | Where-Object { $_.Path -like '*\processor(_total)*' }).CookedValue
  "{0},{1:F1},{2:F0},{3:F1},{4},{5:F0}" -f ($t + $Interval), (100 * ($api - $prevApi) / $Interval), ($rss / 1MB), $pgCpu, $pgRows.Count, $total | Add-Content $Out
  $prevApi = $api
}

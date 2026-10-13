<#
.SYNOPSIS
  NAT-00 spike kit: builds the Luna Spike APK(s) in one go.

.DESCRIPTION
  From a repo checkout (Windows PowerShell 5.1 or PowerShell 7):

    pwsh spikes/nat-00-capacitor/build.ps1 -BuildSpa -Legacy -Release `
      -GoogleServicesJson D:\path\to\google-services.json

  Steps: spike deps (pnpm --ignore-workspace) -> golden ticket -> optional SPA
  builds -> www/ -> google-services.json (if given) -> cap sync -> Gradle.

  Output (also printed at the end):
    spikes/nat-00-capacitor/dist/luna-spike-debug.apk
    spikes/nat-00-capacitor/dist/luna-spike-release-unsigned.apk   (-Release)

  Needs: Node 24 + pnpm 10, JDK 21 (Android Studio's bundled JBR is used if
  JAVA_HOME isn't 21), Android SDK platform 36 (ANDROID_HOME, else
  %LOCALAPPDATA%\Android\Sdk). The first Gradle run downloads ~1 GB.

.PARAMETER BuildSpa
  Build the TAURI-02 SPA first (pnpm turbo run build:spa --filter=web).
  Without it, an existing apps/web/build-spa is used if present.
.PARAMETER Legacy
  Also build the SPA with `vite build --target chrome90` (D-N13 option) and
  bundle it as the "Legacy build" variant (+7 MB).
.PARAMETER GoogleServicesJson
  Firebase config for com.ocopuslabs.luna.spike. Default: $env:NAT00_GOOGLE_SERVICES_JSON.
  Copied to android/app/ (gitignored). Without it push is disabled in-app.
.PARAMETER NoVendorSdks
  Build without the Sunmi/iMin SDKs (no network access to Maven Central/JitPack).
.PARAMETER Release
  Also build an unsigned, non-minified release APK.
#>
param(
  [switch]$BuildSpa,
  [switch]$Legacy,
  [string]$GoogleServicesJson = $env:NAT00_GOOGLE_SERVICES_JSON,
  [switch]$NoVendorSdks,
  [switch]$Release,
  [string]$SpaApiBase = 'https://backend.rohitk06.in',
  [string]$HostedUrl = 'https://frontend.rohitk06.in/login',
  [string]$LanUrl = 'http://192.168.1.50:5173/login'
)
$ErrorActionPreference = 'Stop'
$spike = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $spike '..\..')).Path
$android = Join-Path $spike 'android'
$web = Join-Path $repo 'apps\web'

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv, $cwd) {
  Push-Location $cwd
  try {
    & $exe @argv
    if ($LASTEXITCODE -ne 0) { throw "$exe $($argv -join ' ') failed with exit code $LASTEXITCODE" }
  } finally { Pop-Location }
}

# --- toolchain ---------------------------------------------------------------
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not (Test-Path $env:ANDROID_HOME)) { throw "Android SDK not found at $env:ANDROID_HOME (set ANDROID_HOME)" }
$javaOk = $false
if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
  $v = & (Join-Path $env:JAVA_HOME 'bin\java.exe') -version 2>&1 | Out-String
  $javaOk = $v -match 'version "2[1-9]'
}
if (-not $javaOk) {
  $jbr = 'C:\Program Files\Android\Android Studio\jbr'
  if (Test-Path (Join-Path $jbr 'bin\java.exe')) { $env:JAVA_HOME = $jbr }
  else { throw 'JDK 21 required: set JAVA_HOME to a JDK 21 (or install Android Studio, whose JBR is used).' }
}
Write-Host "ANDROID_HOME=$env:ANDROID_HOME"
Write-Host "JAVA_HOME=$env:JAVA_HOME"
Set-Content -Path (Join-Path $android 'local.properties') -Value ("sdk.dir=" + ($env:ANDROID_HOME -replace '\\', '\\')) -Encoding ascii

# --- spike deps (its own lockfile, outside the pnpm workspace) -----------------
Step 'Spike dependencies (pnpm install --ignore-workspace)'
Run 'pnpm' @('install', '--ignore-workspace', '--frozen-lockfile') $spike

Step 'Golden ticket'
Run 'node' @('golden/build-golden.mjs') $spike

# --- SPA builds ----------------------------------------------------------------
if ($BuildSpa) {
  Step "SPA build (PUBLIC_API_BASE=$SpaApiBase, PUBLIC_DISTRIBUTION=sideload)"
  $env:PUBLIC_API_BASE = $SpaApiBase
  $env:PUBLIC_DISTRIBUTION = 'sideload'
  Run 'pnpm' @('turbo', 'run', 'build:spa', '--filter=web') $repo
}
$legacyOut = Join-Path $spike '.build\legacy-spa'
if ($Legacy) {
  Step 'Legacy SPA build (vite build --target chrome90)'
  if (-not (Test-Path (Join-Path $repo 'packages\contract\dist'))) {
    Run 'pnpm' @('turbo', 'run', 'build', '--filter=web^...') $repo
  }
  $env:PUBLIC_API_BASE = $SpaApiBase
  $env:PUBLIC_DISTRIBUTION = 'sideload'
  $env:KIT_TARGET = 'spa'
  $env:KIT_OUT_DIR = '.nat00-legacy'
  $vite = (& node -e "const p=require('path');console.log(p.join(p.dirname(require.resolve('vite/package.json',{paths:[process.cwd()]})),'bin','vite.js'))" | Out-String).Trim()
  Push-Location $web
  try {
    & node $vite build --target chrome90
    if ($LASTEXITCODE -ne 0) { throw 'legacy SPA build failed' }
  } finally {
    Remove-Item -Recurse -Force (Join-Path $web 'src\.spa-routes') -ErrorAction SilentlyContinue
    Remove-Item Env:KIT_TARGET, Env:KIT_OUT_DIR -ErrorAction SilentlyContinue
    Pop-Location
  }
  if (Test-Path $legacyOut) { Remove-Item -Recurse -Force $legacyOut }
  New-Item -ItemType Directory -Force (Split-Path $legacyOut) | Out-Null
  Move-Item (Join-Path $web '.nat00-legacy\spa') $legacyOut
  Remove-Item -Recurse -Force (Join-Path $web '.nat00-legacy')
}

Step 'Assemble www/'
$spaDir = Join-Path $web 'build-spa'
$assemble = @('tools/assemble-www.mjs', '--spa', $(if (Test-Path (Join-Path $spaDir 'index.html')) { $spaDir } else { 'none' }),
  '--legacy', $(if (Test-Path (Join-Path $legacyOut 'index.html')) { $legacyOut } else { 'none' }),
  '--hosted-url', $HostedUrl, '--lan-url', $LanUrl, '--api-base', $SpaApiBase)
Run 'node' $assemble $spike

# --- Firebase config (never committed) -----------------------------------------
$gsTarget = Join-Path $android 'app\google-services.json'
if ($GoogleServicesJson) {
  if (-not (Test-Path $GoogleServicesJson)) { throw "google-services.json not found: $GoogleServicesJson" }
  Copy-Item $GoogleServicesJson $gsTarget -Force
  Write-Host "FCM: using $GoogleServicesJson"
} elseif (Test-Path $gsTarget) {
  Write-Host 'FCM: using the google-services.json already in android/app/'
} else {
  Write-Host 'FCM: no google-services.json; push stays disabled in the app.' -ForegroundColor Yellow
}

Step 'Capacitor sync'
Run 'pnpm' @('exec', 'cap', 'sync', 'android') $spike

Step 'Gradle'
$tasks = @('assembleDebug')
if ($Release) { $tasks += 'assembleRelease' }
$vendor = if ($NoVendorSdks) { 'false' } else { 'true' }
Run (Join-Path $android 'gradlew.bat') ($tasks + @("-PspikeVendorSdks=$vendor", '--console=plain')) $android

$dist = Join-Path $spike 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$out = @()
$debugApk = Join-Path $android 'app\build\outputs\apk\debug\app-debug.apk'
Copy-Item $debugApk (Join-Path $dist 'luna-spike-debug.apk') -Force
$out += Join-Path $dist 'luna-spike-debug.apk'
if ($Release) {
  $rel = Join-Path $android 'app\build\outputs\apk\release\app-release-unsigned.apk'
  Copy-Item $rel (Join-Path $dist 'luna-spike-release-unsigned.apk') -Force
  $out += Join-Path $dist 'luna-spike-release-unsigned.apk'
}
Step 'Done'
foreach ($f in $out) {
  $h = (Get-FileHash $f -Algorithm SHA256).Hash.Substring(0, 16).ToLower()
  $mb = [Math]::Round((Get-Item $f).Length / 1MB, 1)
  Write-Host ("{0}  ({1} MB, sha256 {2}...)" -f $f, $mb, $h)
}
Write-Host "Install: adb install -r `"$($out[0])`""

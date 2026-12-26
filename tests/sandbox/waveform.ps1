# The waveform with the real mouse and keyboard, in Windows Sandbox: the annotation tools on a video's and a sound file's waveform
# (pin, rectangle, freehand, arrow, each started on the waveform, beside it and in the canvas around it), the tool cursors, picking,
# moving and resizing a mark on the sound, Ctrl + wheel zooming, the zoom strip, and pulling the waveform taller. The e2e tests
# (tests/e2e/audio.spec.ts) dispatch these inputs inside the page; here the system's own mouse, wheel and keyboard drive a real app.
# What runs inside is waveform-inside.ps1. It reads the UI's state through WebView2's debugging port and the notes from disk.
# Needs Windows 11 Pro with "Windows Sandbox" turned on, ffmpeg on the PATH (it makes the test media) and the offline WebView2
# installer in tests/sandbox/.cache (see run.ps1). Takes about three minutes, with the sandbox's window off the screen (window.ps1);
# with -Show it opens normally: don't minimize it then (a minimized one stops painting, and the UI with it). Only one sandbox can be open at a time.
#
#   npm run build                                  # the UI that goes into the app
#   pwsh -File tests/sandbox/waveform.ps1          # builds a self-contained app (no test hooks) and runs the test
#   pwsh -File tests/sandbox/waveform.ps1 -App <folder with SnipToss.exe> -KeepOpen   # show the sandbox and leave it open
#
# Results are in tests/sandbox/.run/out: results.json (each check), log.txt, shots\ (with the mouse cursor drawn in), the notes files,
# the app's log and settings
param(
    [string] $App,
    [switch] $Show,
    [switch] $KeepOpen,
    [switch] $StageOnly,
    [int] $TimeoutMinutes = 25
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')

$sandboxExe = Join-Path $env:SystemRoot 'System32\WindowsSandbox.exe'
if (-not (Test-Path $sandboxExe)) { throw 'Windows Sandbox is not turned on (Turn Windows features on or off → "Windows Sandbox"; a restart is needed)' }
function Open-Sandboxes {
    if (Get-Command wsb -ErrorAction SilentlyContinue) { return @(wsb list 2>$null | Where-Object { $_ -match '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' }) }
    @(Get-Process WindowsSandbox, WindowsSandboxClient, WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | ForEach-Object { "process $($_.Id)" })
}
if (Open-Sandboxes) { throw 'A sandbox is already open: only one can run at a time, close it first' }
$pwshDir = @($env:SNIPTOSS_PWSH_DIR, [Environment]::GetEnvironmentVariable('SNIPTOSS_PWSH_DIR', 'User'), (Split-Path (Get-Process -Id $PID).Path)) |
    Where-Object { $_ -and (Test-Path (Join-Path $_ 'pwsh.exe')) -and $_ -notmatch '\\WindowsApps\\' } | Select-Object -First 1
if (-not $pwshDir) { throw 'No PowerShell 7 that can be shared into the sandbox was found: download the portable ZIP build, extract it and set SNIPTOSS_PWSH_DIR to that folder' }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { throw 'ffmpeg is not on the PATH: it makes the video and sound files the test works on' }
$webView2 = Join-Path $PSScriptRoot '.cache\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
if (-not (Test-Path $webView2)) { throw "$webView2 does not exist: without WebView2 the sandbox has no UI to test (see run.ps1 for where to get it)" }
if ((Get-AuthenticodeSignature $webView2).Status -ne 'Valid') { throw "$webView2 has an invalid signature: delete it and download it again" }

$run = Join-Path $PSScriptRoot '.run'
$in = Join-Path $run 'in'
$out = Join-Path $run 'out'
foreach ($d in $in, $out) {
    if (Test-Path $d) { Remove-Item $d -Recurse -Force }
    New-Item -ItemType Directory $d | Out-Null
}

if (-not $App) {
    if (-not (Test-Path (Join-Path $root 'packages\web\dist\index.html'))) { throw 'The UI is not built: run npm run build first' }
    $App = Join-Path $run 'app'
    if (Test-Path $App) { Remove-Item $App -Recurse -Force }
    & (Join-Path $root 'scripts\build-app.ps1') -Out $App -Publish
    if ($LASTEXITCODE -ne 0) { throw 'Building the app failed' }
}
if (-not (Test-Path (Join-Path $App 'SnipToss.exe'))) { throw "$App has no SnipToss.exe" }
if (-not (Test-Path (Join-Path $App 'ui\index.html'))) { throw "$App has no ui folder: build the UI (npm run build) before the app" }
Copy-Item $App (Join-Path $in 'app') -Recurse
Copy-Item (Join-Path $PSScriptRoot 'waveform-inside.ps1') $in
Copy-Item $webView2 $in

# The media: 30 seconds each, a tone that sounds for 1.5 seconds and is silent for the next 1.5 (so the waveform has clear shapes to land
# marks on). A video with a moving test picture, and the same kind of sound as M4A and MP3
$media = New-Item -ItemType Directory (Join-Path $in 'media')
$tone = "sine=frequency=440:sample_rate=44100:duration=30,volume='if(lt(mod(t\,3)\,1.5)\,0.8\,0)':eval=frame"
$ff = @('-hide_banner', '-loglevel', 'error', '-y')
& ffmpeg @ff -f lavfi -i 'testsrc2=size=960x540:rate=30:duration=30' -f lavfi -i $tone -c:v libx264 -preset veryfast -crf 32 -pix_fmt yuv420p -c:a aac -b:a 96k -movflags +faststart -shortest (Join-Path $media 'tour.mp4')
& ffmpeg @ff -f lavfi -i ($tone -replace '440', '330') -c:a aac -b:a 96k (Join-Path $media 'voice.m4a')
& ffmpeg @ff -f lavfi -i ($tone -replace '440', '550') -c:a libmp3lame -b:a 96k (Join-Path $media 'voice.mp3')
foreach ($f in 'tour.mp4', 'voice.m4a', 'voice.mp3') { if (-not (Test-Path (Join-Path $media $f))) { throw "ffmpeg did not make $f" } }

$wsb = Join-Path $run 'waveform.wsb'
$xml = @"
<Configuration>
  <Networking>Disable</Networking>
  <MemoryInMB>4096</MemoryInMB>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <MappedFolders>
    <MappedFolder><HostFolder>$pwshDir</HostFolder><SandboxFolder>C:\Tools\pwsh</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$in</HostFolder><SandboxFolder>C:\In</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$out</HostFolder><SandboxFolder>C:\Out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>C:\Tools\pwsh\pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\In\waveform-inside.ps1</Command>
  </LogonCommand>
</Configuration>
"@
[IO.File]::WriteAllText($wsb, $xml, [Text.UTF8Encoding]::new($false))
if ($StageOnly) {
    Write-Host "Only prepared the files: $in, $wsb"
    exit 0
}

Write-Host "The waveform with real input, in Windows Sandbox (results in $out)"
. (Join-Path $PSScriptRoot 'window.ps1')
Start-SandboxWindow $sandboxExe $wsb -Show:($Show -or $KeepOpen)
$sw = [Diagnostics.Stopwatch]::StartNew()
$done = Join-Path $out 'done.txt'
while (-not (Test-Path $done) -and $sw.Elapsed.TotalMinutes -lt $TimeoutMinutes) { Start-Sleep -Seconds 1 }
if (-not (Test-Path $done)) { Write-Host "Not finished after $TimeoutMinutes minutes, see $out\log.txt" }
if (-not $KeepOpen) {
    if (Get-Command wsb -ErrorAction SilentlyContinue) { foreach ($id in Open-Sandboxes) { wsb stop --id $id | Out-Null } }
    Get-Process WindowsSandboxClient, WindowsSandbox, WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | Stop-Process -Force
    if (Open-Sandboxes) { Write-Host 'The sandbox is still open: close it by hand (wsb list / wsb stop --id <id>)' }
}

$results = if (Test-Path "$out\results.json") { Get-Content "$out\results.json" -Raw | ConvertFrom-Json } else { @() }
foreach ($r in $results) {
    $mark = if ($r.ok -eq $true) { 'pass' } elseif ($r.ok -eq $false) { 'FAIL' } else { '    ' }
    Write-Host ("{0} [{1}] {2}{3}" -f $mark, $r.phase, $r.name, ($r.detail ? ": $($r.detail)" : ''))
}
$failed = @($results | Where-Object { $_.ok -eq $false }).Count
Write-Host ("{0} passed, {1} failed, took {2:N0} minutes; results {3}" -f @($results | Where-Object { $_.ok -eq $true }).Count, $failed, $sw.Elapsed.TotalMinutes, $out)
if ($failed -or -not (Test-Path $done)) { exit 1 }

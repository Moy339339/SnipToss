# Screen recording with the real mouse and keyboard, in Windows Sandbox: the global hotkeys really pressed, a region dragged with the
# mouse, the overlay's and the recording bar's buttons clicked and hovered, and a check of where the keyboard focus is while recording.
# The shell tests (tests/shell/recording.spec.ts) inject input through test hooks; real input would take over the developer's own
# pointer, so it is done in a sandbox instead. What runs inside is recording-inside.ps1.
# Needs Windows 11 Pro with "Windows Sandbox" turned on; takes about five minutes, with the sandbox's window off the screen
# (window.ps1). With -Show the window opens normally and pictures of the recording bar are taken of it: leave it visible and don't
# minimize it then. Only one sandbox can be open at a time. The sandbox has no network and no microphone.
#
#   npm run build                                   # the UI that goes into the app
#   pwsh -File tests/sandbox/recording.ps1          # builds a self-contained app (no test hooks) and runs the test
#   pwsh -File tests/sandbox/recording.ps1 -Show    # with pictures of the recording's frame, bar and tooltips
#   pwsh -File tests/sandbox/recording.ps1 -App <folder with SnipToss.exe> -KeepOpen   # an app built earlier; show the sandbox and leave it open
#   pwsh -File tests/sandbox/recording.ps1 -Only copykey -NoWebView2   # only these steps (the Phase lines in recording-inside.ps1), and
#                                                   # without the minute it takes to install WebView2, for steps that need no main window
#
# Results are in tests/sandbox/.run/out: results.json (each check), log.txt, shots\ (…-host.png are pictures of the sandbox window, only with -Show,
# and the only ones that show the recording's frame, bar and tooltips), the recorded videos, the app's log and settings
param(
    [string] $App,
    [string[]] $Only,
    [switch] $NoWebView2,
    [switch] $Show,
    [switch] $KeepOpen,
    [switch] $StageOnly,
    [int] $TimeoutMinutes = 15
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')

$sandboxExe = Join-Path $env:SystemRoot 'System32\WindowsSandbox.exe'
if (-not (Test-Path $sandboxExe)) { throw 'Windows Sandbox is not turned on (Turn Windows features on or off → "Windows Sandbox"; a restart is needed)' }
# The sandboxes that are open (see run.ps1: the current Windows Sandbox has the wsb command, the older one is found by its processes)
function Open-Sandboxes {
    if (Get-Command wsb -ErrorAction SilentlyContinue) { return @(wsb list 2>$null | Where-Object { $_ -match '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' }) }
    @(Get-Process WindowsSandbox, WindowsSandboxClient, WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | ForEach-Object { "process $($_.Id)" })
}
if (Open-Sandboxes) { throw 'A sandbox is already open: only one can run at a time, close it first' }
# The sandbox has no PowerShell 7: share the host's portable build, read-only (see run.ps1)
$pwshDir = @($env:SNIPTOSS_PWSH_DIR, [Environment]::GetEnvironmentVariable('SNIPTOSS_PWSH_DIR', 'User'), (Split-Path (Get-Process -Id $PID).Path)) |
    Where-Object { $_ -and (Test-Path (Join-Path $_ 'pwsh.exe')) -and $_ -notmatch '\\WindowsApps\\' } | Select-Object -First 1
if (-not $pwshDir) { throw 'No PowerShell 7 that can be shared into the sandbox was found: download the portable ZIP build, extract it and set SNIPTOSS_PWSH_DIR to that folder' }

$run = Join-Path $PSScriptRoot '.run'
$in = Join-Path $run 'in'
$out = Join-Path $run 'out'
foreach ($d in $in, $out) {
    if (Test-Path $d) { Remove-Item $d -Recurse -Force }
    New-Item -ItemType Directory $d | Out-Null
}

# The app: self-contained (the sandbox has no .NET), built like a release and without the test hooks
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
Copy-Item (Join-Path $PSScriptRoot 'recording-inside.ps1') $in
# The offline WebView2 installer (see run.ps1 for where to get it): without it the main window cannot show the recorded video
$webView2 = Join-Path $PSScriptRoot '.cache\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
if ($NoWebView2) {
    Write-Host 'Without WebView2: the main window opening the video is not tested'
} elseif (Test-Path $webView2) {
    if ((Get-AuthenticodeSignature $webView2).Status -ne 'Valid') { throw "$webView2 has an invalid signature: delete it and download it again" }
    Copy-Item $webView2 $in
} else {
    Write-Host "$webView2 does not exist: the recording itself is tested, the main window opening the video is not"
}
$config = [ordered]@{ webView2 = (-not $NoWebView2 -and (Test-Path $webView2)) ? 'C:\In\MicrosoftEdgeWebView2RuntimeInstallerX64.exe' : $null; only = $Only }
[IO.File]::WriteAllText((Join-Path $in 'config.json'), ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

$wsb = Join-Path $run 'recording.wsb'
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
    <Command>C:\Tools\pwsh\pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\In\recording-inside.ps1</Command>
  </LogonCommand>
</Configuration>
"@
[IO.File]::WriteAllText($wsb, $xml, [Text.UTF8Encoding]::new($false))
if ($StageOnly) {
    Write-Host "Only prepared the files: $in, $wsb"
    exit 0
}

# Pictures of the sandbox window, taken here when the script inside asks for one (a file in out\shoot named like the picture):
# the recording's frame and bar are excluded from screen capture inside the sandbox, while its window shows them as a person sees them.
# PrintWindow gets the window's content even when another window covers it; a minimized window has none
Add-Type -ReferencedAssemblies System.Drawing.Common, System.Drawing.Primitives, System.Private.Windows.GdiPlus, System.Private.Windows.Core -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class SandboxWindow {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    public static void PhysicalPixels() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

    /// <summary>The largest visible window of these processes</summary>
    public static IntPtr Find(int[] pids) {
        var best = IntPtr.Zero;
        long area = 0;
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (Array.IndexOf(pids, (int)pid) < 0 || !IsWindowVisible(h) || IsIconic(h)) return true;
            RECT r;
            GetWindowRect(h, out r);
            var a = (long)(r.R - r.L) * (r.B - r.T);
            if (a > area) { area = a; best = h; }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    public static bool Save(IntPtr hwnd, string path) {
        RECT r;
        if (!GetWindowRect(hwnd, out r) || r.R - r.L <= 0 || r.B - r.T <= 0) return false;
        using (var bmp = new Bitmap(r.R - r.L, r.B - r.T)) {
            bool ok;
            using (var g = Graphics.FromImage(bmp)) {
                var hdc = g.GetHdc();
                ok = PrintWindow(hwnd, hdc, 2);
                g.ReleaseHdc(hdc);
            }
            bmp.Save(path, ImageFormat.Png);
            return ok;
        }
    }
}
'@
[SandboxWindow]::PhysicalPixels()
function Save-SandboxShot([string]$name) {
    $pids = @(Get-Process WindowsSandboxRemoteSession, WindowsSandboxClient, WindowsSandbox -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    $hwnd = if ($pids) { [SandboxWindow]::Find([int[]]$pids) } else { [IntPtr]::Zero }
    if ($hwnd -eq [IntPtr]::Zero) { return $false }
    [SandboxWindow]::Save($hwnd, (Join-Path $out "shots\$name.png"))
}

$Show = $Show -or $KeepOpen
Write-Host "Screen recording with real input, in Windows Sandbox (results in $out)"
. (Join-Path $PSScriptRoot 'window.ps1')
Start-SandboxWindow $sandboxExe $wsb -Show:$Show
$sw = [Diagnostics.Stopwatch]::StartNew()
$done = Join-Path $out 'done.txt'
$shoot = Join-Path $out 'shoot'
while (-not (Test-Path $done) -and $sw.Elapsed.TotalMinutes -lt $TimeoutMinutes) {
    foreach ($request in @(Get-ChildItem $shoot -File -ErrorAction SilentlyContinue)) {
        # Off the screen the window is not drawn: the request is only taken away, so the script inside goes on
        if ($Show) { try { [void](Save-SandboxShot $request.Name) } catch { Write-Host "Picture $($request.Name): $($_.Exception.Message)" } }
        Remove-Item $request.FullName -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 150
}
if (-not (Test-Path $done)) { Write-Host "Not finished after $TimeoutMinutes minutes, see $out\log.txt" }
# Close the sandbox (everything inside is discarded); see run.ps1 for why not from inside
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

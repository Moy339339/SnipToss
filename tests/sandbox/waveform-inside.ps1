# Runs inside Windows Sandbox (started by tests/sandbox/waveform.ps1): the waveform of a video and of a sound file driven with the real
# mouse, wheel and keyboard (SendInput), which the e2e tests cannot do: they dispatch events inside the page, which skips the system's
# cursor, its wheel messages and how the browser turns them into pointer and wheel events.
# What happened is read three ways: the UI's state through WebView2's debugging port, the notes from disk, and the mouse cursor the
# system shows (GetCursorInfo; the screenshots draw it in too).
#
# Results: C:\Out\results.json, log.txt, shots\, the notes files, the app's log and settings; done.txt when finished.
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'This script only runs inside Windows Sandbox (tests/sandbox/waveform.ps1): it drives the mouse and the keyboard' }
$In = 'C:\In'
$Out = 'C:\Out'
$App = 'C:\App'
$Media = 'C:\Media'
New-Item -ItemType Directory -Force "$Out\shots" | Out-Null

Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace WaveTest {
    public static class Win {
        public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

        /// <summary>Puts a window in front with the keyboard (a background process may only do that from the front window's input queue)</summary>
        public static bool Raise(IntPtr hwnd) {
            uint pid;
            var front = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
            var me = GetCurrentThreadId();
            if (front != 0 && front != me) AttachThreadInput(me, front, true);
            BringWindowToTop(hwnd);
            var ok = SetForegroundWindow(hwnd);
            if (front != 0 && front != me) AttachThreadInput(me, front, false);
            return ok;
        }

        /// <summary>The first visible descendant window of this class (the page's own window inside WebView2)</summary>
        public static IntPtr FindChild(IntPtr parent, string cls) {
            var found = IntPtr.Zero;
            EnumChildWindows(parent, (h, l) => {
                var s = new StringBuilder(256);
                GetClassName(h, s, 256);
                if (s.ToString() == cls && IsWindowVisible(h)) { found = h; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }
    }

    /// <summary>Mouse, wheel and keyboard through SendInput: what the system and every program see is the same as from the devices</summary>
    public static class Input {
        [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)] struct INPUT {
            [FieldOffset(0)] public uint type;
            [FieldOffset(8)] public MOUSEINPUT mi;
            [FieldOffset(8)] public KEYBDINPUT ki;
        }
        [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
        [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }

        static void Mouse(uint flags, int x = 0, int y = 0, int data = 0) {
            var i = new INPUT { type = 0 };
            i.mi.dwFlags = flags;
            i.mi.mouseData = unchecked((uint)data);
            if ((flags & 0x8000) != 0) {
                i.mi.dx = (int)Math.Round(x * 65535.0 / (Win.GetSystemMetrics(0) - 1));
                i.mi.dy = (int)Math.Round(y * 65535.0 / (Win.GetSystemMetrics(1) - 1));
            }
            if (SendInput(1, new[] { i }, Marshal.SizeOf<INPUT>()) != 1) throw new InvalidOperationException("SendInput (mouse) was refused: " + Marshal.GetLastWin32Error());
        }

        /// <summary>Moves the pointer there along a straight line, a few pixels at a time (a jump would skip the mouse-move messages hover and drag rely on)</summary>
        public static void MoveTo(int x, int y, int ms = 250) {
            POINT from;
            GetCursorPos(out from);
            var steps = Math.Max(2, ms / 12);
            for (var s = 1; s <= steps; s++) {
                Mouse(0x8001, from.X + (x - from.X) * s / steps, from.Y + (y - from.Y) * s / steps);
                Thread.Sleep(12);
            }
        }

        public static void Down() { Mouse(0x0002); }
        public static void Up() { Mouse(0x0004); }

        public static void Click(int x, int y) {
            MoveTo(x, y);
            Thread.Sleep(120);
            Down();
            Thread.Sleep(70);
            Up();
        }

        public static void DoubleClick(int x, int y) {
            MoveTo(x, y);
            Thread.Sleep(120);
            Down(); Thread.Sleep(50); Up();
            Thread.Sleep(90);
            Down(); Thread.Sleep(50); Up();
        }

        /// <summary>Wheel notches: positive rolls away from the user (up), as a mouse wheel does</summary>
        public static void Wheel(int notches) {
            var one = Math.Sign(notches);
            for (var n = 0; n < Math.Abs(notches); n++) { Mouse(0x0800, 0, 0, one * 120); Thread.Sleep(60); }
        }

        static void Key(ushort vk, bool up) {
            var i = new INPUT { type = 1 };
            i.ki.wVk = vk;
            i.ki.dwFlags = up ? 2u : 0u;
            if (SendInput(1, new[] { i }, Marshal.SizeOf<INPUT>()) != 1) throw new InvalidOperationException("SendInput (keyboard) was refused: " + Marshal.GetLastWin32Error());
        }
        public static void KeyDown(ushort vk) { Key(vk, false); }
        public static void KeyUp(ushort vk) { Key(vk, true); }

        public static void Chord(params ushort[] keys) {
            foreach (var k in keys) { Key(k, false); Thread.Sleep(40); }
            Thread.Sleep(60);
            for (var n = keys.Length - 1; n >= 0; n--) { Key(keys[n], true); Thread.Sleep(40); }
        }

        /// <summary>
        /// Types the text as characters, not as keys: the sandbox's input method is Chinese, and whether it starts out composing pinyin is not
        /// up to this script. When it does, letters typed as keys go into a composition, and Enter ends that instead of saving the note
        /// </summary>
        public static void Type(string text) {
            foreach (var c in text) {
                foreach (var up in new[] { false, true }) {
                    var i = new INPUT { type = 1 };
                    i.ki.wScan = c;
                    i.ki.dwFlags = 4u | (up ? 2u : 0u); // KEYEVENTF_UNICODE
                    if (SendInput(1, new[] { i }, Marshal.SizeOf<INPUT>()) != 1) throw new InvalidOperationException("SendInput (text) was refused: " + Marshal.GetLastWin32Error());
                    Thread.Sleep(15);
                }
            }
        }
    }

    /// <summary>The mouse cursor the system shows: which standard one it is, or a program's own image ("custom")</summary>
    public static class Pointer {
        [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }
        [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
        [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
        [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr instance, IntPtr name);
        [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
        [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);

        static readonly int[] Ids = { 32512, 32513, 32514, 32515, 32649, 32644, 32645, 32646, 32642, 32643, 32648, 32650 };
        static readonly string[] Names = { "arrow", "ibeam", "wait", "cross", "hand", "sizewe", "sizens", "sizeall", "sizenwse", "sizenesw", "no", "appstarting" };

        public static string Kind() {
            var ci = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
            if (!GetCursorInfo(ref ci) || ci.hCursor == IntPtr.Zero) return "none";
            for (var i = 0; i < Ids.Length; i++) if (LoadCursor(IntPtr.Zero, new IntPtr(Ids[i])) == ci.hCursor) return Names[i];
            return "custom";
        }

        /// <summary>Draws the cursor as it is now onto a device context whose top left is at (originX, originY) on screen</summary>
        public static void DrawOn(IntPtr hdc, int originX, int originY) {
            var ci = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
            if (!GetCursorInfo(ref ci) || ci.hCursor == IntPtr.Zero) return;
            int hx = 0, hy = 0;
            ICONINFO info;
            if (GetIconInfo(ci.hCursor, out info)) {
                hx = info.xHotspot; hy = info.yHotspot;
                if (info.hbmMask != IntPtr.Zero) DeleteObject(info.hbmMask);
                if (info.hbmColor != IntPtr.Zero) DeleteObject(info.hbmColor);
            }
            DrawIconEx(hdc, ci.pt.X - hx - originX, ci.pt.Y - hy - originY, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
        }
    }
}
'@
# Physical pixels everywhere: the screenshots, the window rectangles, SendInput and the cursor
[void][WaveTest.Win]::SetProcessDpiAwarenessContext([IntPtr]-4)

# ---------- Recording what happened ----------
$results = [System.Collections.Generic.List[object]]::new()
$script:phase = 'setup'
$script:shotN = 0

function Say([string]$m) { Add-Content -Path "$Out\log.txt" -Value "$(Get-Date -Format 'HH:mm:ss') [$script:phase] $m" -Encoding utf8 }

function Save-Results { [IO.File]::WriteAllText("$Out\results.json", ($results | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false)) }

function Check([string]$name, [bool]$ok, $detail = '') {
    $results.Add([ordered]@{ phase = $script:phase; name = $name; ok = $ok; detail = "$detail" })
    Say ('{0} {1}{2}' -f ($ok ? 'PASS' : 'FAIL'), $name, ($detail ? ": $detail" : ''))
    Save-Results
}

function Info([string]$name, $detail) {
    $results.Add([ordered]@{ phase = $script:phase; name = $name; ok = $null; detail = "$detail" })
    Say "INFO $name - $detail"
    Save-Results
}

function Phase([string]$name, [scriptblock]$body) {
    $script:phase = $name
    Say '-- start'
    try {
        & $body
    } catch {
        Check 'This step did not finish (script error)' $false "$($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)"
        Shot 'error'
    }
    Leave-State
    Say '-- end'
}

# The app's window as a person sees it, with the mouse cursor drawn in (a screen capture leaves the cursor out)
function Shot([string]$name) {
    $script:shotN++
    $w = Main-Window
    $r = if ($w) { $w } else { [pscustomobject]@{ Left = 0; Top = 0; Width = [WaveTest.Win]::GetSystemMetrics(0); Height = [WaveTest.Win]::GetSystemMetrics(1) } }
    $bmp = [System.Drawing.Bitmap]::new([Math]::Max(1, $r.Width), [Math]::Max(1, $r.Height))
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
        $hdc = $g.GetHdc()
        try { [WaveTest.Pointer]::DrawOn($hdc, $r.Left, $r.Top) } finally { $g.ReleaseHdc($hdc) }
        $bmp.Save(('{0}\shots\{1:D2}-{2}-{3}.png' -f $Out, $script:shotN, $script:phase, $name), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

function Wait-Until([string]$what, [double]$seconds, [scriptblock]$test) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $seconds) {
        $v = & $test
        if ($v) { return $v }
        Start-Sleep -Milliseconds 120
    }
    throw "Waited $seconds s for $what"
}

function Soon([scriptblock]$test, [double]$seconds = 3) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $seconds) {
        if (& $test) { return $true }
        Start-Sleep -Milliseconds 100
    }
    $false
}

# ---------- The app's window, and the page in it ----------
function Pid-Of([IntPtr]$h) { $p = 0; [void][WaveTest.Win]::GetWindowThreadProcessId($h, [ref]$p); [int]$p }

function Main-Window {
    $pids = @(Get-Process SnipToss -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if (-not $pids) { return $null }
    $found = [System.Collections.Generic.List[object]]::new()
    [void][WaveTest.Win]::EnumWindows({
            param($h, $l)
            if ($pids -contains (Pid-Of $h) -and [WaveTest.Win]::IsWindowVisible($h)) {
                $r = [WaveTest.Win+RECT]::new()
                [void][WaveTest.Win]::GetWindowRect($h, [ref]$r)
                $found.Add([pscustomobject]@{ Handle = $h; Left = $r.Left; Top = $r.Top; Width = $r.Right - $r.Left; Height = $r.Bottom - $r.Top })
            }
            return $true
        }, [IntPtr]::Zero)
    $found | Sort-Object { $_.Width * $_.Height } -Descending | Select-Object -First 1
}

$Cdp = 'http://127.0.0.1:9333'
function Invoke-Cdp([string]$expression) {
    $targets = Invoke-RestMethod "$Cdp/json" -TimeoutSec 3 -NoProxy
    $page = @($targets | Where-Object { $_.type -eq 'page' -and $_.url -notlike 'edge://*' })[0]
    if (-not $page) { throw 'No UI page on the debugging port' }
    $ws = [System.Net.WebSockets.ClientWebSocket]::new()
    $ws.Options.Proxy = $null
    $cts = [System.Threading.CancellationTokenSource]::new(15000)
    try {
        $null = $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $cts.Token).GetAwaiter().GetResult()
        $msg = @{ id = 1; method = 'Runtime.evaluate'; params = @{ expression = $expression; returnByValue = $true; awaitPromise = $true } } | ConvertTo-Json -Compress -Depth 5
        $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
        $null = $ws.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult()
        $buf = [byte[]]::new(65536)
        $ms = [IO.MemoryStream]::new()
        do {
            $r = $ws.ReceiveAsync([ArraySegment[byte]]::new($buf), $cts.Token).GetAwaiter().GetResult()
            $ms.Write($buf, 0, $r.Count)
        } while (-not $r.EndOfMessage)
        $resp = [Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json
        $err = $resp.result.exceptionDetails
        if ($err) { throw "Error running in the UI: $($err.exception.description ?? $err.text)" }
        return $resp.result.result.value
    } finally {
        $ws.Dispose()
        $cts.Dispose()
    }
}
function Js([string]$expression) { Invoke-Cdp $expression }
function JsObj([string]$expression) { $j = Invoke-Cdp "JSON.stringify($expression)"; if ($null -eq $j) { $null } else { $j | ConvertFrom-Json } }

# Where an element is, in the page's pixels: l t r b w h and the middle x y (null when there is none)
function Box([string]$selector, [int]$index = 0) {
    $q = $selector | ConvertTo-Json
    JsObj "(() => { const e = document.querySelectorAll($q)[$index]; if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()"
}
function Count([string]$selector) { $q = $selector | ConvertTo-Json; [int](Js "document.querySelectorAll($q).length") }
function Has([string]$selector) { (Count $selector) -gt 0 }

# Page pixels → screen pixels: the page's own window inside WebView2 is where the page is, scaled by the display's scale. Without such a
# window (WebView2 drawing through composition), the pointer is put on a point and where the page sees it says the same
function Map-Page {
    $w = Main-Window
    $child = [WaveTest.Win]::FindChild($w.Handle, 'Chrome_RenderWidgetHostHWND')
    if ($child -ne [IntPtr]::Zero) {
        $r = [WaveTest.Win+RECT]::new()
        [void][WaveTest.Win]::GetWindowRect($child, [ref]$r)
        $script:page = [pscustomobject]@{ Left = $r.Left; Top = $r.Top; Scale = ($r.Right - $r.Left) / [double](Js 'innerWidth'); By = 'the page''s window' }
        return
    }
    $scale = [double](Js 'devicePixelRatio')
    $x = $w.Left + [int]($w.Width / 2)
    $y = $w.Top + [int]($w.Height / 2)
    [WaveTest.Input]::MoveTo($x, $y)
    Start-Sleep -Milliseconds 300
    $seen = JsObj 'window.__pointer'
    if (-not $seen) { throw 'The page did not see the pointer' }
    $script:page = [pscustomobject]@{ Left = $x - $seen[0] * $scale; Top = $y - $seen[1] * $scale; Scale = $scale; By = 'the pointer' }
}
function ToScreen([double]$x, [double]$y) { , @([int][Math]::Round($page.Left + $x * $page.Scale), [int][Math]::Round($page.Top + $y * $page.Scale)) }
function MoveCss([double]$x, [double]$y, [int]$ms = 250) { $p = ToScreen $x $y; [WaveTest.Input]::MoveTo($p[0], $p[1], $ms) }
function ClickCss([double]$x, [double]$y) { $p = ToScreen $x $y; [WaveTest.Input]::Click($p[0], $p[1]) }
function DoubleClickCss([double]$x, [double]$y) { $p = ToScreen $x $y; [WaveTest.Input]::DoubleClick($p[0], $p[1]) }
# A drag through these points (page pixels), the button held all the way; $held runs before the release
function DragCss([object[]]$points, [scriptblock]$held = $null, [int]$ms = 300) {
    MoveCss $points[0][0] $points[0][1] 200
    Start-Sleep -Milliseconds 150
    [WaveTest.Input]::Down()
    Start-Sleep -Milliseconds 80
    for ($i = 1; $i -lt $points.Count; $i++) { MoveCss $points[$i][0] $points[$i][1] $ms }
    Start-Sleep -Milliseconds 200
    if ($held) { & $held }
    [WaveTest.Input]::Up()
    Start-Sleep -Milliseconds 500
}
function Click-Selector([string]$selector) { $b = Box $selector; if (-not $b) { throw "Nothing to click: $selector" }; ClickCss $b.x $b.y }

$Keys = @{ Ctrl = 0x11; Enter = 0x0D; Esc = 0x1B; Space = 0x20; T = 0x54 }
function Press([string]$key) { [WaveTest.Input]::Chord([uint16]$Keys[$key]) }

function Pick-Tool([string]$tool) {
    Click-Selector ".hdr-tools [data-tool=$tool]"
    Wait-Until "the $tool tool" 3 { (Js "document.querySelector('.hdr-tools .tool-btn.is-on')?.dataset.tool ?? ''") -eq $tool } | Out-Null
}

# ---------- Time on the bar ----------
function Duration { [double](Js "document.querySelector('video').duration") }
# The time at a page x, as the bar lays it out (zoomed in, the lane is wider than the bar)
function TimeAt([double]$x) { $lane = Box '.track-lane'; ($x - $lane.l) / $lane.w * (Duration) }
# How close a time must be: four page pixels' worth on the bar as it is now
function Slack { 4 * (Duration) / (Box '.track-lane').w }
function Near([double]$a, [double]$b, [double]$slack) { [Math]::Abs($a - $b) -le $slack }

# ---------- Notes ----------
function Notes([string]$item) {
    $f = Get-ChildItem $Media -Recurse -Force -Filter "*$item.json" -ErrorAction SilentlyContinue | Where-Object { $_.DirectoryName -like '*annotations*' } | Select-Object -First 1
    if (-not $f) { return @() }
    try { @((Get-Content $f.FullName -Raw | ConvertFrom-Json).annotations) } catch { @() }
}
function Saved-Note([string]$item, [string]$body) { Wait-Until "the note ""$body"" on disk" 6 { Notes $item | Where-Object body -eq $body | Select-Object -First 1 } }

function Composer-Open { [bool](Js "!!document.querySelector('.composer')") }
function Draft-Marks { @(JsObj "[...document.querySelectorAll('.track-mark.is-draft')].map(e => e.className)") }
# Writes a note in the composer that has just opened, with the keyboard, and saves it with Enter
function Write-Note([string]$body) {
    Wait-Until 'the composer' 5 { Composer-Open } | Out-Null
    Start-Sleep -Milliseconds 250
    $focus = Js "document.activeElement?.className ?? ''"
    if ($focus -notmatch 'composer-text') { Check 'The composer has the keyboard when it opens' $false $focus }
    [WaveTest.Input]::Type($body)
    Start-Sleep -Milliseconds 150
    Press 'Enter'
    Wait-Until 'the composer to close' 5 { -not (Composer-Open) } | Out-Null
}

# Whatever a step left open: the composer, the row of colors, a held button
function Leave-State {
    try {
        [WaveTest.Input]::Up()
        if (Composer-Open) { Press 'Esc'; Start-Sleep -Milliseconds 300 }
        if (Has '.mark-colors') { Press 'Esc'; Start-Sleep -Milliseconds 300 }
        if (Js "!!document.querySelector('.sound-stroke-live')") { Check 'No stroke is left on the screen after the step' $false }
    } catch { Say "Leaving the step: $($_.Exception.Message)" }
}

function Open-Item([string]$name) {
    $q = $name | ConvertTo-Json
    $row = JsObj "(() => { const e = [...document.querySelectorAll('.lib-row')].find(r => r.textContent.includes($q)); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + Math.min(80, r.width / 2), y: r.top + r.height / 2 }; })()"
    if (-not $row) { throw "$name is not in the library" }
    ClickCss $row.x $row.y
    Wait-Until "$name to open" 10 { (Js 'document.title') -eq $name } | Out-Null
    Wait-Until "the waveform of $name" 20 { Has '.track[data-wave="on"] .wave[data-read="all"]' } | Out-Null
    Start-Sleep -Milliseconds 400
}

# A point under the waveform where a press starts a stroke: the blank part of the row of controls (not on a button), at or right of x
function Below-Point([double]$x) {
    $y = (Box '.transport-row').y
    $gap = Box '.transport-gap'
    [pscustomobject]@{ x = [Math]::Min([Math]::Max($x, $gap.l + 4), $gap.r - 4); y = $y }
}

function Settings { Get-Content "$App\data\settings.json" -Raw | ConvertFrom-Json }

# ============================== Steps ==============================

Phase 'start' {
    $os = Get-CimInstance Win32_OperatingSystem
    Info 'System' "$($os.Caption) $($os.Version), screen $([WaveTest.Win]::GetSystemMetrics(0))x$([WaveTest.Win]::GetSystemMetrics(1)) at $([WaveTest.Win]::GetDpiForSystem()) dpi"
    Copy-Item "$In\app" $App -Recurse
    Copy-Item "$In\media" $Media -Recurse
    New-Item -ItemType Directory -Force "$App\data" | Out-Null
    # Chinese UI, the first-run dialog, the tour and the hints counted as seen, the media folder in the library with the video open
    $settings = [ordered]@{
        Migrations = 2
        Library    = @([ordered]@{ Path = $Media })
        Expanded   = @($Media)
        Selected   = "$Media\tour.mp4"
        Prefs      = [ordered]@{ language = 'zh-CN'; onboarding = @('welcome', 'tour', 'hint.copy', 'hint.video', 'hint.audio', 'hint.drawing', 'hint.capture', 'hint.pin', 'hint.color', 'new.record') }
    }
    [IO.File]::WriteAllText("$App\data\settings.json", ($settings | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))

    # The sandbox's Windows has no WebView2 runtime (a normal Windows 11 ships with it)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $w = Start-Process "$In\MicrosoftEdgeWebView2RuntimeInstallerX64.exe" -ArgumentList '/silent', '/install' -PassThru
    $null = $w.Handle
    if (-not $w.WaitForExit(300000)) { $w.Kill() }
    Info 'WebView2 runtime' "installed in $([int]$sw.Elapsed.TotalSeconds) s"
    # Every process in here is an elevated administrator: WebView2 then takes debugging arguments only from the machine-wide policy (see inside.ps1)
    $policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
    New-Item $policy -Force | Out-Null
    Set-ItemProperty $policy -Name 'SnipToss.exe' -Value '--remote-debugging-port=9333'

    $env:SNIPTOSS_PERF_LOG = "$Out\perf.txt"
    $script:appProcess = Start-Process "$App\SnipToss.exe" -PassThru
    Wait-Until 'the UI' 120 { (Test-Path $env:SNIPTOSS_PERF_LOG) -and (Select-String -Path $env:SNIPTOSS_PERF_LOG -Pattern 'UI ready' -Quiet) } | Out-Null
    Wait-Until 'the debugging port' 60 { try { [bool](Js 'document.title') } catch { $false } } | Out-Null
    $main = Main-Window
    [void][WaveTest.Win]::ShowWindow($main.Handle, 3)
    Start-Sleep -Seconds 2
    [void][WaveTest.Win]::Raise((Main-Window).Handle)
    Start-Sleep -Milliseconds 500
    Js "(window.__pointer = null, addEventListener('pointermove', e => (window.__pointer = [e.clientX, e.clientY]), true), 'ok')" | Out-Null
    Map-Page
    Info 'Page on screen' "left $($page.Left), top $($page.Top), $($page.Scale) screen pixels to a page pixel (found by $($page.By)), page $(Js 'innerWidth')x$(Js 'innerHeight')"
    # The mapping is what the page sees: the pointer put on a point lands on that point
    MoveCss 300 200
    Start-Sleep -Milliseconds 300
    $seen = JsObj 'window.__pointer'
    Check 'The pointer lands where it is put (page and screen line up)' ($seen -and [Math]::Abs($seen[0] - 300) -le 2 -and [Math]::Abs($seen[1] - 200) -le 2) ($seen -join ',')
    Wait-Until 'the video' 10 { (Js 'document.title') -eq 'tour.mp4' } | Out-Null
    # A video opens with the progress bar alone, which scrubs; the button beside the volume stands the waveform on it
    Wait-Until 'the video to be ready' 10 { [bool](Js "document.querySelector('video').duration > 0") } | Out-Null
    $bar = Box '.track-rail'
    DragCss @(@(($bar.l + $bar.w * 0.2), $bar.y), @(($bar.l + $bar.w * 0.6), $bar.y)) { Shot 'plain-bar' }
    $t = [double](Js "document.querySelector('video').currentTime")
    Check 'The video opens with the progress bar alone, and a drag on it goes to where it is let go' (-not (Has '.wave') -and (Near $t ((Duration) * 0.6) ((Duration) * 0.02))) ("{0:N2} s of {1:N2}" -f $t, (Duration))
    ClickCss ($bar.l + 2) $bar.y
    Click-Selector '.transport-row button[aria-label^="显示波形"]'
    Wait-Until 'the video''s waveform' 20 { Has '.track[data-wave="on"] .wave[data-read="all"]' } | Out-Null
    $rail = Box '.track-rail'
    Check 'The button beside the volume draws the waveform on the bar, which stays where it was' ((Near $rail.y $bar.y 1) -and (Near $rail.l $bar.l 1) -and (Near (Box '.wave').b $rail.t 5)) "bar at $($bar.y) → $($rail.y), waveform down to $((Box '.wave').b)"
    Shot 'started'
}

# The tools' cursors: over the waveform and the blank row under it the tool's own, as over the picture; the controls keep theirs
Phase 'cursors' {
    $wave = Box '.wave'
    $below = Below-Point ($wave.l + $wave.w * 0.5)
    $pic = Box 'video'
    $play = Box '.transport-row .icon-btn'
    foreach ($tool in 'point', 'rect', 'pen', 'arrow') {
        Pick-Tool $tool
        MoveCss $pic.x $pic.y
        Start-Sleep -Milliseconds 300
        $onPicture = [WaveTest.Pointer]::Kind()
        MoveCss ($wave.l + $wave.w * 0.5) $wave.y
        Start-Sleep -Milliseconds 300
        $onWave = [WaveTest.Pointer]::Kind()
        if ($tool -in 'point', 'rect') { Shot "$tool-on-waveform" }
        MoveCss $below.x $below.y
        Start-Sleep -Milliseconds 300
        $onRow = [WaveTest.Pointer]::Kind()
        if ($tool -eq 'point') { Shot 'point-under-waveform' }
        MoveCss $play.x $play.y
        Start-Sleep -Milliseconds 300
        $onButton = [WaveTest.Pointer]::Kind()
        Check "$tool tool: its own cursor over the picture, the waveform and the blank row under it; a plain one over the play button" ($onPicture -eq 'custom' -and $onWave -eq 'custom' -and $onRow -eq 'custom' -and $onButton -ne 'custom') "picture $onPicture, waveform $onWave, row $onRow, button $onButton"
    }
    Pick-Tool 'select'
    MoveCss ($wave.l + $wave.w * 0.5) $wave.y
    Start-Sleep -Milliseconds 300
    $sel = [WaveTest.Pointer]::Kind()
    Check 'Select tool: a standard cursor over the waveform' ($sel -ne 'custom') $sel
}

# The progress bar the waveform stands on scrubs with any tool in hand, from anywhere on it, and writes nothing
function Test-Seek {
    foreach ($tool in 'select', 'rect') {
        Pick-Tool $tool
        $bar = Box '.track-seek'
        MoveCss ($bar.l + $bar.w * 0.2) $bar.y
        Start-Sleep -Milliseconds 300
        $cursor = [WaveTest.Pointer]::Kind()
        DragCss @(@(($bar.l + $bar.w * 0.2), $bar.y), @(($bar.l + $bar.w * 0.7), $bar.y)) { if ($tool -eq 'select') { Shot 'scrubbing' } }
        $t = [double](Js "document.querySelector('video').currentTime")
        $d = Duration
        Check "$tool tool: a drag on the progress bar goes to where it is let go" (Near $t ($d * 0.7) ($d * 0.02)) ("{0:N2} s of {1:N2}" -f $t, $d)
        Check "$tool tool: a plain cursor over the progress bar, and no note box after the drag" ($cursor -eq 'arrow' -and -not (Has '.composer')) "cursor $cursor"
    }
    Pick-Tool 'select'
    ClickCss ((Box '.track-seek').l + 2) (Box '.track-seek').y
}
Phase 'seek' { Test-Seek }

# Ctrl + wheel zooms around the pointer, the wheel alone pans, the strip under the waveform is the window in view
Phase 'zoom' {
    Pick-Tool 'select'
    $wave = Box '.wave'
    $x = $wave.l + $wave.w * 0.5
    MoveCss $x $wave.y
    Start-Sleep -Milliseconds 300
    $t0 = TimeAt $x
    $before = JsObj '({ dpr: devicePixelRatio, w: innerWidth, scale: visualViewport.scale })'
    [WaveTest.Input]::KeyDown(0x11)
    Start-Sleep -Milliseconds 80
    [WaveTest.Input]::Wheel(6)
    Start-Sleep -Milliseconds 80
    [WaveTest.Input]::KeyUp(0x11)
    Start-Sleep -Milliseconds 500
    $win = Box '.track-window'
    $strip = Box '.track-strip'
    Check 'Ctrl + wheel on the waveform zooms in: the strip shows, its window narrower than the strip' ($win -and $strip -and $win.w -lt $strip.w * 0.8) "window $($win.w) of $($strip.w)"
    $after = JsObj '({ dpr: devicePixelRatio, w: innerWidth, scale: visualViewport.scale })'
    Check 'Ctrl + wheel does not zoom the whole window' ($after.dpr -eq $before.dpr -and $after.w -eq $before.w -and $after.scale -eq 1) "before $($before | ConvertTo-Json -Compress), after $($after | ConvertTo-Json -Compress)"
    $t1 = TimeAt $x
    Check 'The moment under the pointer stays under it' (Near $t0 $t1 0.3) ("{0:N2} s → {1:N2} s" -f $t0, $t1)
    Shot 'zoomed'

    $left0 = (Box '.track-window').l
    [WaveTest.Input]::Wheel(-3)
    Start-Sleep -Milliseconds 400
    $left1 = (Box '.track-window').l
    Check 'The wheel alone pans along' ($left1 -ne $left0) "window from $left0 to $left1"

    # The strip: drag the window, pull its right end
    $win = Box '.track-window'
    $start = [Math]::Max($win.l + 8, $win.x - 40)
    DragCss @(@($start, $win.y), @(($start - 60), $win.y))
    $moved = Box '.track-window'
    Check 'Dragging the window on the strip pans' (Near $moved.l ($win.l - 60) 6) "left $($win.l) → $($moved.l)"
    DragCss @(@(($moved.r - 2), $moved.y), @(($moved.r - 50), $moved.y))
    $pulled = Box '.track-window'
    Check 'Pulling the window''s end on the strip zooms in further' ($pulled.w -lt $moved.w - 30) "width $($moved.w) → $($pulled.w)"

    # Playing past what is in view turns the view
    $wave = Box '.wave'
    ClickCss ($wave.r - 12) $wave.y
    Start-Sleep -Milliseconds 400
    $l0 = (Box '.track-window').l
    Press 'Space'
    Start-Sleep -Milliseconds 3500
    $playing = -not [bool](Js "document.querySelector('video').paused")
    Press 'Space'
    Start-Sleep -Milliseconds 300
    $l1 = (Box '.track-window').l
    Check 'Playing past the part in view turns the view to the playhead' ($playing -and $l1 -gt $l0 + 2) "playing $playing, window left $l0 → $l1"

    # A box drawn while zoomed in lands on the times under it: put the window at the end first, away from the marks the later steps make
    $strip = Box '.track-strip'
    $win = Box '.track-window'
    DragCss @(@($win.x, $win.y), @(($strip.r + 40), $win.y))
    Pick-Tool 'rect'
    $wave = Box '.wave'
    $a = $wave.l + $wave.w * 0.35
    $b = $wave.l + $wave.w * 0.55
    $ta = TimeAt $a
    $tb = TimeAt $b
    $slack = Slack
    DragCss @(@($a, ($wave.y - 4)), @($b, ($wave.y + 6)))
    Write-Note 'zoomed box'
    $n = Saved-Note 'tour.mp4' 'zoomed box'
    Check 'A box drawn while zoomed in lands on the times under it' ($n.anchor.sound -and (Near $n.anchor.time.start $ta $slack) -and (Near $n.anchor.time.end $tb $slack)) ("{0:N3}–{1:N3} s, expected {2:N3}–{3:N3}" -f $n.anchor.time.start, $n.anchor.time.end, $ta, $tb)
    Shot 'zoomed-box'
    Pick-Tool 'select'
    DoubleClickCss (Box '.track-strip').x (Box '.track-strip').y
    Start-Sleep -Milliseconds 400
    Check 'Double-clicking the strip shows all of it again' (-not (Has '.track-strip')) "lane width $((Box '.track-lane').w), bar $((Box '.track').w)"
}

Phase 'pin' {
    Pick-Tool 'point'
    $wave = Box '.wave'
    $x = $wave.l + $wave.w * 0.2
    $t = TimeAt $x
    $slack = Slack
    ClickCss $x $wave.y
    Wait-Until 'the composer' 5 { Composer-Open } | Out-Null
    $draft = Draft-Marks
    Check 'A click with the pin on the waveform opens the composer, the pin already on the waveform' ($draft -match 'is-sound' -and $draft -match 'is-moment') ($draft -join ' | ')
    Shot 'pin-composer'
    Write-Note 'pin on wave'
    $n = Saved-Note 'tour.mp4' 'pin on wave'
    Check 'The pin is saved at the moment clicked, as a mark on the sound' ($n.anchor.sound -and $null -eq $n.anchor.time.end -and -not $n.anchor.shapes -and (Near $n.anchor.time.start $t $slack)) ("{0:N3} s, expected {1:N3}" -f $n.anchor.time.start, $t)
    $badge = Box ".track-badge.is-pin[data-id=""$($n.id)""]"
    $mark = Box ".track-mark[data-id=""$($n.id)""]"
    Check 'Its number is a pushpin with its tip on the moment' ($badge -and $mark -and [Math]::Abs($badge.l - $mark.l) -le 2) "pin left $($badge.l), line $($mark.l)"

    $below = Below-Point ($wave.l + $wave.w * 0.27)
    $t = TimeAt $below.x
    ClickCss $below.x $below.y
    Write-Note 'pin below'
    $n = Saved-Note 'tour.mp4' 'pin below'
    Check 'A click with the pin in the blank row under the waveform puts it at that moment' ($n.anchor.sound -and (Near $n.anchor.time.start $t $slack)) ("{0:N3} s, expected {1:N3}" -f $n.anchor.time.start, $t)
    Shot 'pins'
}

# The canvas area around the picture (if the picture leaves room there): a press there starts a stroke too
function Canvas-Blank {
    $area = Box '.video-area'
    $pic = Box 'video'
    if ($area.b - $pic.b -ge 24) { return [pscustomobject]@{ y = ($pic.b + $area.b) / 2; where = 'under the picture' } }
    if ($pic.t - $area.t -ge 24) { return [pscustomobject]@{ y = ($area.t + $pic.t) / 2; where = 'over the picture' } }
    $null
}

Phase 'rect' {
    Pick-Tool 'rect'
    $wave = Box '.wave'
    $slack = Slack
    $from = Below-Point ($wave.l + $wave.w * 0.34)
    $to = $wave.l + $wave.w * 0.46
    $ta = TimeAt $from.x
    $tb = TimeAt $to
    $script:during = $null
    DragCss @(@($from.x, $from.y), @($to, ($wave.t - 14))) {
        $script:during = JsObj "(() => { const s = document.querySelector('.sound-stroke-live'); const r = s?.querySelector('rect:last-of-type'); const o = document.querySelector('.sound-readout'); return { stroke: !!s, rect: !!r, dashed: !!r && (r.getAttribute('stroke-dasharray') || getComputedStyle(r).strokeDasharray) !== 'none' && !!(r.getAttribute('stroke-dasharray') || getComputedStyle(r).strokeDasharray), readout: o?.classList.contains('is-on') ? o.textContent : '', span: !document.querySelector('.track-span')?.hidden }; })()"
        Shot 'rect-held'
    }
    Check 'While dragging from under the waveform: a solid rectangle follows the hand, the stretch it covers is lit, the times are beside the pointer' ($during.stroke -and $during.rect -and -not $during.dashed -and $during.span -and $during.readout -match '–') ($during | ConvertTo-Json -Compress)
    Write-Note 'box from below'
    $n = Saved-Note 'tour.mp4' 'box from below'
    Check 'The box is saved on the stretch it covered' ($n.anchor.sound -and (Near $n.anchor.time.start $ta $slack) -and (Near $n.anchor.time.end $tb $slack)) ("{0:N3}–{1:N3} s, expected {2:N3}–{3:N3}" -f $n.anchor.time.start, $n.anchor.time.end, $ta, $tb)
    $script:boxId = $n.id

    $blank = Canvas-Blank
    if ($blank) {
        $a = $wave.l + $wave.w * 0.08
        $b = $wave.l + $wave.w * 0.14
        $ta = TimeAt $a
        $tb = TimeAt $b
        DragCss @(@($a, $blank.y), @($b, ($wave.y + 4)))
        Write-Note 'box from canvas'
        $n = Saved-Note 'tour.mp4' 'box from canvas'
        Check "A rectangle started in the canvas $($blank.where) and drawn onto the waveform marks that stretch" ($n.anchor.sound -and (Near $n.anchor.time.start $ta $slack) -and (Near $n.anchor.time.end $tb $slack)) ("{0:N3}–{1:N3} s, expected {2:N3}–{3:N3}" -f $n.anchor.time.start, $n.anchor.time.end, $ta, $tb)
    } else {
        Info 'Rectangle from the canvas around the picture' 'the picture fills the canvas area here: nothing to start from'
    }

    # A rectangle drawn on the blank row only, never reaching the waveform, marks nothing
    $p = Below-Point ($wave.l + $wave.w * 0.6)
    DragCss @(@($p.x, ($p.y - 2)), @(($p.x + 60), ($p.y + 6)))
    Start-Sleep -Milliseconds 500
    Check 'A rectangle that never reaches the waveform marks nothing' (-not (Composer-Open))
}

Phase 'pen' {
    Pick-Tool 'pen'
    $wave = Box '.wave'
    $slack = Slack
    $from = Below-Point ($wave.l + $wave.w * 0.5)
    $xs = @(0.5, 0.52, 0.54, 0.56, 0.58, 0.6) | ForEach-Object { $wave.l + $wave.w * $_ }
    $points = @(, @($from.x, $from.y))
    $up = $true
    foreach ($x in $xs[1..($xs.Count - 1)]) {
        $points += , @($x, ($up ? $wave.t - 10 : $wave.b + 4))
        $up = -not $up
    }
    $ta = TimeAt $from.x
    $tb = TimeAt $xs[-1]
    $script:during = $null
    DragCss $points {
        $script:during = JsObj "(() => { const l = document.querySelector('.sound-stroke-live polyline:last-of-type'); return { points: l ? l.getAttribute('points').trim().split(/\s+/).length : 0, readout: document.querySelector('.sound-readout.is-on')?.textContent ?? '' }; })()"
        Shot 'pen-held'
    } 200
    Check 'While drawing freehand the line follows every turn of the hand (not a rectangle)' ($during.points -ge 10 -and $during.readout -match '–') ($during | ConvertTo-Json -Compress)
    Write-Note 'pen'
    $n = Saved-Note 'tour.mp4' 'pen'
    Check 'A freehand line over the waveform marks the stretch it covers' ($n.anchor.sound -and (Near $n.anchor.time.start $ta ($slack * 1.5)) -and (Near $n.anchor.time.end $tb ($slack * 1.5))) ("{0:N3}–{1:N3} s, expected {2:N3}–{3:N3}" -f $n.anchor.time.start, $n.anchor.time.end, $ta, $tb)
}

Phase 'arrow' {
    Pick-Tool 'arrow'
    $wave = Box '.wave'
    $pic = Box 'video'
    $slack = Slack
    $head = $wave.l + $wave.w * 0.68
    $t = TimeAt $head
    $script:during = $null
    DragCss @(@(($pic.l + $pic.w * 0.6), ($pic.t + $pic.h * 0.6)), @($head, $wave.y)) {
        $script:during = JsObj "(() => ({ line: !!document.querySelector('.sound-stroke-live line'), head: !!document.querySelector('.sound-stroke-live path'), readout: document.querySelector('.sound-readout.is-on')?.textContent ?? '' }))()"
        Shot 'arrow-held'
    }
    Check 'While pulling an arrow from the picture to the waveform: the line and its head are drawn, the moment is beside the pointer' ($during.line -and $during.head -and $during.readout -and $during.readout -notmatch '–') ($during | ConvertTo-Json -Compress)
    $draft = Draft-Marks
    Check 'Its head on the waveform: a pin there' ($draft -match 'is-sound' -and $draft -match 'is-moment') ($draft -join ' | ')
    Write-Note 'arrow'
    $n = Saved-Note 'tour.mp4' 'arrow'
    Check 'The arrow is saved as a pin at the moment its head pointed at' ($n.anchor.sound -and $null -eq $n.anchor.time.end -and (Near $n.anchor.time.start $t $slack)) ("{0:N3} s, expected {1:N3}" -f $n.anchor.time.start, $t)

    # Strokes that start on the picture mark the picture
    $count = @(Notes 'tour.mp4').Count
    DragCss @(@(($pic.l + $pic.w * 0.3), ($pic.t + $pic.h * 0.3)), @(($pic.l + $pic.w * 0.45), ($pic.t + $pic.h * 0.45)))
    Wait-Until 'the composer' 5 { Composer-Open } | Out-Null
    Check 'An arrow drawn on the picture is a mark on the picture' ((Draft-Marks).Count -eq 0 -or -not ((Draft-Marks) -match 'is-sound')) (Draft-Marks)
    Press 'Esc'
    Start-Sleep -Milliseconds 400
    Pick-Tool 'rect'
    DragCss @(@(($pic.l + $pic.w * 0.3), ($pic.b - 40)), @(($pic.l + $pic.w * 0.4), $wave.y))
    Wait-Until 'the composer' 5 { Composer-Open } | Out-Null
    Check 'A rectangle started on the picture stays on the picture, though it was drawn down to the waveform' (-not ((Draft-Marks) -match 'is-sound')) (Draft-Marks)
    Shot 'rect-from-picture'
    Press 'Esc'
    Start-Sleep -Milliseconds 400
    Check 'Leaving those with Esc saves nothing' (@(Notes 'tour.mp4').Count -eq $count) "$(@(Notes 'tour.mp4').Count) notes"
}

# With Select: a mark on the sound is picked (row of colors), moved, resized and opened like one on the picture
Phase 'select' {
    Pick-Tool 'select'
    $wave = Box '.wave'
    $notes = Notes 'tour.mp4'
    $box = $notes | Where-Object body -eq 'box from below'
    $pin = $notes | Where-Object body -eq 'pin on wave'
    $mark = Box ".track-mark[data-id=""$($box.id)""]"
    ClickCss $mark.x $wave.y
    $bar = Soon { Has '.mark-colors' }
    Check 'A click on a box on the waveform picks it: its row of colors comes up' $bar
    Shot 'picked'
    if ($bar) {
        $sw = Box '.mark-colors .menu-swatch' 3
        ClickCss $sw.x $sw.y
        $c = Wait-Until 'the new color' 5 { (Notes 'tour.mp4' | Where-Object id -eq $box.id).color }
        Check 'Picking a color in the row recolors the mark' ($c -match '^#[0-9a-fA-F]{6}$') $c
        Press 'Esc'
        Start-Sleep -Milliseconds 300
    }

    $before = Notes 'tour.mp4' | Where-Object id -eq $box.id
    $slack = Slack
    $mark = Box ".track-mark[data-id=""$($box.id)""]"
    $dt = 60 * (Duration) / (Box '.track-lane').w
    DragCss @(@($mark.x, $wave.y), @(($mark.x + 60), $wave.y))
    $moved = Wait-Until 'the move to be saved' 6 { $n = Notes 'tour.mp4' | Where-Object id -eq $box.id; if ($n.anchor.time.start -ne $before.anchor.time.start) { $n } }
    $len0 = $before.anchor.time.end - $before.anchor.time.start
    $len1 = $moved.anchor.time.end - $moved.anchor.time.start
    Check 'Dragging the box along the waveform moves it, its length kept' ((Near ($moved.anchor.time.start - $before.anchor.time.start) $dt $slack) -and (Near $len0 $len1 0.01)) ("moved {0:N3} s (expected {1:N3}), length {2:N3} → {3:N3}" -f ($moved.anchor.time.start - $before.anchor.time.start), $dt, $len0, $len1)

    $mark = Box ".track-mark[data-id=""$($box.id)""]"
    MoveCss ($mark.r - 1) $wave.y
    Start-Sleep -Milliseconds 300
    $endCursor = [WaveTest.Pointer]::Kind()
    $dt = 40 * (Duration) / (Box '.track-lane').w
    DragCss @(@(($mark.r - 1), $wave.y), @(($mark.r + 39), $wave.y))
    $pulled = Wait-Until 'the new end to be saved' 6 { $n = Notes 'tour.mp4' | Where-Object id -eq $box.id; if ($n.anchor.time.end -ne $moved.anchor.time.end) { $n } }
    Check 'Pulling its right end makes it longer; its start stays' ((Near ($pulled.anchor.time.end - $moved.anchor.time.end) $dt $slack) -and (Near $pulled.anchor.time.start $moved.anchor.time.start 0.002)) ("end +{0:N3} s (expected {1:N3}), cursor over the end: {2}" -f ($pulled.anchor.time.end - $moved.anchor.time.end), $dt, $endCursor)
    Check 'Over the end of a box the cursor says it can be pulled' ($endCursor -eq 'sizewe') $endCursor

    $pinMark = Box ".track-mark[data-id=""$($pin.id)""]"
    DoubleClickCss $pinMark.l $wave.y
    $opened = Soon { Composer-Open }
    $text = if ($opened) { Js "document.querySelector('.composer-text')?.value ?? ''" } else { '' }
    Check 'Double-clicking a pin on the waveform opens its note' ($opened -and $text -eq 'pin on wave') $text
    Press 'Esc'
    Start-Sleep -Milliseconds 300

    # The card is found by its text: its data-annot is the panel's own key, not the note's id
    $card = JsObj "(() => { const e = [...document.querySelectorAll('.card')].find((c) => c.textContent.includes('box from below')); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 20) }; })()"
    if ($card) {
        MoveCss $card.x $card.y
        Check 'Pointing at its card in the notes panel lights the box on the waveform' (Soon { Has ".track-mark.is-hover[data-id=""$($box.id)""]" }) ''
        Shot 'card-hover'
    } else {
        Check 'Its card is in the notes panel' $false
    }
}

# How much of the window the waveform takes: pulled by the divider between the picture and the bar
Phase 'height' {
    Pick-Tool 'select'
    $h0 = (Box '.wave').h
    $s = Box '.wave-splitter'
    MoveCss $s.x $s.y
    Start-Sleep -Milliseconds 300
    $cursor = [WaveTest.Pointer]::Kind()
    Check 'Over the divider above the waveform the cursor is the up-and-down one' ($cursor -eq 'sizens') $cursor
    DragCss @(@($s.x, $s.y), @($s.x, ($s.y - 100))) { Shot 'divider-held' }
    $h1 = (Box '.wave').h
    $saved = if (Soon { (Settings).Prefs.waveHeight }) { (Settings).Prefs.waveHeight } else { $null }
    Check 'Pulling the divider up 100 pixels makes the waveform 100 taller, and it is remembered' ((Near $h1 ($h0 + 100) 3) -and (Near $saved $h1 2)) "height $h0 → $h1, saved $saved"
    Shot 'taller'
    Pick-Tool 'point'
    $s = Box '.wave-splitter'
    DragCss @(@($s.x, $s.y), @($s.x, ($s.y + 50)))
    $h2 = (Box '.wave').h
    Check 'With the pin in hand the divider still pulls (down 50 → 50 shorter)' (Near $h2 ($h1 - 50) 3) "height $h1 → $h2"
    $s = Box '.wave-splitter'
    DoubleClickCss $s.x $s.y
    Start-Sleep -Milliseconds 500
    $h3 = (Box '.wave').h
    $cleared = Soon { $null -eq (Settings).Prefs.waveHeight }
    Check 'Double-clicking the divider gives the default height back (and the setting goes)' ((Near $h3 $h0 2) -and $cleared) "height $h3, saved $((Settings).Prefs.waveHeight)"
    Pick-Tool 'select'
}

Phase 'audio' {
    Open-Item 'voice.m4a'
    $tools = @(JsObj "[...document.querySelectorAll('.hdr-tools [data-tool]')].map(b => b.dataset.tool)")
    Check 'A sound file''s toolbar has Select, the pin and the rectangle, and no Timestamped Comment' (($tools -join ',') -eq 'select,point,rect' -and -not (Has '.hdr-tools .tool-timed')) ($tools -join ',')
    Shot 'opened'
    Test-Seek
    $wave = Box '.wave'
    $slack = Slack

    Pick-Tool 'point'
    $x = $wave.l + $wave.w * 0.25
    $t = TimeAt $x
    ClickCss $x ($wave.t - 60)
    Write-Note 'audio pin'
    $n = Saved-Note 'voice.m4a' 'audio pin'
    Check 'A click with the pin in the blank canvas above the waveform puts a pin at that moment' ($n.anchor.sound -and (Near $n.anchor.time.start $t $slack)) ("{0:N3} s, expected {1:N3}" -f $n.anchor.time.start, $t)

    Pick-Tool 'rect'
    $a = $wave.l + $wave.w * 0.45
    $b = $wave.l + $wave.w * 0.6
    $ta = TimeAt $a
    $tb = TimeAt $b
    DragCss @(@($a, ($wave.t - 80)), @($b, $wave.y)) { Shot 'rect-held' }
    Write-Note 'audio box'
    $n = Saved-Note 'voice.m4a' 'audio box'
    Check 'A rectangle from the blank canvas into the waveform boxes that stretch' ($n.anchor.sound -and (Near $n.anchor.time.start $ta $slack) -and (Near $n.anchor.time.end $tb $slack)) ("{0:N3}–{1:N3} s, expected {2:N3}–{3:N3}" -f $n.anchor.time.start, $n.anchor.time.end, $ta, $tb)
    DragCss @(@($a, ($wave.t - 140)), @($b, ($wave.t - 70)))
    Start-Sleep -Milliseconds 500
    Check 'A rectangle that stays in the blank canvas marks nothing' (-not (Composer-Open))

    Pick-Tool 'select'
    # The box just saved is still picked: the first click in the blank canvas only lets go of it (as on a picture), the next ones play and pause
    $blank = @(($wave.l + $wave.w * 0.8), ($wave.t - 100))
    ClickCss @blank
    Start-Sleep -Milliseconds 400
    $first = if ([bool](Js "document.querySelector('video').paused")) { 'paused' } else { 'playing' }
    $picked = Has '.mark-colors'
    if ($first -eq 'playing') { ClickCss @blank; Start-Sleep -Milliseconds 400 }
    ClickCss @blank
    $playing = Soon { -not [bool](Js "document.querySelector('video').paused") }
    ClickCss @blank
    $paused = Soon { [bool](Js "document.querySelector('video').paused") }
    Check 'With Select a click in the blank canvas plays, another pauses' ($playing -and $paused -and -not (Composer-Open)) "first click: $first, still picked: $picked; then playing $playing, paused $paused"

    Press 'T'
    $opened = Soon { Composer-Open }
    $draft = Draft-Marks
    Check 'T puts a pin at the playhead and opens the composer' ($opened -and $draft -match 'is-sound' -and $draft -match 'is-moment') ($draft -join ' | ')
    Press 'Esc'
    Start-Sleep -Milliseconds 300

    MoveCss ($wave.l + $wave.w * 0.5) ($wave.t - 50)
    Start-Sleep -Milliseconds 200
    [WaveTest.Input]::KeyDown(0x11)
    Start-Sleep -Milliseconds 80
    [WaveTest.Input]::Wheel(5)
    Start-Sleep -Milliseconds 80
    [WaveTest.Input]::KeyUp(0x11)
    Start-Sleep -Milliseconds 500
    Check 'Ctrl + wheel in the canvas beside the waveform zooms in too' (Has '.track-window')
    Shot 'zoomed'
    $strip = Box '.track-strip'
    if ($strip) { DoubleClickCss $strip.x $strip.y; Start-Sleep -Milliseconds 400 }
    Check 'Double-clicking the strip shows all of it again' (-not (Has '.track-strip'))

    $h0 = (Box '.wave').h
    $lower = Box '.wave-grip.is-lower'
    DragCss @(@($lower.x, $lower.y), @($lower.x, ($lower.y + 60)))
    $h1 = (Box '.wave').h
    Check 'Pulling the waveform''s lower edge down 60 makes it taller (it grows both ways)' (Near $h1 ($h0 + 120) 4) "height $h0 → $h1"
    $upper = Box '.wave-grip:not(.is-lower)'
    DragCss @(@($upper.x, $upper.y), @($upper.x, ($upper.y + 30)))
    $h2 = (Box '.wave').h
    Check 'Pulling its upper edge down makes it shorter' (Near $h2 ($h1 - 60) 4) "height $h1 → $h2"
    Shot 'height'
    $upper = Box '.wave-grip:not(.is-lower)'
    DoubleClickCss $upper.x $upper.y
    Start-Sleep -Milliseconds 500
    Check 'Double-clicking an edge gives the default height back' (Near (Box '.wave').h $h0 2) "height $((Box '.wave').h)"

    Open-Item 'voice.mp3'
    Check 'An MP3 opens with its waveform drawn' $true
    Shot 'mp3'
}

$script:phase = 'done'
Copy-Item "$App\data\settings.json" "$Out\settings.json" -ErrorAction SilentlyContinue
Get-ChildItem $Media -Recurse -Force -Filter '*.json' -ErrorAction SilentlyContinue | Where-Object { $_.DirectoryName -like '*annotations*' } | ForEach-Object { Copy-Item $_.FullName "$Out\notes-$($_.Name)" }
Get-Process SnipToss -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
Copy-Item "$App\data\logs" "$Out\applogs" -Recurse -ErrorAction SilentlyContinue
$errors = @(Get-ChildItem "$Out\applogs" -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Select-String -Path $_.FullName -Pattern '\[ERROR\]' } | ForEach-Object { $_.Line })
Check 'No errors in the app''s log' ($errors.Count -eq 0) ($errors -join ' ‖ ')
$failed = @($results | Where-Object { $_.ok -eq $false }).Count
$passed = @($results | Where-Object { $_.ok -eq $true }).Count
Say "All done: $passed passed, $failed failed"
[IO.File]::WriteAllText("$Out\done.txt", "passed=$passed failed=$failed`n", [Text.UTF8Encoding]::new($false))

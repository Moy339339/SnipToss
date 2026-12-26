# Runs inside Windows Sandbox (started by tests/sandbox/recording.ps1): screen recording driven with the real mouse and keyboard
# (SendInput), which the shell tests cannot do without taking over the developer's own pointer.
#
# What it covers that tests/shell/recording.spec.ts cannot: the global hotkeys pressed for real, a selection dragged with the mouse,
# the overlay's and the bar's buttons clicked with the mouse, the tooltips, and where the keyboard focus is while recording
# (clicking the bar must not take it from the window being recorded). And, on the overlay itself, a Ctrl+C that another program sends
# right after a drag.
#
# The recording's frame and bar are excluded from screen capture, so a screenshot taken in here cannot show them: for those the script
# asks the host for a picture of the sandbox window (a file in C:\Out\shoot, see Host-Shot) and recording.ps1 takes it.
#
# Results: C:\Out\results.json, log.txt, shots\, the recorded videos, the app's log and settings; done.txt when finished.
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'This script only runs inside Windows Sandbox (tests/sandbox/recording.ps1): it drives the mouse and the keyboard' }
$In = 'C:\In'
$Out = 'C:\Out'
$App = 'C:\App'
$cfg = Get-Content "$In\config.json" -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Force "$Out\shots", "$Out\shoot" | Out-Null

Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace RecTest {
    public static class Win {
        public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

        /// <summary>
        /// Puts a window in front of the others and gives it the keyboard, for setting the stage between steps (a person would click its
        /// taskbar button). A background process is not allowed to do that on its own, so it joins the input queue of the window in front first
        /// </summary>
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
    }

    /// <summary>Mouse and keyboard through SendInput: what the system and every program see is the same as from the devices</summary>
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

        static void Mouse(uint flags, int x = 0, int y = 0) {
            var i = new INPUT { type = 0 };
            i.mi.dwFlags = flags;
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
        public static void RightClick() { Mouse(0x0008); Thread.Sleep(60); Mouse(0x0010); }

        public static void Click(int x, int y) {
            MoveTo(x, y);
            Thread.Sleep(120);
            Down();
            Thread.Sleep(70);
            Up();
        }

        static void Key(ushort vk, bool up) {
            var i = new INPUT { type = 1 };
            i.ki.wVk = vk;
            i.ki.dwFlags = up ? 2u : 0u;
            if (SendInput(1, new[] { i }, Marshal.SizeOf<INPUT>()) != 1) throw new InvalidOperationException("SendInput (keyboard) was refused: " + Marshal.GetLastWin32Error());
        }

        /// <summary>Presses the keys in order, holds them, and releases them in reverse: Chord(0x11, 0x12, 0x52) is Ctrl+Alt+R</summary>
        public static void Chord(params ushort[] keys) {
            foreach (var k in keys) { Key(k, false); Thread.Sleep(40); }
            Thread.Sleep(60);
            for (var n = keys.Length - 1; n >= 0; n--) { Key(keys[n], true); Thread.Sleep(40); }
        }

        /// <summary>The same, all in one go with no time in between: how a program presses keys for the user</summary>
        public static void Burst(params ushort[] keys) {
            var all = new INPUT[keys.Length * 2];
            for (var n = 0; n < all.Length; n++) {
                all[n].type = 1;
                all[n].ki.wVk = n < keys.Length ? keys[n] : keys[all.Length - 1 - n];
                all[n].ki.dwFlags = n < keys.Length ? 0u : 2u;
            }
            if (SendInput((uint)all.Length, all, Marshal.SizeOf<INPUT>()) != all.Length) throw new InvalidOperationException("SendInput (keyboard) was refused: " + Marshal.GetLastWin32Error());
        }
    }
}
'@
# Coordinates in physical pixels everywhere: the screenshots, UI Automation's rectangles and SendInput
[void][RecTest.Win]::SetProcessDpiAwarenessContext([IntPtr]-4)

# ---------- Recording what happened ----------
$results = [System.Collections.Generic.List[object]]::new()
$script:phase = 'setup'
$script:shotN = 0

function Say([string]$m) {
    Add-Content -Path "$Out\log.txt" -Value "$(Get-Date -Format 'HH:mm:ss') [$script:phase] $m" -Encoding utf8
}

function Save-Results {
    [IO.File]::WriteAllText("$Out\results.json", ($results | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
}

function Check([string]$name, [bool]$ok, $detail = '') {
    $results.Add([ordered]@{ phase = $script:phase; name = $name; ok = $ok; detail = "$detail" })
    Say ('{0} {1}{2}' -f ($ok ? 'PASS' : 'FAIL'), $name, ($detail ? ": $detail" : ''))
    Save-Results
}

# Records a piece of information (neither pass nor fail)
function Note([string]$name, $detail) {
    $results.Add([ordered]@{ phase = $script:phase; name = $name; ok = $null; detail = "$detail" })
    Say "INFO $name - $detail"
    Save-Results
}

function Phase([string]$name, [scriptblock]$body) {
    if ($cfg.only -and $name -ne 'env' -and $cfg.only -notcontains $name) { return }
    $script:phase = $name
    Say '-- start'
    try {
        & $body
    } catch {
        Check 'This step did not finish (script error)' $false "$($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)"
        Shot 'error'
        Host-Shot 'error'
    }
    # Whatever state the step ended in: no overlay and no recording left for the next one
    Leave-Capture
    Say '-- end'
}

# A screenshot taken in here: everything except the recording's frame and bar (they are excluded from capture)
function Shot([string]$name) {
    $script:shotN++
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
        $bmp.Save(('{0}\shots\{1:D2}-{2}-{3}.png' -f $Out, $script:shotN, $script:phase, $name), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

# A picture of the sandbox window taken by the host, which sees what a person would: the frame, the bar and its tooltips included.
# The request is a file; recording.ps1 saves shots\<n>-<phase>-<name>-host.png and deletes the request. Nobody answering
# (the script started by hand) only costs the wait
function Host-Shot([string]$name) {
    $script:shotN++
    $request = '{0}\shoot\{1:D2}-{2}-{3}-host' -f $Out, $script:shotN, $script:phase, $name
    [IO.File]::WriteAllText($request, '')
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ((Test-Path $request) -and $sw.Elapsed.TotalSeconds -lt 8) { Start-Sleep -Milliseconds 100 }
    if (Test-Path $request) {
        Remove-Item $request -Force -ErrorAction SilentlyContinue
        if (-not $script:hostSilent) { Say 'The host did not take the picture asked for (no more are asked for in this run)' }
        $script:hostSilent = $true
    }
}

function Wait-Until([string]$what, [int]$seconds, [scriptblock]$test) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $seconds) {
        $v = & $test
        if ($v) { return $v }
        Start-Sleep -Milliseconds 150
    }
    throw "Waited $seconds s for $what"
}

# Whether something becomes true within a moment (focus and settings follow a click a little later)
function Soon([scriptblock]$test, [double]$seconds = 3) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $seconds) {
        if (& $test) { return $true }
        Start-Sleep -Milliseconds 100
    }
    $false
}

# ---------- Windows and their controls ----------
function Rect-Of([IntPtr]$hwnd) {
    $r = [RecTest.Win+RECT]::new()
    [void][RecTest.Win]::GetWindowRect($hwnd, [ref]$r)
    $r
}

function Title-Of([IntPtr]$hwnd) {
    $t = [Text.StringBuilder]::new(512)
    [void][RecTest.Win]::GetWindowText($hwnd, $t, 512)
    "$t"
}

function Pid-Of([IntPtr]$hwnd) {
    $p = 0
    [void][RecTest.Win]::GetWindowThreadProcessId($hwnd, [ref]$p)
    [int]$p
}

# The visible top-level windows of a process, topmost first
function Top-Windows([int[]]$pids) {
    $found = [System.Collections.Generic.List[object]]::new()
    [void][RecTest.Win]::EnumWindows({
            param($h, $l)
            if ($pids -contains (Pid-Of $h) -and [RecTest.Win]::IsWindowVisible($h)) {
                $r = Rect-Of $h
                $found.Add([pscustomobject]@{ Handle = $h; Title = (Title-Of $h); Left = $r.Left; Top = $r.Top; Width = $r.Right - $r.Left; Height = $r.Bottom - $r.Top })
            }
            return $true
        }, [IntPtr]::Zero)
    $found
}

function App-Pids { @(Get-Process SnipToss -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }

function App-Windows { Top-Windows (App-Pids) }

# Who has the keyboard: "<process name>|<window title>"
function Foreground {
    $h = [RecTest.Win]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) { return 'nothing' }
    $p = Get-Process -Id (Pid-Of $h) -ErrorAction SilentlyContinue
    "$($p.ProcessName)|$(Title-Of $h)"
}

# A control in one of the app's windows by its automation id: its name, whether it is enabled, and the middle of it on screen
function Find-Control([string]$id, [IntPtr]$window = [IntPtr]::Zero) {
    $windows = if ($window -ne [IntPtr]::Zero) { @([pscustomobject]@{ Handle = $window }) } else { @(App-Windows) }
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
    foreach ($w in $windows) {
        try {
            $e = [System.Windows.Automation.AutomationElement]::FromHandle($w.Handle).FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        } catch { continue }
        if (-not $e) { continue }
        $b = $e.Current.BoundingRectangle
        if ($b.IsEmpty) { continue }
        return [pscustomobject]@{
            Id = $id; Name = $e.Current.Name; Enabled = $e.Current.IsEnabled; Status = $e.Current.ItemStatus; Window = $w.Handle
            X = [int]($b.X + $b.Width / 2); Y = [int]($b.Y + $b.Height / 2); Left = [int]$b.X; Top = [int]$b.Y; Width = [int]$b.Width; Height = [int]$b.Height
        }
    }
    $null
}

# The automation ids of the buttons in a window, left to right
function Button-Ids([IntPtr]$hwnd) {
    $all = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    @($all | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.AutomationId -and -not $_.Current.BoundingRectangle.IsEmpty } |
            Sort-Object { $_.Current.BoundingRectangle.X } | ForEach-Object { $_.Current.AutomationId })
}

# Rests the pointer on a control and returns the text of the tooltip that comes up ('' when none does): a tooltip is a window of its own,
# so it is whichever of the app's windows was not there before
function Hover-Tip($control, [string]$shot = '') {
    $before = @(App-Windows | ForEach-Object { $_.Handle })
    [RecTest.Input]::MoveTo($control.X, $control.Y)
    $tip = ''
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 2.5 -and -not $tip) {
        Start-Sleep -Milliseconds 150
        foreach ($w in @(App-Windows | Where-Object { $before -notcontains $_.Handle })) {
            try {
                $root = [System.Windows.Automation.AutomationElement]::FromHandle($w.Handle)
                $names = @($root.Current.Name) + @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name })
                $tip = (@($names | Where-Object { $_ } | Select-Object -Unique) -join ' ').Trim()
            } catch { }
            if ($tip) { break }
        }
    }
    if ($shot) { Host-Shot $shot }
    $tip
}

function Click-Control($control) { [RecTest.Input]::Click($control.X, $control.Y) }

# ---------- The app, and a window to record ----------
$Keys = @{ Ctrl = 0x11; Alt = 0x12; Enter = 0x0D; Esc = 0x1B; A = 0x41; C = 0x43; M = 0x4D; R = 0x52; V = 0x56 }

function Press-RecordHotkey { [RecTest.Input]::Chord($Keys.Ctrl, $Keys.Alt, $Keys.R) }

function Press-CaptureHotkey { [RecTest.Input]::Chord($Keys.Ctrl, $Keys.Alt, $Keys.A) }

function Screen-Size { [pscustomobject]@{ Width = [RecTest.Win]::GetSystemMetrics(0); Height = [RecTest.Win]::GetSystemMetrics(1) } }

# The capture overlay: the app's window that covers the whole screen
function Overlay {
    $s = Screen-Size
    App-Windows | Where-Object { $_.Width -ge $s.Width -and $_.Height -ge $s.Height } | Select-Object -First 1
}

# The recording bar: the app's window that holds the Done button of a recording (the overlay's own Done is in a full-screen window)
function Bar {
    $s = Screen-Size
    foreach ($w in @(App-Windows | Where-Object { $_.Width -lt $s.Width -and $_.Height -lt 200 -and $_.Height -gt 20 })) {
        if (Find-Control 'pause' $w.Handle) { return $w }
    }
    $null
}

function Settings { Get-Content "$App\data\settings.json" -Raw | ConvertFrom-Json }

function Recordings { @(Get-ChildItem "$App\data" -Recurse -Filter 'rec-*.mp4' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime) }

# Ends whatever is on screen: Esc closes an overlay, and a recording is thrown away with the bar's own button
function Leave-Capture {
    try {
        if (Overlay) { [RecTest.Input]::Chord($Keys.Esc); Start-Sleep -Milliseconds 600 }
        $bar = Bar
        if ($bar) {
            $discard = Find-Control 'discard' $bar.Handle
            if ($discard) { Click-Control $discard; Start-Sleep -Milliseconds 800 }
        }
    } catch { Say "Leaving the capture: $($_.Exception.Message)" }
}

# The window that is recorded: a text box that shows what it is typed (and writes it to a file the checks read) and a counter that keeps the picture moving.
# A process of its own, so that it has the keyboard focus the way any other program would
$Typed = "$env:TEMP\rec-target-typed.txt"
function Start-Target {
    $s = Screen-Size
    $script:target = [pscustomobject]@{ Left = [int]($s.Width * 0.08); Top = [int]($s.Height * 0.12); Width = [int]($s.Width * 0.5); Height = [int]($s.Height * 0.5) }
    $code = @"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
`$form = [System.Windows.Forms.Form]::new()
`$form.Text = 'Recording target'
`$form.StartPosition = 'Manual'
`$form.AutoScaleMode = 'None'
`$form.SetBounds($($target.Left), $($target.Top), $($target.Width), $($target.Height))
`$form.BackColor = [System.Drawing.Color]::FromArgb(250, 250, 252)
`$label = [System.Windows.Forms.Label]::new()
`$label.SetBounds(20, 16, 400, 40)
`$label.Font = [System.Drawing.Font]::new('Segoe UI', 18)
`$box = [System.Windows.Forms.TextBox]::new()
`$box.Multiline = `$true
`$box.ImeMode = 'Disable'
`$box.SetBounds(20, 70, $($target.Width - 60), $($target.Height - 150))
`$box.Font = [System.Drawing.Font]::new('Consolas', 16)
`$box.add_TextChanged({ [IO.File]::WriteAllText('$Typed', `$box.Text) })
`$form.Controls.AddRange(@(`$label, `$box))
`$n = 0
`$timer = [System.Windows.Forms.Timer]::new()
`$timer.Interval = 100
`$timer.add_Tick({ `$script:n++; `$label.Text = 'tick ' + `$script:n })
`$timer.Start()
[IO.File]::WriteAllText('$Typed', '')
[System.Windows.Forms.Application]::Run(`$form)
"@
    $file = "$env:TEMP\rec-target.ps1"
    [IO.File]::WriteAllText($file, $code, [Text.UTF8Encoding]::new($false))
    $script:targetProcess = Start-Process 'C:\Tools\pwsh\pwsh.exe' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $file -PassThru
    $w = Wait-Until 'the target window' 30 { Top-Windows @($script:targetProcess.Id) | Where-Object Title -eq 'Recording target' }
    # Where it really is, in physical pixels (its own process may be scaled by the system)
    $script:target = [pscustomobject]@{ Handle = $w.Handle; Left = $w.Left; Top = $w.Top; Width = $w.Width; Height = $w.Height }
}

# The stage every step starts from: the target in front of everything (the app's main window stays open behind it) with the keyboard
# in its text box
function Focus-Target {
    [void][RecTest.Win]::Raise($target.Handle)
    Start-Sleep -Milliseconds 300
    [RecTest.Input]::Click($target.Left + [int]($target.Width / 2), $target.Top + [int]($target.Height / 2))
    Start-Sleep -Milliseconds 300
    if ((Foreground) -ne 'pwsh|Recording target') { throw "The target window could not be put in front: the foreground is $(Foreground)" }
}

function Target-Has-Keyboard { Soon { (Foreground) -eq 'pwsh|Recording target' } }

# The pointer somewhere in the region, off the bar and the toolbar
function Rest-Pointer { [RecTest.Input]::MoveTo($region.Left + 80, $region.Top + 120, 120) }

function Typed { if (Test-Path $Typed) { [IO.File]::ReadAllText($Typed) } else { '' } }

# Types one letter and says whether the target's text box got it
function Type-Reaches-Target([string]$letter) {
    $before = Typed
    [RecTest.Input]::Chord([uint16][char]$letter.ToUpperInvariant())
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 2) {
        if ((Typed) -eq "$before$letter") { return $true }
        Start-Sleep -Milliseconds 100
    }
    $false
}

# The region the tests select: inside the target window, away from its edges. Dragged the way a person would: press, move, release.
# -Now returns at the release, without the moment a person takes before doing anything else
function Select-Region([switch]$Now) {
    $script:region = [pscustomobject]@{ Left = $target.Left + 12; Top = $target.Top + 8; Right = $target.Left + $target.Width - 40; Bottom = $target.Top + $target.Height - 30 }
    [RecTest.Input]::MoveTo($region.Left, $region.Top)
    Start-Sleep -Milliseconds 150
    [RecTest.Input]::Down()
    Start-Sleep -Milliseconds 80
    [RecTest.Input]::MoveTo($region.Left + 60, $region.Top + 40, 150)
    [RecTest.Input]::MoveTo($region.Right, $region.Bottom, 450)
    Start-Sleep -Milliseconds 120
    [RecTest.Input]::Up()
    if (-not $Now) { Start-Sleep -Milliseconds 500 }
}

# What a text-selection tool does after every drag: it presses Ctrl+C to read the text that was selected
function Copy-Key-From-A-Tool([int]$after = 30) {
    Start-Sleep -Milliseconds $after
    $script:keyWentTo = Foreground
    [RecTest.Input]::Burst($Keys.Ctrl, $Keys.C)
}

# How many times the app says it ignored one: without that line the key never reached the overlay, and that it stayed open says nothing
function Ignored-Copy-Keys {
    $n = 0
    foreach ($f in @(Get-ChildItem "$App\data\logs" -Filter '*.log' -ErrorAction SilentlyContinue)) {
        $stream = [IO.FileStream]::new($f.FullName, 'Open', 'Read', 'ReadWrite, Delete')
        try { $n += [regex]::Matches([IO.StreamReader]::new($stream).ReadToEnd(), 'ignored a Ctrl\+C').Count } finally { $stream.Dispose() }
    }
    $n
}

function Wait-Recording {
    $bar = Wait-Until 'the recording bar' 15 { Bar }
    # The clock starts once the first frame is in
    Wait-Until 'the clock to start' 10 { (Find-Control 'time' $bar.Handle).Name -match '^0:0[1-9]' } | Out-Null
    $bar
}

function Wait-Recorded([int]$count) {
    Wait-Until "recording number $count to be saved" 30 { (Recordings).Count -ge $count -and -not (Bar) } | Out-Null
    Start-Sleep -Milliseconds 1500 # the main window comes up and opens it
    $file = (Recordings)[-1]
    Copy-Item $file.FullName "$Out\$script:phase-$($file.Name)" -Force
    $file
}

# ============================== Steps ==============================

Phase 'env' {
    $os = Get-CimInstance Win32_OperatingSystem
    $s = Screen-Size
    Note 'System' "$($os.Caption) $($os.Version), display language $([Globalization.CultureInfo]::CurrentUICulture.Name), screen $($s.Width)x$($s.Height) at $([RecTest.Win]::GetDpiForSystem()) dpi"
    $sound = @(Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
    Note 'Sound devices' ($sound ? ($sound -join ', ') : 'none')
    Copy-Item "$In\app" $App -Recurse
    New-Item -ItemType Directory -Force "$App\data" | Out-Null
    # Chinese UI (the tooltips are checked by their Chinese text), both hotkeys set, and the first-run dialog, the tour and the hints counted as seen
    $settings = [ordered]@{
        Library = @()
        Prefs   = [ordered]@{ language = 'zh-CN'; onboarding = @('welcome', 'tour', 'hint.copy', 'hint.video', 'hint.drawing', 'hint.capture', 'hint.pin', 'hint.color', 'new.record') }
        Capture = [ordered]@{ Hotkey = 'Ctrl+Alt+A'; RecordHotkey = 'Ctrl+Alt+R'; KeepInTray = $true; TrayHintShown = $true; SelectHintDone = $true }
    }
    [IO.File]::WriteAllText("$App\data\settings.json", ($settings | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))

    # The sandbox's Windows has no WebView2 runtime (a normal Windows 11 ships with it): without it the main window only shows a notice
    $webView2 = { @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') |
            ForEach-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).pv } | Where-Object { $_ -and $_ -ne '0.0.0.0' } | Select-Object -First 1 }
    if (-not (& $webView2) -and $cfg.webView2) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $w = Start-Process $cfg.webView2 -ArgumentList '/silent', '/install' -PassThru
        $null = $w.Handle
        if (-not $w.WaitForExit(300000)) { $w.Kill() }
        Note 'WebView2 runtime' "installed in $([int]$sw.Elapsed.TotalSeconds) s: $(& $webView2)"
    }
    $script:hasUi = [bool](& $webView2)
    if (-not $script:hasUi) { Note 'WebView2 runtime' 'not installed: recording is tested, the main window opening the video is not' }

    Start-Target
    $env:SNIPTOSS_PERF_LOG = "$Out\perf.txt"
    $script:appProcess = Start-Process "$App\SnipToss.exe" -PassThru
    if ($script:hasUi) {
        Wait-Until 'the UI' 120 { (Test-Path $env:SNIPTOSS_PERF_LOG) -and (Select-String -Path $env:SNIPTOSS_PERF_LOG -Pattern 'UI ready' -Quiet) } | Out-Null
        Start-Sleep -Seconds 3
    } else {
        Start-Sleep -Seconds 12
    }
    Check 'The app is running' (-not $script:appProcess.HasExited)
    Shot 'started'
    # The sandbox's own set-up goes on for a while after signing in, and its console window takes the keyboard when it comes up
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 40 -and ($sw.Elapsed.TotalSeconds -lt 12 -or (Get-Process rgnupdt -ErrorAction SilentlyContinue))) { Start-Sleep -Milliseconds 300 }
    Focus-Target
    Check 'The window to record has the keyboard: what is typed reaches it' (Type-Reaches-Target 'a') "foreground: $(Foreground)"
}

# The recording hotkey → the overlay only selects → Start Recording → the bar, all with the mouse → the hotkey again ends it
Phase 'direct' {
    Focus-Target
    Press-RecordHotkey
    $overlay = Wait-Until 'the capture overlay after the recording hotkey' 15 { Overlay }
    Check 'Recording hotkey (Ctrl+Alt+R, really pressed): the capture overlay comes up' $true
    $shotMode = Find-Control 'bar-shot' $overlay.Handle
    $recordMode = Find-Control 'bar-record' $overlay.Handle
    Check 'Opened for recording: the mode bar has Recording chosen' ($recordMode.Status -eq 'on' -and $shotMode.Status -eq 'off') "Screenshot: $($shotMode.Status), Recording: $($recordMode.Status)"
    $s = Screen-Size
    Check 'The mode bar is centered at the top of the screen' ([Math]::Abs(($shotMode.Left + $recordMode.Left + $recordMode.Width) / 2 - $s.Width / 2) -le 4 -and $shotMode.Top -lt 60) "Screenshot at $($shotMode.Left),$($shotMode.Top); Recording ends at $($recordMode.Left + $recordMode.Width); screen $($s.Width) wide"
    Check 'The mode bar names both modes' ($shotMode.Name -eq '截图' -and $recordMode.Name -eq '录屏') "$($shotMode.Name) / $($recordMode.Name)"
    Shot 'direct-modebar'
    Select-Region
    $ids = Button-Ids $overlay.Handle
    Check 'Opened for recording, the toolbar has the two modes, Cancel and Start Recording' (($ids -join ',') -eq 'mode-shot,mode-record,cancel,start') ($ids -join ',')
    Check 'Selecting puts the mode bar away' (-not (Find-Control 'bar-record' $overlay.Handle))
    Shot 'direct-toolbar'
    $start = Find-Control 'start' $overlay.Handle
    Check 'Start Recording says so on the button' ($start.Name -eq '开始录制') $start.Name
    Click-Control $start
    $bar = Wait-Recording
    Check 'Clicking Start Recording closes the overlay and the bar comes up' (-not (Overlay))
    Rest-Pointer
    Host-Shot 'recording'
    $b = Rect-Of $bar.Handle
    $s = Screen-Size
    Check 'The bar is on the screen, outside the region or along its bottom edge' ($b.Left -ge 0 -and $b.Top -ge 0 -and $b.Right -le $s.Width -and $b.Bottom -le $s.Height) "bar $($b.Left),$($b.Top)–$($b.Right),$($b.Bottom); region $($region.Left),$($region.Top)–$($region.Right),$($region.Bottom)"
    $ids = Button-Ids $bar.Handle
    Check 'The bar has system sound, microphone, pause, discard and Done' (($ids -join ',') -eq 'system,microphone,pause,discard,done') ($ids -join ',')

    # Where the keyboard is: with the window that was being used, not with the app
    Check 'Recording started: the keyboard is back with the window that had it' (Target-Has-Keyboard) (Foreground)
    Check 'Typing goes to the window being recorded' (Type-Reaches-Target 'b') "typed so far: $(Typed)"

    # Tooltips
    $tips = [ordered]@{}
    foreach ($id in 'system', 'microphone', 'pause', 'discard', 'done') {
        $shot = if ($id -in 'system', 'done') { "tip-$id" } else { '' }
        $tips[$id] = Hover-Tip (Find-Control $id $bar.Handle) $shot
        # Off the bar between two buttons, or the next tooltip replaces this one without a new window
        Rest-Pointer
        Start-Sleep -Milliseconds 350
    }
    Note 'Tooltips on the bar' (($tips.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '; ')
    Check 'Tooltip: system sound' ($tips.system -eq '系统声音') $tips.system
    Check 'Tooltip: microphone' ($tips.microphone -eq '麦克风') $tips.microphone
    Check 'Tooltip: pause' ($tips.pause -eq '暂停') $tips.pause
    Check 'Tooltip: discard' ($tips.discard -eq '放弃录制') $tips.discard
    Check 'Tooltip: Done names the hotkey that ends the recording' ($tips.done -match 'Ctrl\s*\+?\s*Alt\s*\+?\s*R') $tips.done
    Check 'Hovering the bar leaves the keyboard where it was' (Target-Has-Keyboard) (Foreground)

    # The sound switches: clicked with the mouse, remembered in the settings, and the keyboard stays with the recorded window
    Check 'System sound starts on, the microphone off' ((Settings).Capture.RecordSystemSound -ne $false -and -not (Settings).Capture.RecordMicrophone) "$((Settings).Capture | ConvertTo-Json -Compress)"
    Click-Control (Find-Control 'system' $bar.Handle)
    Wait-Until 'the system sound switch to be saved' 5 { (Settings).Capture.RecordSystemSound -eq $false } | Out-Null
    Check 'Clicking the speaker turns system sound off' $true
    Start-Sleep -Milliseconds 300
    Check 'Clicking the bar does not take the keyboard' ((Foreground) -eq 'pwsh|Recording target') (Foreground)
    Check 'Typing still goes to the recorded window after a click on the bar' (Type-Reaches-Target 'c') "typed so far: $(Typed)"
    Rest-Pointer
    Host-Shot 'sound-off'
    Click-Control (Find-Control 'system' $bar.Handle)
    Wait-Until 'the system sound switch to be saved' 5 { (Settings).Capture.RecordSystemSound -eq $true } | Out-Null
    Check 'Clicking it again turns system sound back on' $true
    Click-Control (Find-Control 'microphone' $bar.Handle)
    Wait-Until 'the microphone switch to be saved' 5 { (Settings).Capture.RecordMicrophone -eq $true } | Out-Null
    Check 'Clicking the microphone turns it on (no input device in the sandbox: the recording carries on)' (-not $script:appProcess.HasExited -and [bool](Bar))
    Start-Sleep -Milliseconds 1200
    Click-Control (Find-Control 'microphone' $bar.Handle)
    Wait-Until 'the microphone switch to be saved' 5 { -not (Settings).Capture.RecordMicrophone } | Out-Null
    Check 'Clicking it again turns the microphone off' $true

    # Pause and resume with the mouse
    Click-Control (Find-Control 'pause' $bar.Handle)
    Start-Sleep -Milliseconds 400
    Rest-Pointer
    $t1 = (Find-Control 'time' $bar.Handle).Name
    Start-Sleep -Milliseconds 1800
    $t2 = (Find-Control 'time' $bar.Handle).Name
    Check 'Pause: the clock stops and the button turns into Resume' ($t1 -eq $t2 -and (Find-Control 'pause' $bar.Handle).Name -eq '继续') "$t1 → $t2, button: $((Find-Control 'pause' $bar.Handle).Name)"
    Host-Shot 'paused'
    Click-Control (Find-Control 'pause' $bar.Handle)
    Rest-Pointer
    Start-Sleep -Milliseconds 1800
    $t3 = (Find-Control 'time' $bar.Handle).Name
    Check 'Resume: the clock carries on' ($t3 -ne $t2 -and (Find-Control 'pause' $bar.Handle).Name -eq '暂停') "$t2 → $t3"

    # Something to see in the video: the pointer crossing the region, and typing
    [RecTest.Input]::MoveTo($region.Left + 40, $region.Top + 200, 300)
    [RecTest.Input]::MoveTo($region.Right - 60, $region.Bottom - 80, 900)
    Check 'Typing reaches the recorded window to the end' (Type-Reaches-Target 'd') "typed: $(Typed)"
    Start-Sleep -Milliseconds 500

    # The recording hotkey ends it
    Press-RecordHotkey
    $file = Wait-Recorded 1
    Check 'Recording hotkey while recording: it ends, and the bar goes away' (-not (Bar) -and -not (Overlay)) $file.Name
    Check 'The video is in the app''s own recordings folder, named rec-<date>-<time>.mp4' ($file.Name -match '^rec-\d{8}-\d{6}\.mp4$' -and $file.DirectoryName -eq "$App\data\recordings") $file.FullName
    Check 'The video has something in it' ($file.Length -gt 20000) "$($file.Length) bytes"
    Check 'The recordings folder is in the library' (Soon { @((Settings).Library | ForEach-Object { $_.Path }) -contains "$App\data\recordings" }) (@((Settings).Library | ForEach-Object { $_.Path }) -join '; ')
    if ($script:hasUi) {
        # The window's title starts with the item that is open
        Check 'The main window comes to the front with the new video open' (Soon { (Foreground) -like "SnipToss|$($file.Name) *" } 10) (Foreground)
    }
    Shot 'opened'
    Check 'Everything typed while recording reached the recorded window, nothing else did' ((Typed) -eq 'abcd') (Typed)
}

# The capture hotkey → Recording on the mode bar, V back → select → Recording on the toolbar → Start Recording → Done on the bar, all with the mouse
Phase 'toolbar' {
    Focus-Target
    Press-CaptureHotkey
    $overlay = Wait-Until 'the capture overlay after the capture hotkey' 15 { Overlay }
    Check 'A plain capture: the mode bar has Screenshot chosen' ((Find-Control 'bar-shot' $overlay.Handle).Status -eq 'on')
    $recordMode = Find-Control 'bar-record' $overlay.Handle
    $tip = Hover-Tip $recordMode 'tip-modebar'
    Check 'Tooltip on the mode bar: Recording with its key' ($tip -match '^录屏.*V') $tip
    Click-Control $recordMode
    Check 'Clicking Recording on the mode bar chooses it' (Soon { (Find-Control 'bar-record' $overlay.Handle).Status -eq 'on' } 3)
    Shot 'modebar-record'
    [RecTest.Input]::Chord($Keys.V)
    Check 'V switches back to Screenshot' (Soon { (Find-Control 'bar-shot' $overlay.Handle).Status -eq 'on' } 3)
    Select-Region
    $ids = Button-Ids $overlay.Handle
    Check 'A screenshot selection: the toolbar starts with the two modes, then the tools' ($ids.Count -gt 6 -and ($ids[0..1] -join ',') -eq 'mode-shot,mode-record' -and $ids -contains 'done') ($ids -join ',')
    $record = Find-Control 'mode-record' $overlay.Handle
    Check 'Recording on the toolbar is enabled while nothing is drawn' ($record -and $record.Enabled -and $record.Status -eq 'off') "buttons: $($ids -join ',')"
    $tip = Hover-Tip $record
    Check 'Tooltip: Recording with its key' ($tip -match '^录屏.*V') $tip
    Click-Control $record
    Check 'Clicking Recording on the toolbar: Cancel and Start Recording take the place of the tools' (Soon { ((Button-Ids $overlay.Handle) -join ',') -eq 'mode-shot,mode-record,cancel,start' } 3) ((Button-Ids $overlay.Handle) -join ',')
    Shot 'toolbar-record'
    Click-Control (Find-Control 'start' $overlay.Handle)
    $bar = Wait-Recording
    Check 'Clicking Start Recording starts recording' (-not (Overlay))
    Check 'The keyboard is back with the window that had it' (Target-Has-Keyboard) (Foreground)
    Rest-Pointer
    Start-Sleep -Milliseconds 1500
    Click-Control (Find-Control 'done' $bar.Handle)
    $file = Wait-Recorded 2
    Check 'Clicking Done on the bar saves a second video' ($file.Length -gt 20000) "$($file.Name), $($file.Length) bytes"
    if ($script:hasUi) {
        Check 'The main window comes to the front with the second video open (the folder was in the library already)' (Soon { (Foreground) -like "SnipToss|$($file.Name) *" } 10) (Foreground)
    }
    Shot 'opened'
}

# The keyboard on the overlay: Enter starts, Esc leaves; and the bar's Discard
Phase 'discard' {
    Focus-Target
    Press-RecordHotkey
    Wait-Until 'the capture overlay' 15 { Overlay } | Out-Null
    Select-Region
    [RecTest.Input]::Chord($Keys.Esc)
    Wait-Until 'the overlay to close' 5 { -not (Overlay) } | Out-Null
    Start-Sleep -Milliseconds 800
    Check 'Esc on the overlay: nothing is recorded' (-not (Bar) -and (Recordings).Count -eq 2)

    Focus-Target
    Press-RecordHotkey
    Wait-Until 'the capture overlay' 15 { Overlay } | Out-Null
    Select-Region
    [RecTest.Input]::Chord($Keys.Enter)
    $bar = Wait-Recording
    Check 'Enter on the overlay starts recording' $true
    Start-Sleep -Milliseconds 800
    Click-Control (Find-Control 'discard' $bar.Handle)
    Wait-Until 'the bar to go away' 10 { -not (Bar) } | Out-Null
    Start-Sleep -Milliseconds 1000
    Check 'Clicking Discard: the bar goes away and no video is kept' ((Recordings).Count -eq 2) "$((Recordings).Count) videos"
    Check 'After Discard the keyboard is with the window that had it' (Target-Has-Keyboard) (Foreground)
}

# Text-selection tools press Ctrl+C by themselves right after a drag. On the overlay Ctrl+C means "done": theirs must not end the capture,
# the same key a little later must
Phase 'copykey' {
    Focus-Target
    Press-CaptureHotkey
    $overlay = Wait-Until 'the capture overlay after the capture hotkey' 15 { Overlay }
    Select-Region -Now
    Copy-Key-From-A-Tool
    Start-Sleep -Milliseconds 700
    Check 'Ctrl+C sent by a program right after the selection was dragged: the capture goes on' ([bool](Overlay) -and (Ignored-Copy-Keys) -eq 1) "the key went to $keyWentTo, ignored: $(Ignored-Copy-Keys)"
    Check 'The toolbar is there to annotate with' ([bool](Overlay) -and (Button-Ids $overlay.Handle) -contains 'done')
    Shot 'after-selecting'
    if (Overlay) {
        # The mosaic: no note box opens, which would take the key
        [RecTest.Input]::Chord($Keys.M)
        [RecTest.Input]::MoveTo($region.Left + 120, $region.Top + 120, 150)
        [RecTest.Input]::Down()
        [RecTest.Input]::MoveTo($region.Left + 260, $region.Top + 180, 250)
        [RecTest.Input]::Up()
        Copy-Key-From-A-Tool 200
        Start-Sleep -Milliseconds 500
        Check 'The same after drawing a mosaic: the capture goes on' ([bool](Overlay) -and (Ignored-Copy-Keys) -eq 2) "the key went to $keyWentTo, ignored: $(Ignored-Copy-Keys)"
        Shot 'after-drawing'
        Start-Sleep -Milliseconds 1000
        [RecTest.Input]::Chord($Keys.Ctrl, $Keys.C)
        Check 'Ctrl+C later on ends the capture as before' (Soon { -not (Overlay) } 3)
        Check 'and the screenshot is on the clipboard' (Soon { [System.Windows.Forms.Clipboard]::ContainsImage() } 3)
    }

    Focus-Target
    Press-RecordHotkey
    Wait-Until 'the capture overlay after the recording hotkey' 15 { Overlay } | Out-Null
    Select-Region -Now
    Copy-Key-From-A-Tool
    Start-Sleep -Milliseconds 1500
    Check 'Selecting a region to record: a program''s Ctrl+C does not start the recording' ([bool](Overlay) -and -not (Bar) -and (Ignored-Copy-Keys) -eq 3) "the key went to $keyWentTo, ignored: $(Ignored-Copy-Keys)"
}

$script:phase = 'done'
Get-Process SnipToss -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
if ($script:targetProcess) { Stop-Process -Id $script:targetProcess.Id -Force -ErrorAction SilentlyContinue }
Copy-Item "$App\data\logs" "$Out\applogs" -Recurse -ErrorAction SilentlyContinue
Copy-Item "$App\data\settings.json" "$Out\settings.json" -ErrorAction SilentlyContinue
# Without WebView2 the main window's own complaint about it is expected
$errors = @(Get-ChildItem "$Out\applogs" -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Select-String -Path $_.FullName -Pattern '\[ERROR\]' } | ForEach-Object { $_.Line } |
        Where-Object { $script:hasUi -or $_ -notmatch 'UI initialization failed' })
Check 'No errors in the app''s log' ($errors.Count -eq 0) ($errors -join ' ‖ ')
# In a remote session (the sandbox is one) a desktop duplication opens and is lost again at once: the recorder must settle for GDI
# after a few tries rather than reopen it every second for the whole recording
$lost = @(Get-ChildItem "$Out\applogs" -Filter '*.log' -ErrorAction SilentlyContinue | ForEach-Object { Select-String -Path $_.FullName -Pattern 'desktop duplication lost' }).Count
Check 'A desktop duplication that keeps getting lost is given up on (at most 3 tries a recording)' ($lost -le 9) "$lost times in 3 recordings"
$failed = @($results | Where-Object { $_.ok -eq $false }).Count
$passed = @($results | Where-Object { $_.ok -eq $true }).Count
Say "All done: $passed passed, $failed failed"
[IO.File]::WriteAllText("$Out\done.txt", "passed=$passed failed=$failed`n", [Text.UTF8Encoding]::new($false))
# The sandbox is closed by recording.ps1 (shutting down in here makes the sandbox window report a lost connection)

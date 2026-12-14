using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using static SnipToss.App.Native;
using Path = System.IO.Path;

namespace SnipToss.App.Capture;

/// <summary>
/// One screen recording, from the capture overlay's Record button to the finished file: a thin frame around the region and a small bar next to it
/// (time, system sound and microphone on or off, pause, discard, done) while <see cref="ScreenRecorder"/> records; neither is in the recording (both are kept out of screen grabs).
/// Nothing here takes the keyboard or activates: the app being recorded keeps working as if nothing were on top of it.
/// The finished file goes to the app's Screen Recordings folder and is handed to <see cref="Recorded"/> (the main window adds it to the library and shows it, ready to annotate)
/// </summary>
sealed class RecordingSession
{
    public static RecordingSession? Current { get; private set; }

    /// <summary>What to do with a finished recording (set by the main window: add it to the library, show the window, open it)</summary>
    public static Action<string>? Recorded { get; set; }

    /// <summary>The Screen Capture hotkey in effect, as people read it ("Ctrl Alt A"); null when there is none. Pressing it ends the recording, and the bar's Done button says so</summary>
    public static Func<string?>? Hotkey { get; set; }

    /// <summary>The frame and the paused look: the UI's --danger and --muted</summary>
    internal static readonly Color Live = CaptureOverlay.Rgb(0xff5f5f), Idle = CaptureOverlay.Rgb(0x92929a);

    readonly Settings settings;
    readonly RECT region;
    readonly Int32Rect monitor;
    readonly double scale;
    readonly string path;
    readonly ScreenRecorder recorder;
    /// <summary>Which sounds are being recorded: starts as it was left last time (Settings → Screen Capture), and the bar's two buttons switch it while recording</summary>
    readonly AudioChoice sound;
    readonly List<(HwndSource Source, Border Fill)> frame = [];
    readonly DispatcherTimer tick;
    Action? done;
    Bar? bar;
    bool started, ending;

    RecordingSession(Settings settings, RECT region, Int32Rect monitor, double scale, string path, Action? done)
    {
        (this.settings, this.region, this.monitor, this.scale, this.path, this.done) = (settings, region, monitor, scale, path, done);
        sound = new AudioChoice(settings.Capture.RecordSystemSound, settings.Capture.RecordMicrophone);
        // Always with a sound track, even with both off now: either can be switched on while recording, and a track cannot be added to a file later
        recorder = new ScreenRecorder(region, path, sound);
        tick = new DispatcherTimer(TimeSpan.FromMilliseconds(200), DispatcherPriority.Background, (_, _) => bar?.Display(recorder.Elapsed, recorder.Paused), Dispatcher.CurrentDispatcher) { IsEnabled = false };
    }

    /// <summary>
    /// "rec-20261022-140305.mp4", with "-n" for the nth within the same second: named like pasted images (paste-…), short enough to read whole in the library,
    /// with no language and no spaces in it (the path is handed to AI agents and command lines)
    /// </summary>
    internal static string FileName(DateTime at, int n) =>
        "rec-" + at.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + (n > 1 ? "-" + n.ToString(CultureInfo.InvariantCulture) : "") + ".mp4";

    /// <summary>Starts recording a region of one display</summary>
    /// <param name="wanted">The region in screen coordinates (physical pixels); it is fitted to what can be recorded (<see cref="ScreenRecorder.Fit"/>)</param>
    /// <param name="monitor">The display it is on (physical pixels)</param>
    /// <param name="scale">That display's scale</param>
    /// <param name="done">What to do when the recording ends without a file (discarded, failed): bring back the main window that was hidden for the capture</param>
    public static void Start(Settings settings, RECT wanted, Int32Rect monitor, double scale, Action? done)
    {
        if (Current is not null)
        {
            done?.Invoke();
            return;
        }
        var region = ScreenRecorder.Fit(wanted, new RECT { Left = monitor.X, Top = monitor.Y, Right = monitor.X + monitor.Width, Bottom = monitor.Y + monitor.Height });
        string path;
        try
        {
            var dir = settings.Capture.RecordingFolderOrDefault;
            Directory.CreateDirectory(dir);
            var now = DateTime.Now;
            path = Path.Combine(dir, FileName(now, 1));
            for (var n = 2; File.Exists(path); n++) path = Path.Combine(dir, FileName(now, n));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Log.Error("Screen recording: the folder could not be made", ex);
            CaptureSession.ShowError(CaptureSession.Placeholder(monitor, scale), Locale.T("capture.record.failed"), Locale.T("capture.record.failedBody"), error: ex.Message);
            done?.Invoke();
            return;
        }
        var session = new RecordingSession(settings, region, monitor, scale, path, done);
        Current = session;
        try
        {
            session.Show();
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or ArgumentException)
        {
            Log.Error("Screen recording: the frame and bar could not be shown", ex);
            session.CloseWindows();
            Current = null;
            CaptureSession.ShowError(CaptureSession.Placeholder(monitor, scale), Locale.T("capture.record.failed"), Locale.T("capture.record.failedBody"), error: ex.Message);
            done?.Invoke();
            return;
        }
        // The capture overlay that just closed is still on screen for a frame or two: start after the compositor has taken it down, or it would be the recording's first picture
        var wait = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(150) };
        wait.Tick += (_, _) =>
        {
            wait.Stop();
            if (session.ending) return;
            session.started = true;
            session.recorder.Start();
            session.tick.Start();
            var ui = Dispatcher.CurrentDispatcher;
            session.recorder.Ended.ContinueWith(t => ui.BeginInvoke(() => session.OnEnded(t.Result)), TaskScheduler.Default);
        };
        wait.Start();
    }

    /// <summary>Done (the bar's button, the capture hotkey): close the file and open it in the main window</summary>
    public void Finish() => End(keep: true);

    /// <summary>Discard: stop and throw the file away</summary>
    public void Discard() => End(keep: false);

    /// <summary>The bar's System Sound button: from now on what the computer plays is (not) in the recording; remembered for the next one</summary>
    public void ToggleSystemSound()
    {
        if (ending) return;
        sound.System = !sound.System;
        settings.Update(s => s.Capture.RecordSystemSound = sound.System);
        bar?.ShowSound(sound);
    }

    /// <summary>The bar's Microphone button</summary>
    public void ToggleMicrophone()
    {
        if (ending) return;
        sound.Microphone = !sound.Microphone;
        settings.Update(s => s.Capture.RecordMicrophone = sound.Microphone);
        bar?.ShowSound(sound);
    }

    public void TogglePause()
    {
        if (ending || !started) return;
        recorder.Paused = !recorder.Paused;
        Paint();
    }

    /// <summary>
    /// The app is quitting, or the session is ending (shutdown, logoff): close the file now and keep it. Returns the file, null when there is none;
    /// the caller puts the Screen Recordings folder in the library, so the recording is there the next time the app runs
    /// </summary>
    public string? FinishNow()
    {
        if (!started)
        {
            End(keep: false);
            return null;
        }
        ending = true;
        tick.Stop();
        // The recorder's thread closes the file within a moment of being told; do not hold up a shutdown for longer than that
        var stopping = recorder.Stop(keepFile: true);
        var closed = stopping.Wait(TimeSpan.FromSeconds(3));
        if (!closed) Log.Warn("Screen recording: the file was not closed in time while quitting");
        CloseWindows();
        if (Current == this) Current = null;
        return closed ? stopping.Result.Path : null;
    }

    void End(bool keep)
    {
        if (ending) return;
        ending = true;
        tick.Stop();
        bar?.Busy();
        if (started)
        {
            _ = recorder.Stop(keep); // OnEnded follows once the file is closed
            return;
        }
        // Ended within the moment before recording began: there is no file
        CloseWindows();
        if (Current == this) Current = null;
        done?.Invoke();
    }

    void OnEnded(ScreenRecorder.Result result)
    {
        tick.Stop();
        CloseWindows();
        if (Current == this) Current = null;
        if (result.Error is not null)
        {
            // With a file: what was recorded before the error is kept and opened; the notice says so
            CaptureSession.ShowError(CaptureSession.Placeholder(monitor, scale), Locale.T("capture.record.failed"),
                Locale.T(result.Path is null ? "capture.record.failedBody" : "capture.record.failedKept"), result.Path, result.Error);
        }
#if TEST_HOOKS
        CaptureFakes.Recorded = result;
#endif
        if (result.Path is { } file && Recorded is { } open) open(file);
        else done?.Invoke();
    }

    // ---------- The frame and the bar ----------

    void Show()
    {
        // The frame sits just outside the region; at a screen edge it moves inside (it is not in the recording either way)
        var t = Math.Max(2, (int)Math.Round(2 * scale));
        var m = new RECT { Left = monitor.X, Top = monitor.Y, Right = monitor.X + monitor.Width, Bottom = monitor.Y + monitor.Height };
        var o = new RECT
        {
            Left = Math.Max(m.Left, region.Left - t),
            Top = Math.Max(m.Top, region.Top - t),
            Right = Math.Min(m.Right, region.Right + t),
            Bottom = Math.Min(m.Bottom, region.Bottom + t),
        };
        Strip(o.Left, o.Top, o.Right - o.Left, t);
        Strip(o.Left, o.Bottom - t, o.Right - o.Left, t);
        Strip(o.Left, o.Top + t, t, o.Bottom - o.Top - (2 * t));
        Strip(o.Right - t, o.Top + t, t, o.Bottom - o.Top - (2 * t));

        bar = new Bar(this);
        bar.Display(TimeSpan.Zero, false);
        bar.ShowSound(sound);
        bar.Show();
        bar.PlaceNear(region, monitor, scale);
    }

    /// <summary>One side of the frame: a bare window filled with one color, the mouse passes through it</summary>
    void Strip(int x, int y, int w, int h)
    {
        var fill = new Border { Background = CaptureOverlay.Solid(Live) };
        var source = new HwndSource(new HwndSourceParameters("SnipToss recording frame")
        {
            WindowStyle = unchecked((int)0x80000000), // WS_POPUP, not yet visible
            ExtendedWindowStyle = 0x00000008 /* TOPMOST */ | 0x08000000 /* NOACTIVATE */ | 0x00000080 /* TOOLWINDOW */ | 0x00000020 /* TRANSPARENT */ | 0x00080000 /* LAYERED */,
            PositionX = x,
            PositionY = y,
            Width = w,
            Height = h,
        })
        {
            RootVisual = fill,
        };
        frame.Add((source, fill));
        _ = SetLayeredWindowAttributes(source.Handle, 0, 255, 2 /* LWA_ALPHA */);
        KeepOutOfRecording(source.Handle);
        SetWindowPos(source.Handle, new IntPtr(-1) /* HWND_TOPMOST */, x, y, w, h, 0x0010 /* NOACTIVATE */ | 0x0040 /* SHOWWINDOW */);
    }

    /// <summary>Recording or paused: the frame and the bar's dot turn gray while paused</summary>
    void Paint()
    {
        var brush = CaptureOverlay.Solid(recorder.Paused ? Idle : Live);
        foreach (var (_, fill) in frame) fill.Background = brush;
        bar?.Display(recorder.Elapsed, recorder.Paused);
    }

    void CloseWindows()
    {
        foreach (var (source, _) in frame) source.Dispose();
        frame.Clear();
        bar?.Close();
        bar = null;
    }

    static void KeepOutOfRecording(IntPtr hwnd)
    {
#if TEST_HOOKS
        if (CaptureFakes.RecordingUiVisible) return;
#endif
        if (!SetWindowDisplayAffinity(hwnd, 0x11 /* WDA_EXCLUDEFROMCAPTURE */))
            Log.Warn($"Screen recording: a window could not be kept out of the recording (error code {System.Runtime.InteropServices.Marshal.GetLastPInvokeError()})");
    }

#if TEST_HOOKS
    /// <summary>Test entry point: the bar's window (to draw it into a picture) and the screen rectangles of the frame's four sides</summary>
    internal Window? BarWindow => bar;

    internal IEnumerable<IntPtr> FrameWindows => frame.Select(f => f.Source.Handle);

    internal bool IsPaused => recorder.Paused;

    internal (bool System, bool Microphone) Sound => (sound.System, sound.Microphone);

    internal TimeSpan Elapsed => recorder.Elapsed;

    internal RECT Region => region;
#endif

    /// <summary>
    /// The bar next to the region, drawn like the capture overlay's toolbar: a dot and the recorded time, then Pause / Resume, Discard and Done.
    /// It cannot be activated, so clicking it does not take the keyboard from the app being recorded
    /// </summary>
    sealed class Bar : Window
    {
        const double ShadowRoom = 24;

        readonly RecordingSession session;
        readonly Ellipse dot = new() { Width = 8, Height = 8, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 8, 0) };
        readonly TextBlock time;
        readonly Border pause, system, microphone;
        readonly Canvas pauseIcon = new() { Width = 16, Height = 16 }, systemIcon = new() { Width = 16, Height = 16 }, microphoneIcon = new() { Width = 16, Height = 16 };
        readonly Border card;
        bool? shownPaused;

        public Bar(RecordingSession session)
        {
            this.session = session;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ShowInTaskbar = false;
            Topmost = true;
            ShowActivated = false;
            Focusable = false;
            ResizeMode = ResizeMode.NoResize;
            SizeToContent = SizeToContent.WidthAndHeight;
            Title = Locale.T("capture.record.barName");

            time = CaptureOverlay.Txt("0:00", 14, CaptureOverlay.Text);
            // Digits of equal width: the bar does not change size as the seconds tick
            Typography.SetNumeralAlignment(time, FontNumeralAlignment.Tabular);
            time.Margin = new Thickness(0, 0, 8, 0);
            AutomationProperties.SetAutomationId(time, "time");

            system = IconButton("system", systemIcon, session.ToggleSystemSound);
            microphone = IconButton("microphone", microphoneIcon, session.ToggleMicrophone);
            pause = IconButton("pause", pauseIcon, session.TogglePause);
            var discard = IconButton("discard", IconOf(Icons.Close), session.Discard);
            discard.ToolTip = CaptureOverlay.Tip(Locale.T("capture.record.discard"));
            AutomationProperties.SetName(discard, Locale.T("capture.record.discard"));

            var row = new StackPanel { Orientation = Orientation.Horizontal };
            row.Children.Add(dot);
            row.Children.Add(time);
            row.Children.Add(CaptureOverlay.Separator());
            row.Children.Add(system);
            row.Children.Add(microphone);
            row.Children.Add(CaptureOverlay.Separator());
            row.Children.Add(pause);
            row.Children.Add(discard);
            row.Children.Add(DoneButton());
            card = new Border
            {
                Cursor = Cursors.Arrow,
                Background = CaptureOverlay.Solid(CaptureOverlay.Surface2),
                BorderBrush = CaptureOverlay.Solid(CaptureOverlay.BorderStrong),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(4),
                Margin = new Thickness(ShadowRoom),
                Child = row,
                Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 24, ShadowDepth = 8, Direction = 270, Opacity = 0.45, Color = Colors.Black },
            };
            Content = card;
            SourceInitialized += (_, _) =>
            {
                var hwnd = new WindowInteropHelper(this).Handle;
                _ = SetWindowLong(hwnd, -20, GetWindowLong(hwnd, -20) | 0x08000000 /* NOACTIVATE */ | 0x00000080 /* TOOLWINDOW */);
                KeepOutOfRecording(hwnd);
            };
        }

        /// <summary>The recorded time, and whether it is paused: the dot blinks while recording and is gray while paused; the button becomes Resume</summary>
        public void Display(TimeSpan elapsed, bool paused)
        {
            time.Text = elapsed.TotalHours >= 1
                ? string.Create(CultureInfo.InvariantCulture, $"{(int)elapsed.TotalHours}:{elapsed.Minutes:00}:{elapsed.Seconds:00}")
                : string.Create(CultureInfo.InvariantCulture, $"{elapsed.Minutes}:{elapsed.Seconds:00}");
            if (shownPaused == paused) return;
            shownPaused = paused;
            dot.Fill = CaptureOverlay.Solid(paused ? Idle : Live);
            dot.BeginAnimation(OpacityProperty, paused ? null : new DoubleAnimation(1, 0.3, TimeSpan.FromMilliseconds(800)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever });
            pauseIcon.Children.Clear();
            foreach (var p in Paths(paused ? Icons.Resume : Icons.Pause)) pauseIcon.Children.Add(p);
            var label = Locale.T(paused ? "capture.record.resume" : "capture.record.pause");
            pause.ToolTip = CaptureOverlay.Tip(label);
            AutomationProperties.SetName(pause, label);
        }

        /// <summary>
        /// The two sound buttons as the sounds are now: the plain icon while a sound is recorded, crossed out and fainter while it is not.
        /// The tooltip names the sound; the icon says whether it is on
        /// </summary>
        public void ShowSound(AudioChoice sound)
        {
            Set(system, systemIcon, sound.System ? Icons.Speaker : Icons.SpeakerOff, sound.System, Locale.T("capture.record.system"));
            Set(microphone, microphoneIcon, sound.Microphone ? Icons.Microphone : Icons.MicrophoneOff, sound.Microphone, Locale.T("capture.record.microphone"));

            static void Set(Border button, Canvas icon, string[] paths, bool on, string name)
            {
                icon.Children.Clear();
                foreach (var p in Paths(paths)) icon.Children.Add(p);
                icon.Opacity = on ? 1 : 0.55;
                button.ToolTip = CaptureOverlay.Tip(name);
                AutomationProperties.SetName(button, name);
                // For screen readers and the tests: whether it is on
                AutomationProperties.SetItemStatus(button, on ? "on" : "off");
            }
        }

        /// <summary>The file is being closed: the buttons no longer react (a second click must not start anything)</summary>
        public void Busy()
        {
            card.IsHitTestVisible = false;
            card.Opacity = 0.6;
            dot.BeginAnimation(OpacityProperty, null);
        }

        /// <summary>
        /// Right-aligned below the region; above it if there is no room below; inside it at the bottom if neither fits: where the capture overlay's toolbar was
        /// a moment ago (<see cref="OverlayGeometry.ToolbarAt"/>)
        /// </summary>
        public void PlaceNear(RECT region, Int32Rect monitor, double scale)
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            // Everything in DIPs of that display (the gaps in ToolbarAt are DIPs). The card's own size, not the window's: the window was made at the
            // primary display's scale and only takes the other display's once it has been moved there
            card.UpdateLayout();
            var size = new Size(card.ActualWidth, card.ActualHeight);
            var sel = new Rect(region.Left / scale, region.Top / scale, (region.Right - region.Left) / scale, (region.Bottom - region.Top) / scale);
            var full = new Rect(monitor.X / scale, monitor.Y / scale, monitor.Width / scale, monitor.Height / scale);
            var (at, _) = OverlayGeometry.ToolbarAt(sel, size, default, full);
            SetWindowPos(hwnd, new IntPtr(-1), (int)Math.Round((at.X - ShadowRoom) * scale), (int)Math.Round((at.Y - ShadowRoom) * scale), 0, 0, 0x0001 /* NOSIZE */ | 0x0010 /* NOACTIVATE */);
        }

        Border DoneButton()
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(new System.Windows.Shapes.Path
            {
                Data = Geometry.Parse(Icons.Check[0]),
                Stroke = Brushes.White,
                StrokeThickness = 1.6,
                StrokeStartLineCap = PenLineCap.Round,
                StrokeEndLineCap = PenLineCap.Round,
                StrokeLineJoin = PenLineJoin.Round,
                Width = 16,
                Height = 16,
                Margin = new Thickness(0, 0, 6, 0),
            });
            var label = Locale.T("capture.done");
            row.Children.Add(CaptureOverlay.Txt(label, 14, Colors.White));
            var b = new ToolButton { Height = 32, Padding = new Thickness(10, 0, 12, 0), Margin = new Thickness(4, 0, 0, 0), CornerRadius = new CornerRadius(6), Child = row, Background = CaptureOverlay.Solid(CaptureOverlay.AccentFill), Press = session.Finish };
            // As on the overlay, a labelled button's tooltip is just its key: here the capture hotkey, which ends the recording when pressed again
            if (Hotkey?.Invoke() is { Length: > 0 } key) b.ToolTip = CaptureOverlay.Tip(key);
            AutomationProperties.SetAutomationId(b, "done");
            AutomationProperties.SetName(b, label);
            b.MouseEnter += (_, _) => b.Background = CaptureOverlay.Solid(CaptureOverlay.AccentFillHover);
            b.MouseLeave += (_, _) => b.Background = CaptureOverlay.Solid(CaptureOverlay.AccentFill);
            b.MouseLeftButtonUp += (_, e) =>
            {
                e.Handled = true;
                session.Finish();
            };
            return b;
        }

        static Border IconButton(string id, UIElement icon, Action click)
        {
            var b = new ToolButton { Width = 32, Height = 32, CornerRadius = new CornerRadius(6), Child = icon, Background = Brushes.Transparent, Press = click };
            AutomationProperties.SetAutomationId(b, id);
            b.MouseEnter += (_, _) => b.Background = CaptureOverlay.Solid(CaptureOverlay.Hover);
            b.MouseLeave += (_, _) => b.Background = Brushes.Transparent;
            b.MouseLeftButtonUp += (_, e) =>
            {
                e.Handled = true;
                click();
            };
            return b;
        }

        static Canvas IconOf(string[] icon)
        {
            var canvas = new Canvas { Width = 16, Height = 16 };
            foreach (var p in Paths(icon)) canvas.Children.Add(p);
            return canvas;
        }

        /// <summary>The same line icons as the overlay's toolbar (16 × 16, 1.3 stroke; a leading F = filled)</summary>
        static IEnumerable<System.Windows.Shapes.Path> Paths(string[] icon)
        {
            foreach (var d in icon)
            {
                var filled = d.StartsWith('F');
                yield return new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse(filled ? d[1..] : d),
                    Stroke = filled ? null : CaptureOverlay.Solid(CaptureOverlay.Text2),
                    Fill = filled ? CaptureOverlay.Solid(CaptureOverlay.Text2) : null,
                    StrokeThickness = 1.3,
                    StrokeStartLineCap = PenLineCap.Round,
                    StrokeEndLineCap = PenLineCap.Round,
                    StrokeLineJoin = PenLineJoin.Round,
                };
            }
        }
    }
}

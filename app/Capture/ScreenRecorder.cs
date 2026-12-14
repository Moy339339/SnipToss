using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using static SnipToss.App.Native;

namespace SnipToss.App.Capture;

/// <summary>
/// Records one region of the screen into an MP4 file, on its own thread: 30 frames a second, the pointer drawn in, and, when asked for,
/// what the computer plays and the microphone (<see cref="AudioPump"/> captures them, this thread writes them alongside the picture).
/// The picture comes from a Desktop Duplication kept open (whole frames, only read when the display changed); where that is not available
/// (a rotated or HDR display, a remote session), or while it is lost (the secure desktop is up), the region is grabbed with GDI instead.
/// Frames are written at a constant rate: a picture that stood still is written again, which costs the encoder next to nothing and
/// keeps frame n at exactly n / 30 seconds
/// </summary>
sealed class ScreenRecorder
{
    public const int Fps = 30;

    /// <summary>A recording stops by itself here (an hour): one left running does not fill the disk</summary>
    public static readonly TimeSpan Longest = TimeSpan.FromHours(1);

    /// <summary>The smallest region that can be recorded (physical pixels a side): below this the encoder refuses the frame size</summary>
    public const int Smallest = 64;

    /// <summary>
    /// A desktop duplication lost within this many frames of being opened did not really work, and after this many of those in a row it is not
    /// tried again for the rest of the recording (one that worked for a while and was then lost, as with the secure desktop, is retried once a second)
    /// </summary>
    const int ShortLived = 3 * Fps, ShortLivedLimit = 3;

    /// <summary>How a recording ended. <paramref name="Path"/>: the finished file, null when there is none (discarded, nothing recorded, or it failed: then <paramref name="Error"/> says why)</summary>
    public sealed record Result(string? Path, long Frames, string? Error);

    readonly RECT region;
    readonly string path;
    readonly int width, height;
    /// <summary>The video's size: the region's, or a whole fraction of it when the region is more than the encoder takes (<see cref="Shrink"/>)</summary>
    readonly int videoWidth, videoHeight;
    readonly Thread thread;
    readonly object gate = new();
    bool woken;
    readonly TaskCompletionSource<Result> ended = new(TaskCreationOptions.RunContinuationsAsynchronously);
    volatile bool stop, paused;
    volatile bool keep = true;
    long frames;
    /// <summary>The recording's clock: runs while recording, stands while paused. Started and stopped by the recorder's thread; the sound thread reads it</summary>
    readonly Stopwatch clock = new();
    /// <summary>Frames' worth of time the recording jumped over (when it fell far behind): taken off the clock wherever it is read</summary>
    long skipped;
    readonly AudioChoice? audio;
    readonly AudioMixer mixer = new();
    /// <summary>Sound is written this far behind the clock (in audio frames): what was captured a moment ago may not have been handed over yet</summary>
    const int AudioLag = AudioMixer.Rate / 5;
    readonly short[] audioBlock = new short[AudioMixer.Rate / 2 * AudioMixer.Channels];

    /// <param name="region">The region in screen coordinates (physical pixels), on one display, already <see cref="Fit"/></param>
    /// <param name="path">The MP4 file to write</param>
    /// <param name="audio">Which sounds to record (both can be switched while recording); null = a video without a sound track</param>
    public ScreenRecorder(RECT region, string path, AudioChoice? audio = null)
    {
        (this.region, this.path, this.audio) = (region, path, audio);
        (width, height) = (region.Right - region.Left, region.Bottom - region.Top);
        var k = Shrink(width, height);
        (videoWidth, videoHeight) = (width / k & ~1, height / k & ~1);
        thread = new Thread(Run) { IsBackground = true, Name = "Screen recorder" };
    }

    /// <summary>
    /// By how much a region of this size is scaled down to make a video the encoder takes (<see cref="Mp4Writer.Fits"/>): 1 for anything up to
    /// about 3840 × 2400, 2 for a whole 5K or 8K display. A whole factor, so every video pixel is the average of the same number of screen pixels
    /// </summary>
    internal static int Shrink(int width, int height)
    {
        var k = 1;
        while (k < 8 && !Mp4Writer.Fits(Math.Max(64, width / k & ~1), Math.Max(64, height / k & ~1))) k++;
        return k;
    }

    /// <summary>
    /// The region as it can be recorded: inside the display, an even number of pixels each way (H.264 stores color at half resolution),
    /// at least <see cref="Smallest"/> a side where the display has the room
    /// </summary>
    internal static RECT Fit(RECT wanted, RECT display)
    {
        static (int from, int to) Axis(int from, int to, int min, int max)
        {
            from = Math.Clamp(from, min, max);
            to = Math.Clamp(to, from, max);
            var size = to - from;
            if (size < Smallest) size = Math.Min(Smallest, max - min);
            size &= ~1;
            // Grow to the right or down first; when that would leave the display, move back in
            if (from + size > max) from = max - size;
            return (from, from + size);
        }
        var (l, r) = Axis(wanted.Left, wanted.Right, display.Left, display.Right);
        var (t, b) = Axis(wanted.Top, wanted.Bottom, display.Top, display.Bottom);
        return new RECT { Left = l, Top = t, Right = r, Bottom = b };
    }

    public void Start() => thread.Start();

    /// <summary>Completes when the recording has ended and the file is closed, whoever ended it (<see cref="Stop"/>, the time limit, an error)</summary>
    public Task<Result> Ended => ended.Task;

    /// <summary>How much has been recorded (paused time is not in it)</summary>
    public TimeSpan Elapsed => TimeSpan.FromSeconds((double)Interlocked.Read(ref frames) / Fps);

    public bool Paused
    {
        get => paused;
        set
        {
            paused = value;
            Wake();
        }
    }

    /// <summary>Ends the recording. <paramref name="keepFile"/> false = throw the file away</summary>
    public Task<Result> Stop(bool keepFile)
    {
        if (!keepFile) keep = false;
        stop = true;
        Wake();
        return ended.Task;
    }

    /// <summary>Wakes the recorder's thread from its wait between frames (to stop, pause or resume)</summary>
    void Wake()
    {
        lock (gate)
        {
            woken = true;
            Monitor.Pulse(gate);
        }
    }

    /// <summary>The recorder's thread waits until the next frame is due, or until <see cref="Wake"/></summary>
    void Sleep(int milliseconds)
    {
        lock (gate)
        {
            if (!woken) Monitor.Wait(gate, milliseconds);
            woken = false;
        }
    }

    /// <summary>Where the recording is now, in audio frames; negative while it is paused or not running</summary>
    long AudioNow()
    {
        if (paused || !clock.IsRunning) return -1;
        return (long)(clock.Elapsed.TotalSeconds * AudioMixer.Rate) - (Interlocked.Read(ref skipped) * AudioMixer.Rate / Fps);
    }

    /// <summary>Writes the sound mixed so far, up to <paramref name="upTo"/> on the sound track</summary>
    void WriteAudio(Mp4Writer writer, long upTo)
    {
        while (true)
        {
            var at = mixer.Head;
            var n = mixer.Take(upTo, audioBlock);
            if (n == 0) return;
            writer.WriteAudio(audioBlock, n, at);
        }
    }

    void Run()
    {
        string? error = null;
        Mp4Writer? writer = null;
        AudioPump? pump = null;
        DesktopDuplication.Stream? stream = null;
        Canvas? canvas = null;
        var finished = false;
        _ = timeBeginPeriod(1);
        try
        {
            canvas = new Canvas(width, height, videoWidth, videoHeight);
            writer = MakeWriter();
            var monitor = MonitorFromPoint(new POINT { X = (region.Left + region.Right) / 2, Y = (region.Top + region.Bottom) / 2 }, 2 /* MONITOR_DEFAULTTONEAREST */);
            stream = OpenStream(monitor);
            // The first picture: a duplication only hands one over when the display next changes, which on a still screen is never
            canvas.Grab(region);
            clock.Start();
            if (writer.HasAudio) pump = new AudioPump(mixer, audio!, AudioNow);
            long retryAt = Fps;
            // A duplication that opens and is lost again at once, time after time (a remote session does that): after a few of those it is left alone
            long openedAt = 0;
            var shortLived = 0;
            var drawn = false;
            (IntPtr, int, int, bool) pointerBefore = default;
            var longest = (long)(Longest.TotalSeconds * Fps);
            while (!stop && frames < longest)
            {
                if (paused)
                {
                    clock.Stop();
                    Sleep(Timeout.Infinite);
                    continue;
                }
                clock.Start();
                // Frame n covers the time from n / Fps: by now this many frames should exist
                var due = (long)(clock.Elapsed.TotalSeconds * Fps) + 1 - skipped;
                if (frames >= due)
                {
                    Sleep(Math.Max(1, (int)Math.Ceiling(((frames + skipped) * 1000.0 / Fps) - clock.Elapsed.TotalMilliseconds)));
                    continue;
                }
                // Far behind (the computer slept, the encoder stalled): do not write the whole gap as frames, the recording just carries on from here
                if (due - frames > Fps)
                {
                    Interlocked.Add(ref skipped, due - frames - Fps);
                    due = frames + Fps;
                }
                var changed = true;
                if (stream is not null)
                {
                    var got = stream.Next(canvas.CleanBits, canvas.Stride);
                    changed = got == DesktopDuplication.Frame.New;
                    if (got == DesktopDuplication.Frame.Lost)
                    {
                        shortLived = frames - openedAt < ShortLived ? shortLived + 1 : 0;
                        var forGood = stream.ForGood || shortLived >= ShortLivedLimit;
                        Log.Info($"Screen recording: desktop duplication lost ({stream.Why}), grabbing with GDI{(forGood ? " from here on" : "")}");
                        retryAt = forGood ? long.MaxValue : frames + Fps;
                        stream.Dispose();
                        stream = null;
                    }
                }
                if (stream is null)
                {
                    canvas.Grab(region);
                    // Try for a duplication again once a second: after the secure desktop or a display mode change it comes back
                    if (frames >= retryAt)
                    {
                        stream = OpenStream(monitor, quiet: true);
                        retryAt = frames + Fps;
                        openedAt = frames;
                    }
                }
                var pointer = Pointer();
                if (changed || !drawn || pointer != pointerBefore)
                {
                    canvas.Compose(pointer, region);
                    pointerBefore = pointer;
                    drawn = true;
                }
                while (frames < due)
                {
                    writer.Write(canvas.FrameBits, canvas.FrameStride, frames);
                    Interlocked.Increment(ref frames);
                }
                if (pump is not null) WriteAudio(writer, AudioNow() - AudioLag);
            }
            clock.Stop();
            // The sound track ends where the picture does
            pump?.Dispose();
            pump = null;
            if (writer.HasAudio) WriteAudio(writer, frames * AudioMixer.Rate / Fps);
            writer.Finish();
            finished = true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException or DllNotFoundException or EntryPointNotFoundException)
        {
            Log.Error($"Screen recording failed after {frames} frames ({width}×{height} → {videoWidth}×{videoHeight})", ex);
            error = ex.Message;
            // What was recorded up to the error is still worth having, if the file can be closed
            if (writer is not null && frames > 0 && !finished)
            {
                try
                {
                    writer.Finish();
                    finished = true;
                }
                catch (IOException ex2)
                {
                    Log.Warn($"Screen recording: the file could not be closed either: {ex2.Message}");
                }
            }
        }
        finally
        {
            pump?.Dispose();
            stream?.Dispose();
            writer?.Dispose();
            canvas?.Dispose();
            _ = timeEndPeriod(1);
        }
        var usable = finished && keep && frames > 0;
        if (!usable) Delete();
        if (usable) Log.Info($"Screen recording: {frames} frames ({videoWidth}×{videoHeight}, {(writer!.Hardware ? "hardware" : "software")} encoder, {(writer.HasAudio ? "with" : "no")} sound track) → {path}");
        ended.TrySetResult(new Result(usable ? path : null, frames, error));
    }

    /// <summary>
    /// A hardware encoder for large regions (the software one keeps up easily up to about 1080p and takes any size); if the hardware one refuses
    /// (some do for unusual sizes), the software one
    /// </summary>
    Mp4Writer MakeWriter()
    {
        var sound = audio is not null;
        if ((long)videoWidth * videoHeight > 1920 * 1200)
        {
            try
            {
                return new Mp4Writer(path, videoWidth, videoHeight, Fps, hardware: true, sound);
            }
            catch (IOException ex)
            {
                Log.Info($"Screen recording: no hardware encoder for {videoWidth}×{videoHeight} ({ex.Message}), using the software encoder");
            }
        }
        if (sound)
        {
            try
            {
                return new Mp4Writer(path, videoWidth, videoHeight, Fps, hardware: false, audio: true);
            }
            catch (IOException ex)
            {
                // Windows without its media features (the N editions) may have no AAC encoder: the picture is still worth recording
                Log.Warn($"Screen recording: no sound track ({ex.Message})");
            }
        }
        return new Mp4Writer(path, videoWidth, videoHeight, Fps, hardware: false);
    }

    DesktopDuplication.Stream? OpenStream(IntPtr monitor, bool quiet = false)
    {
#if TEST_HOOKS
        if (CaptureFakes.RecordingFrame is not null) return null;
#endif
        var info = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
        if (!GetMonitorInfo(monitor, ref info)) return null;
        var m = info.rcMonitor;
        var inside = new RECT { Left = region.Left - m.Left, Top = region.Top - m.Top, Right = region.Right - m.Left, Bottom = region.Bottom - m.Top };
        var stream = DesktopDuplication.Open(monitor, inside, out var why);
        if (!quiet) Log.Info(stream is not null ? "Screen recording uses desktop duplication" : $"Screen recording grabs with GDI: {why}");
        else if (stream is not null) Log.Info("Screen recording: desktop duplication is back");
        return stream;
    }

    /// <summary>The pointer now: its shape, where it is on screen, whether it is shown</summary>
    static (IntPtr Shape, int X, int Y, bool Shown) Pointer()
    {
#if TEST_HOOKS
        if (CaptureFakes.RecordingFrame is not null) return default;
#endif
        var info = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
        if (!GetCursorInfo(ref info)) return default;
        var shown = (info.flags & 1 /* CURSOR_SHOWING */) != 0 && info.hCursor != 0;
        return shown ? (info.hCursor, info.ptScreenPos.X, info.ptScreenPos.Y, true) : default;
    }

    void Delete()
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Log.Warn($"Screen recording: could not delete {path}: {ex.Message}");
        }
    }

    /// <summary>
    /// The pictures a frame is made of, all Bgra32 with the top row first: the clean one is the screen as grabbed, the composed one is the clean one
    /// with the pointer drawn on it (drawn by GDI, which knows every kind of pointer: with alpha, inverting, animated). The frame given to the encoder
    /// is the composed one, or, for a region larger than the encoder takes, a third picture: the composed one scaled down
    /// </summary>
    sealed class Canvas : IDisposable
    {
        readonly int width, height, videoWidth, videoHeight;
        readonly IntPtr cleanDc, frameDc, smallDc;
        IntPtr cleanBitmap, frameBitmap, smallBitmap, cleanOld, frameOld, smallOld;
        readonly IntPtr composedBits;
        readonly Dictionary<IntPtr, (int X, int Y)> hotspots = [];
#if TEST_HOOKS
        long fakeFrame;
#endif

        /// <summary>The screen as grabbed: <see cref="Stride"/> bytes a row</summary>
        public IntPtr CleanBits { get; }

        /// <summary>The frame for the encoder: <see cref="FrameStride"/> bytes a row</summary>
        public IntPtr FrameBits { get; }
        public int Stride => width * 4;
        public int FrameStride => videoWidth * 4;

        public Canvas(int width, int height, int videoWidth, int videoHeight)
        {
            (this.width, this.height, this.videoWidth, this.videoHeight) = (width, height, videoWidth, videoHeight);
            var screen = GetDC(IntPtr.Zero);
            try
            {
                (cleanDc, cleanBitmap, cleanOld, var clean) = Make(screen, width, height);
                (frameDc, frameBitmap, frameOld, composedBits) = Make(screen, width, height);
                (CleanBits, FrameBits) = (clean, composedBits);
                if (videoWidth != width || videoHeight != height)
                {
                    (smallDc, smallBitmap, smallOld, var small) = Make(screen, videoWidth, videoHeight);
                    FrameBits = small;
                    _ = SetStretchBltMode(smallDc, 4 /* HALFTONE: each pixel is the average of the ones it covers */);
                }
            }
            finally
            {
                _ = ReleaseDC(IntPtr.Zero, screen);
            }
        }

        static (IntPtr dc, IntPtr bitmap, IntPtr old, IntPtr bits) Make(IntPtr screen, int width, int height)
        {
            var dc = CreateCompatibleDC(screen);
            // Top-down (negative height), 32 bits a pixel: the layout the encoder is given
            var info = new BITMAPINFOHEADER { biSize = Marshal.SizeOf<BITMAPINFOHEADER>(), biWidth = width, biHeight = -height, biPlanes = 1, biBitCount = 32 };
            var bitmap = CreateDIBSection(screen, ref info, 0 /* DIB_RGB_COLORS */, out var bits, IntPtr.Zero, 0);
            if (bitmap == IntPtr.Zero || bits == IntPtr.Zero)
            {
                DeleteDC(dc);
                throw new InvalidOperationException($"Could not create a {width}×{height} bitmap for the recording");
            }
            return (dc, bitmap, SelectObject(dc, bitmap), bits);
        }

        /// <summary>The region of the screen into the clean picture, through GDI</summary>
        public void Grab(RECT region)
        {
#if TEST_HOOKS
            if (CaptureFakes.RecordingFrame is { } fake)
            {
                var px = fake(fakeFrame++, width, height);
                Marshal.Copy(px, 0, CleanBits, width * height);
                return;
            }
#endif
            var screen = GetDC(IntPtr.Zero);
            try
            {
                // CAPTUREBLT: layered windows (tooltips, some menus) are in the picture too
                _ = BitBlt(cleanDc, 0, 0, width, height, screen, region.Left, region.Top, 0x00CC0020 /* SRCCOPY */ | 0x40000000 /* CAPTUREBLT */);
                GdiFlush();
            }
            finally
            {
                _ = ReleaseDC(IntPtr.Zero, screen);
            }
        }

        /// <summary>The frame = the clean picture + the pointer where it is now</summary>
        public void Compose((IntPtr Shape, int X, int Y, bool Shown) pointer, RECT region)
        {
            CopyMemory(composedBits, CleanBits, (nint)Stride * height);
            if (pointer.Shown) DrawPointer(pointer, region);
            if (smallDc == 0) return;
            _ = StretchBlt(smallDc, 0, 0, videoWidth, videoHeight, frameDc, 0, 0, width, height, 0x00CC0020 /* SRCCOPY */);
            GdiFlush();
        }

        void DrawPointer((IntPtr Shape, int X, int Y, bool Shown) pointer, RECT region)
        {
            if (!hotspots.TryGetValue(pointer.Shape, out var hot))
            {
                if (GetIconInfo(pointer.Shape, out var icon))
                {
                    hot = (icon.xHotspot, icon.yHotspot);
                    if (icon.hbmMask != 0) DeleteObject(icon.hbmMask);
                    if (icon.hbmColor != 0) DeleteObject(icon.hbmColor);
                }
                hotspots[pointer.Shape] = hot;
            }
            var (x, y) = (pointer.X - hot.X - region.Left, pointer.Y - hot.Y - region.Top);
            // Well outside the region: nothing of it would show (a pointer is at most a few hundred pixels at the largest accessibility size)
            if (x < -512 || y < -512 || x > width || y > height) return;
            _ = DrawIconEx(frameDc, x, y, pointer.Shape, 0, 0, 0, IntPtr.Zero, 3 /* DI_NORMAL */);
            GdiFlush();
        }

        public void Dispose()
        {
            Free(cleanDc, ref cleanBitmap, cleanOld);
            Free(frameDc, ref frameBitmap, frameOld);
            Free(smallDc, ref smallBitmap, smallOld);
        }

        static void Free(IntPtr dc, ref IntPtr bitmap, IntPtr old)
        {
            if (dc == 0) return;
            if (bitmap != 0)
            {
                SelectObject(dc, old);
                DeleteObject(bitmap);
                bitmap = 0;
            }
            DeleteDC(dc);
        }
    }
}

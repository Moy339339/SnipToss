using System.Runtime.InteropServices;

namespace SnipToss.App.Capture;

/// <summary>Which sounds go into a recording. Both can be switched while recording (the recording bar's buttons): a source that is off is not even opened</summary>
sealed class AudioChoice
{
    volatile bool system, microphone;

    public AudioChoice(bool system, bool microphone) => (this.system, this.microphone) = (system, microphone);

    /// <summary>What the computer plays (the default output device, as it is mixed for the speakers)</summary>
    public bool System
    {
        get => system;
        set => system = value;
    }

    /// <summary>The default microphone. Opened only while this is on: Windows shows its "microphone in use" mark for as long as it is open</summary>
    public bool Microphone
    {
        get => microphone;
        set => microphone = value;
    }
}

/// <summary>
/// The sound of a recording, laid out on the recording's own timeline: every source adds what it captured at the position it was captured,
/// and the recorder takes the mixed sound out in order. A position nobody wrote to is silence, so the track has no holes when nothing plays
/// (a loopback capture delivers nothing at all while the computer is quiet). 48 kHz, stereo, 16 bits: what the AAC encoder is given
/// </summary>
sealed class AudioMixer
{
    public const int Rate = 48000, Channels = 2;

    /// <summary>The window of the timeline that is held, from <see cref="head"/> on: four seconds, far more than the sources run ahead of the recorder</summary>
    const int Capacity = Rate * 4;

    readonly int[] sum = new int[Capacity * Channels];
    long head;

    /// <summary>Mixes <paramref name="frames"/> frames of 16-bit stereo into the timeline from <paramref name="position"/> on. What lies before the part already taken, or beyond the window, is dropped</summary>
    public void Add(long position, short[] pcm, int frames)
    {
        lock (sum)
        {
            var from = Math.Max(position, head);
            var to = Math.Min(position + frames, head + Capacity);
            for (var p = from; p < to; p++)
            {
                var at = (int)(p % Capacity) * Channels;
                var src = (int)(p - position) * Channels;
                sum[at] += pcm[src];
                sum[at + 1] += pcm[src + 1];
            }
        }
    }

    /// <summary>The position the next <see cref="Take"/> starts at</summary>
    public long Head
    {
        get
        {
            lock (sum) return head;
        }
    }

    /// <summary>Takes the mixed sound from where the last call ended up to <paramref name="upTo"/> (at most what fits in <paramref name="dest"/>). Returns the number of frames</summary>
    public int Take(long upTo, short[] dest)
    {
        lock (sum)
        {
            var frames = (int)Math.Clamp(upTo - head, 0, dest.Length / Channels);
            for (var i = 0; i < frames; i++)
            {
                var at = (int)((head + i) % Capacity) * Channels;
                dest[i * Channels] = (short)Math.Clamp(sum[at], short.MinValue, short.MaxValue);
                dest[(i * Channels) + 1] = (short)Math.Clamp(sum[at + 1], short.MinValue, short.MaxValue);
                sum[at] = sum[at + 1] = 0;
            }
            head += frames;
            return frames;
        }
    }
}

/// <summary>
/// Captures the chosen sounds on a thread of its own and adds them to an <see cref="AudioMixer"/>: what the computer plays (a WASAPI loopback of the default
/// output device) and the default microphone. Windows converts both to the mixer's format. A source is opened when it is switched on and closed when it is
/// switched off; one that cannot be opened, or whose device goes away, is tried again once a second (the default device may have changed)
/// </summary>
sealed class AudioPump : IDisposable
{
    readonly AudioMixer mixer;
    readonly AudioChoice choice;
    readonly Func<long> now;
    readonly Thread thread;
    volatile bool stop;

    /// <param name="now">The recording's position right now, in audio frames; negative while it is paused (what is captured then is thrown away)</param>
    public AudioPump(AudioMixer mixer, AudioChoice choice, Func<long> now)
    {
        (this.mixer, this.choice, this.now) = (mixer, choice, now);
        thread = new Thread(Run) { IsBackground = true, Name = "Screen recorder sound" };
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    void Run()
    {
#if TEST_HOOKS
        if (CaptureFakes.RecordingFrame is not null)
        {
            RunFake();
            return;
        }
#endif
        var system = new Source(loopback: true);
        var microphone = new Source(loopback: false);
        try
        {
            while (!stop)
            {
                system.Pump(choice.System, mixer, now);
                microphone.Pump(choice.Microphone, mixer, now);
                // Windows hands sound over every 10 ms: looking twice as often keeps what waits in its buffer short
                Thread.Sleep(5);
            }
        }
        finally
        {
            system.Close();
            microphone.Close();
        }
    }

#if TEST_HOOKS
    /// <summary>In tests no device is opened: each source that is on adds its test tone (CaptureFakes.Tone) for the time that has passed</summary>
    void RunFake()
    {
        long next = -1;
        while (!stop)
        {
            var at = now();
            if (at < 0) next = -1;
            else
            {
                if (next < 0 || next > at) next = at;
                var frames = (int)(at - next);
                if (frames > 0)
                {
                    if (choice.System && CaptureFakes.Tone(false, next, frames) is { } a) mixer.Add(next, a, frames);
                    if (choice.Microphone && CaptureFakes.Tone(true, next, frames) is { } b) mixer.Add(next, b, frames);
                    next = at;
                }
            }
            Thread.Sleep(5);
        }
    }
#endif

    public void Dispose()
    {
        stop = true;
        thread.Join(TimeSpan.FromSeconds(2));
    }

    /// <summary>One capture: the loopback of the default output device, or the default microphone</summary>
    sealed class Source(bool loopback)
    {
        IntPtr client, capture;
        long next = -1, retryAt;
        short[] block = new short[AudioMixer.Rate / 5 * AudioMixer.Channels];
        string? lastError;

        string Name => loopback ? "system sound" : "microphone";

        /// <summary>Opens or closes the capture as wanted, then moves what has been captured since the last call onto the timeline</summary>
        public void Pump(bool wanted, AudioMixer mixer, Func<long> now)
        {
            if (!wanted)
            {
                Close();
                lastError = null;
                retryAt = 0;
                return;
            }
            if (capture == 0)
            {
                if (Environment.TickCount64 < retryAt) return;
                var error = Open();
                if (error is not null)
                {
                    if (error != lastError) Log.Info($"Screen recording: {Name} is not recorded ({error})");
                    lastError = error;
                    retryAt = Environment.TickCount64 + 1000;
                    return;
                }
                if (lastError is not null) Log.Info($"Screen recording: {Name} is recorded again");
                lastError = null;
            }
            // Everything that is waiting, as one block: where it belongs on the timeline is known from when its end arrived (now)
            var frames = 0;
            while (true)
            {
                IntPtr data = 0;
                uint flags = 0;
                var hr = Slot<GetNextPacketSizeFn>(capture, 5)(capture, out var size);
                if (hr >= 0 && size == 0) break;
                if (hr >= 0) hr = Slot<GetBufferFn>(capture, 3)(capture, out data, out size, out flags, out _, out _);
                if (hr < 0)
                {
                    // The device went away (unplugged, another one became the default): close, and open whatever is the default now
                    Log.Info($"Screen recording: {Name} was lost (0x{hr:X8})");
                    Close();
                    retryAt = Environment.TickCount64 + 200;
                    return;
                }
                var count = (int)size * AudioMixer.Channels;
                if ((frames * AudioMixer.Channels) + count > block.Length) Array.Resize(ref block, Math.Max(block.Length * 2, (frames * AudioMixer.Channels) + count));
                if ((flags & 2 /* AUDCLNT_BUFFERFLAGS_SILENT */) != 0) Array.Clear(block, frames * AudioMixer.Channels, count);
                else Marshal.Copy(data, block, frames * AudioMixer.Channels, count);
                frames += (int)size;
                _ = Slot<ReleaseBufferFn>(capture, 4)(capture, size);
            }
            if (frames == 0) return;
            var at = now();
            if (at < 0)
            {
                // Paused: thrown away, and the sound after the pause starts at wherever the recording is then
                next = -1;
                return;
            }
            // Sound that follows what came before goes right after it (the device's clock and the recording's differ by a hair, which must not
            // open gaps or overlaps); after a silence, a pause or a hiccup it goes where the clock says
            var byClock = at - frames;
            if (next < 0 || Math.Abs(byClock - next) > AudioMixer.Rate * 60 / 1000) next = Math.Max(byClock, 0);
            mixer.Add(next, block, frames);
            next += frames;
        }

        /// <summary>Returns null when the capture runs, else why it does not</summary>
        string? Open()
        {
            IntPtr enumerator = 0, device = 0, format = 0;
            var running = false;
            try
            {
                var hr = CoCreateInstance(in CLSID_MMDeviceEnumerator, 0, 1 /* CLSCTX_INPROC_SERVER */, in IID_IMMDeviceEnumerator, out enumerator);
                if (hr < 0) return $"no device enumerator, 0x{hr:X8}";
                hr = Slot<GetDefaultAudioEndpointFn>(enumerator, 4)(enumerator, loopback ? 0 /* eRender */ : 1 /* eCapture */, 0 /* eConsole */, out device);
                if (hr < 0) return hr == unchecked((int)0x80070490) ? "no default device" : $"no default device, 0x{hr:X8}";
                hr = Slot<ActivateFn>(device, 3)(device, in IID_IAudioClient, 0x17 /* CLSCTX_ALL */, 0, out client);
                if (hr < 0) return $"the device could not be opened, 0x{hr:X8}";
                // The mixer's format, whatever the device runs at: Windows converts (sample rate, channels, sample type)
                format = Marshal.AllocCoTaskMem(18);
                Marshal.WriteInt16(format, 0, 1 /* WAVE_FORMAT_PCM */);
                Marshal.WriteInt16(format, 2, AudioMixer.Channels);
                Marshal.WriteInt32(format, 4, AudioMixer.Rate);
                Marshal.WriteInt32(format, 8, AudioMixer.Rate * AudioMixer.Channels * 2);
                Marshal.WriteInt16(format, 12, AudioMixer.Channels * 2);
                Marshal.WriteInt16(format, 14, 16);
                Marshal.WriteInt16(format, 16, 0);
                const uint AutoConvert = 0x80000000 /* AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM */ | 0x08000000 /* AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY */;
                hr = Slot<InitializeFn>(client, 3)(client, 0 /* AUDCLNT_SHAREMODE_SHARED */, AutoConvert | (loopback ? 0x00020000u /* AUDCLNT_STREAMFLAGS_LOOPBACK */ : 0), 2_000_000 /* 200 ms */, 0, format, 0);
                if (hr < 0) return hr == unchecked((int)0x80070005) ? "access to it is turned off in Windows' privacy settings" : $"it could not be set up, 0x{hr:X8}";
                hr = Slot<GetServiceFn>(client, 14)(client, in IID_IAudioCaptureClient, out capture);
                if (hr < 0) return $"no capture service, 0x{hr:X8}";
                hr = Slot<NoArgsFn>(client, 10)(client); // IAudioClient::Start
                if (hr < 0) return $"it could not be started, 0x{hr:X8}";
                next = -1;
                running = true;
                return null;
            }
            catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException or SEHException or MarshalDirectiveException)
            {
                return ex.GetType().Name + ": " + ex.Message;
            }
            finally
            {
                if (format != 0) Marshal.FreeCoTaskMem(format);
                if (device != 0) Marshal.Release(device);
                if (enumerator != 0) Marshal.Release(enumerator);
                if (!running) Close();
            }
        }

        public void Close()
        {
            if (capture != 0) Marshal.Release(capture);
            capture = 0;
            if (client != 0)
            {
                _ = Slot<NoArgsFn>(client, 11)(client); // IAudioClient::Stop
                Marshal.Release(client);
            }
            client = 0;
            next = -1;
        }
    }

    /// <summary>A method of a COM object, by its slot in the vtable (slots counted from QueryInterface = 0, base interfaces first, as in the SDK headers)</summary>
    static T Slot<T>(IntPtr com, int slot) where T : Delegate =>
        Marshal.GetDelegateForFunctionPointer<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(com), slot * IntPtr.Size));

    // ---------- WASAPI (mmdeviceapi.h, audioclient.h) ----------

    static readonly Guid CLSID_MMDeviceEnumerator = new("bcde0395-e52f-467c-8e3d-c4579291692e");
    static readonly Guid IID_IMMDeviceEnumerator = new("a95664d2-9614-4f35-a746-de8db63617e6");
    static readonly Guid IID_IAudioClient = new("1cb9ad4c-dbfa-4c32-b178-c2f568a703b2");
    static readonly Guid IID_IAudioCaptureClient = new("c8adbd64-e71e-48a0-a4de-185c395cd317");

    [DllImport("ole32.dll")]
    static extern int CoCreateInstance(in Guid clsid, IntPtr outer, uint context, in Guid iid, out IntPtr instance);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int NoArgsFn(IntPtr self);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetDefaultAudioEndpointFn(IntPtr self, int dataFlow, int role, out IntPtr device);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int ActivateFn(IntPtr self, in Guid iid, uint context, IntPtr activationParams, out IntPtr instance);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int InitializeFn(IntPtr self, int shareMode, uint flags, long bufferDuration, long periodicity, IntPtr format, IntPtr session);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetServiceFn(IntPtr self, in Guid iid, out IntPtr service);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetNextPacketSizeFn(IntPtr self, out uint frames);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetBufferFn(IntPtr self, out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int ReleaseBufferFn(IntPtr self, uint frames);
}

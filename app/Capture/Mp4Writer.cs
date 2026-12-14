using System.IO;
using System.Runtime.InteropServices;

namespace SnipToss.App.Capture;

/// <summary>
/// Writes screen frames into an H.264 MP4 file through Media Foundation's sink writer (part of Windows, so the app carries no encoder of its own).
/// Frames go in as Bgra32, top row first, at a constant frame rate: frame n is shown at n / fps seconds, which is what the app's frame stepping
/// reads back from the file. The sink writer converts to the encoder's YUV format itself.
/// With sound, the file gets a second track: AAC, from 16-bit stereo PCM at 48 kHz (<see cref="WriteAudio"/>).
/// One thread at a time: the recorder's thread makes it, writes to it and finishes it
/// </summary>
sealed class Mp4Writer : IDisposable
{
    /// <summary>
    /// Whether the H.264 encoders take a frame of this size: at most 36,864 blocks of 16 × 16 pixels (level 5.2), which covers 3840 × 2400 and 5120 × 1440
    /// but not a whole 5K display; and at least 64 pixels a side
    /// </summary>
    internal static bool Fits(int width, int height) => width >= 64 && height >= 64 && (long)((width + 15) / 16) * ((height + 15) / 16) <= 36864;

    readonly int width, height, fps;
    IntPtr writer;
    int stream, audioStream = -1;
    bool started, finished;

    /// <summary>Whether a hardware encoder may be used (the graphics card's); false = the software encoder that ships with Windows</summary>
    public bool Hardware { get; }

    /// <param name="path">The file to write (made or overwritten)</param>
    /// <param name="width">Frame width in pixels, even</param>
    /// <param name="height">Frame height in pixels, even</param>
    /// <param name="hardware">Let the sink writer pick a hardware encoder. Some refuse small or unusual frame sizes: the caller tries again without</param>
    /// <param name="audio">Add a sound track</param>
    public Mp4Writer(string path, int width, int height, int fps, bool hardware, bool audio = false)
    {
        if (width <= 0 || height <= 0 || width % 2 != 0 || height % 2 != 0) throw new ArgumentException($"Frame size {width}×{height} must be even and positive");
        (this.width, this.height, this.fps, Hardware) = (width, height, fps, hardware);
        Check(MFStartup(MF_VERSION, 0), "MFStartup");
        started = true;
        IntPtr attributes = 0, output = 0, input = 0;
        try
        {
            Check(MFCreateAttributes(out attributes, 4), "MFCreateAttributes");
            if (hardware) SetUInt32(attributes, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1);
            // The file's index stays at the end, where the sink writes it: asked to move it to the front (MF_MPEG4SINK_MOOV_BEFORE_MDAT) the sink
            // produced files whose frames could not be read back. Players seek to the index, so nothing is lost
            Check(MFCreateSinkWriterFromURL(path, 0, attributes, out writer), "MFCreateSinkWriterFromURL");

            Check(MFCreateMediaType(out output), "MFCreateMediaType");
            SetGuid(output, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetGuid(output, MF_MT_SUBTYPE, MFVideoFormat_H264);
            SetUInt32(output, MF_MT_AVG_BITRATE, (uint)Bitrate(width, height, fps));
            SetUInt32(output, MF_MT_INTERLACE_MODE, 2 /* MFVideoInterlace_Progressive */);
            SetUInt32(output, MF_MT_MPEG2_PROFILE, 100 /* eAVEncH264VProfile_High */);
            SetPair(output, MF_MT_FRAME_SIZE, width, height);
            SetPair(output, MF_MT_FRAME_RATE, fps, 1);
            SetPair(output, MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
            // Says which YUV the frames are converted to and writes it into the stream. Left unsaid, the converter uses BT.601 while players assume BT.709
            // for anything HD-sized: pure red came back as #E80005
            SetUInt32(output, MF_MT_YUV_MATRIX, 1 /* MFVideoTransferMatrix_BT709 */);
            SetUInt32(output, MF_MT_VIDEO_NOMINAL_RANGE, 2 /* MFNominalRange_16_235 */);
            SetUInt32(output, MF_MT_VIDEO_PRIMARIES, 2 /* MFVideoPrimaries_BT709 */);
            SetUInt32(output, MF_MT_TRANSFER_FUNCTION, 5 /* MFVideoTransFunc_709 */);
            Check(Slot<AddStreamFn>(writer, 3)(writer, output, out stream), "AddStream");

            Check(MFCreateMediaType(out input), "MFCreateMediaType");
            SetGuid(input, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetGuid(input, MF_MT_SUBTYPE, MFVideoFormat_RGB32);
            SetUInt32(input, MF_MT_INTERLACE_MODE, 2);
            // A positive stride = the top row comes first (Media Foundation takes RGB frames bottom row first unless told)
            SetUInt32(input, MF_MT_DEFAULT_STRIDE, (uint)(width * 4));
            SetPair(input, MF_MT_FRAME_SIZE, width, height);
            SetPair(input, MF_MT_FRAME_RATE, fps, 1);
            SetPair(input, MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
            Check(Slot<SetInputMediaTypeFn>(writer, 4)(writer, stream, input, 0), "SetInputMediaType");
            if (audio) AddAudio();
            Check(Slot<NoArgsFn>(writer, 5)(writer), "BeginWriting");
        }
        catch
        {
            Dispose();
            throw;
        }
        finally
        {
            Release(ref input);
            Release(ref output);
            Release(ref attributes);
        }
    }

    /// <summary>
    /// The target bitrate. A screen is mostly flat areas and sharp text: 0.12 bits per pixel per frame keeps the text clean while things move,
    /// and the encoder spends far less than the target while the picture stands still. Kept between 1.5 and 40 Mbit/s
    /// </summary>
    internal static int Bitrate(int width, int height, int fps) => (int)Math.Clamp((long)width * height * fps * 12 / 100, 1_500_000, 40_000_000);

    /// <summary>Appends frame number <paramref name="index"/> (0, 1, 2…): <paramref name="bgra"/> holds height rows of <paramref name="stride"/> bytes, top row first</summary>
    public void Write(IntPtr bgra, int stride, long index)
    {
        if (finished || writer == 0) throw new InvalidOperationException("The recording file is closed");
        IntPtr buffer = 0, sample = 0;
        try
        {
            var size = width * 4 * height;
            Check(MFCreateMemoryBuffer(size, out buffer), "MFCreateMemoryBuffer");
            Check(Slot<LockFn>(buffer, 3)(buffer, out var data, out _, out _), "IMFMediaBuffer::Lock");
            try
            {
                Check(MFCopyImage(data, width * 4, bgra, stride, width * 4, height), "MFCopyImage");
            }
            finally
            {
                _ = Slot<NoArgsFn>(buffer, 4)(buffer); // Unlock
            }
            Check(Slot<SetLengthFn>(buffer, 6)(buffer, size), "SetCurrentLength");
            Check(MFCreateSample(out sample), "MFCreateSample");
            Check(Slot<AddBufferFn>(sample, 42)(sample, buffer), "AddBuffer");
            // In 100-nanosecond units; computed from the index each time, so rounding never adds up over a long recording
            var at = index * 10_000_000 / fps;
            Check(Slot<SetTimeFn>(sample, 36)(sample, at), "SetSampleTime");
            Check(Slot<SetTimeFn>(sample, 38)(sample, ((index + 1) * 10_000_000 / fps) - at), "SetSampleDuration");
            Check(Slot<WriteSampleFn>(writer, 6)(writer, stream, sample), "WriteSample");
        }
        finally
        {
            Release(ref sample);
            Release(ref buffer);
        }
    }

    /// <summary>The sound track: AAC at 128 kbit/s, from 16-bit stereo PCM at 48 kHz</summary>
    void AddAudio()
    {
        IntPtr output = 0, input = 0;
        try
        {
            Check(MFCreateMediaType(out output), "MFCreateMediaType");
            SetGuid(output, MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            SetGuid(output, MF_MT_SUBTYPE, MFAudioFormat_AAC);
            SetUInt32(output, MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            SetUInt32(output, MF_MT_AUDIO_SAMPLES_PER_SECOND, AudioMixer.Rate);
            SetUInt32(output, MF_MT_AUDIO_NUM_CHANNELS, AudioMixer.Channels);
            SetUInt32(output, MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 16000);
            Check(Slot<AddStreamFn>(writer, 3)(writer, output, out audioStream), "AddStream (sound)");

            Check(MFCreateMediaType(out input), "MFCreateMediaType");
            SetGuid(input, MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            SetGuid(input, MF_MT_SUBTYPE, MFAudioFormat_PCM);
            SetUInt32(input, MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            SetUInt32(input, MF_MT_AUDIO_SAMPLES_PER_SECOND, AudioMixer.Rate);
            SetUInt32(input, MF_MT_AUDIO_NUM_CHANNELS, AudioMixer.Channels);
            SetUInt32(input, MF_MT_AUDIO_BLOCK_ALIGNMENT, AudioMixer.Channels * 2);
            SetUInt32(input, MF_MT_AUDIO_AVG_BYTES_PER_SECOND, AudioMixer.Rate * AudioMixer.Channels * 2);
            SetUInt32(input, MF_MT_ALL_SAMPLES_INDEPENDENT, 1);
            Check(Slot<SetInputMediaTypeFn>(writer, 4)(writer, audioStream, input, 0), "SetInputMediaType (sound)");
        }
        finally
        {
            Release(ref input);
            Release(ref output);
        }
    }

    /// <summary>Whether the file has a sound track</summary>
    public bool HasAudio => audioStream >= 0;

    /// <summary>Appends <paramref name="frames"/> frames of sound (16-bit stereo, 48 kHz) that start at frame <paramref name="position"/> of the sound track</summary>
    public void WriteAudio(short[] pcm, int frames, long position)
    {
        if (finished || writer == 0 || audioStream < 0) throw new InvalidOperationException("The recording file is closed, or has no sound track");
        if (frames <= 0) return;
        IntPtr buffer = 0, sample = 0;
        try
        {
            var size = frames * AudioMixer.Channels * 2;
            Check(MFCreateMemoryBuffer(size, out buffer), "MFCreateMemoryBuffer");
            Check(Slot<LockFn>(buffer, 3)(buffer, out var data, out _, out _), "IMFMediaBuffer::Lock");
            Marshal.Copy(pcm, 0, data, frames * AudioMixer.Channels);
            _ = Slot<NoArgsFn>(buffer, 4)(buffer); // Unlock
            Check(Slot<SetLengthFn>(buffer, 6)(buffer, size), "SetCurrentLength");
            Check(MFCreateSample(out sample), "MFCreateSample");
            Check(Slot<AddBufferFn>(sample, 42)(sample, buffer), "AddBuffer");
            var at = position * 10_000_000 / AudioMixer.Rate;
            Check(Slot<SetTimeFn>(sample, 36)(sample, at), "SetSampleTime");
            Check(Slot<SetTimeFn>(sample, 38)(sample, ((position + frames) * 10_000_000 / AudioMixer.Rate) - at), "SetSampleDuration");
            Check(Slot<WriteSampleFn>(writer, 6)(writer, audioStream, sample), "WriteSample (sound)");
        }
        finally
        {
            Release(ref sample);
            Release(ref buffer);
        }
    }

    /// <summary>Writes out what the encoder still holds and the file's index. Until this has run the file cannot be played</summary>
    public void Finish()
    {
        if (finished || writer == 0) return;
        finished = true;
        Check(Slot<NoArgsFn>(writer, 11)(writer), "Finalize");
    }

    public void Dispose()
    {
        Release(ref writer);
        if (started) _ = MFShutdown();
        started = false;
    }

    static void Check(int hr, string what)
    {
        if (hr < 0) throw new IOException($"{what} failed (0x{hr:X8})", hr);
    }

    static void SetUInt32(IntPtr attributes, Guid key, uint value) => Check(Slot<SetUInt32Fn>(attributes, 21)(attributes, in key, value), "SetUINT32");

    static void SetGuid(IntPtr attributes, Guid key, Guid value) => Check(Slot<SetGuidFn>(attributes, 24)(attributes, in key, in value), "SetGUID");

    /// <summary>Two 32-bit numbers packed into one 64-bit attribute (a size, a ratio): the first in the high half</summary>
    static void SetPair(IntPtr attributes, Guid key, int high, int low) =>
        Check(Slot<SetUInt64Fn>(attributes, 22)(attributes, in key, ((ulong)(uint)high << 32) | (uint)low), "SetUINT64");

    static void Release(ref IntPtr p)
    {
        if (p != 0) Marshal.Release(p);
        p = 0;
    }

    /// <summary>A method of a COM object, by its slot in the vtable (slots counted from QueryInterface = 0, base interfaces first, as in the SDK headers)</summary>
    static T Slot<T>(IntPtr com, int slot) where T : Delegate =>
        Marshal.GetDelegateForFunctionPointer<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(com), slot * IntPtr.Size));

    // ---------- Media Foundation (mfapi.h, mfobjects.h, mfreadwrite.h) ----------

    const uint MF_VERSION = 0x00020070;

    static readonly Guid MFMediaType_Video = new("73646976-0000-0010-8000-00aa00389b71");
    static readonly Guid MFVideoFormat_H264 = new("34363248-0000-0010-8000-00aa00389b71");
    static readonly Guid MFVideoFormat_RGB32 = new("00000016-0000-0010-8000-00aa00389b71");
    static readonly Guid MFMediaType_Audio = new("73647561-0000-0010-8000-00aa00389b71");
    static readonly Guid MFAudioFormat_AAC = new("00001610-0000-0010-8000-00aa00389b71");
    static readonly Guid MFAudioFormat_PCM = new("00000001-0000-0010-8000-00aa00389b71");
    static readonly Guid MF_MT_AUDIO_BITS_PER_SAMPLE = new("f2deb57f-40fa-4764-aa33-ed4f2d1ff669");
    static readonly Guid MF_MT_AUDIO_SAMPLES_PER_SECOND = new("5faeeae7-0290-4c31-9e8a-c534f68d9dba");
    static readonly Guid MF_MT_AUDIO_NUM_CHANNELS = new("37e48bf5-645e-4c5b-89de-ada9e29b696a");
    static readonly Guid MF_MT_AUDIO_AVG_BYTES_PER_SECOND = new("1aab75c8-cfef-451c-ab95-ac034b8e1731");
    static readonly Guid MF_MT_AUDIO_BLOCK_ALIGNMENT = new("322de230-9eeb-43bd-ab7a-ff412251541d");
    static readonly Guid MF_MT_ALL_SAMPLES_INDEPENDENT = new("c9173739-5e56-461c-b713-46fb995cb95f");
    static readonly Guid MF_MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    static readonly Guid MF_MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    static readonly Guid MF_MT_AVG_BITRATE = new("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
    static readonly Guid MF_MT_INTERLACE_MODE = new("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
    static readonly Guid MF_MT_MPEG2_PROFILE = new("ad76a80b-2d5c-4e0b-b375-64e520137036");
    static readonly Guid MF_MT_FRAME_SIZE = new("1652c33d-d6b2-4012-b834-72030849a37d");
    static readonly Guid MF_MT_FRAME_RATE = new("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
    static readonly Guid MF_MT_PIXEL_ASPECT_RATIO = new("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
    static readonly Guid MF_MT_DEFAULT_STRIDE = new("644b4e48-1e02-4516-b0eb-c01ca9d49ac6");
    static readonly Guid MF_MT_YUV_MATRIX = new("3e23d450-2c75-4d25-a00e-b91670d12327");
    static readonly Guid MF_MT_VIDEO_NOMINAL_RANGE = new("c21b8ee5-b956-4071-8daf-325edf5cab11");
    static readonly Guid MF_MT_VIDEO_PRIMARIES = new("dbfbe4d7-0740-4ee0-8192-850ab0e21935");
    static readonly Guid MF_MT_TRANSFER_FUNCTION = new("5fb0fce9-be5c-4935-a811-ec838f8eed93");
    static readonly Guid MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS = new("a634a91c-822b-41b9-a494-4de4643612b0");

    [DllImport("mfplat.dll")]
    static extern int MFStartup(uint version, uint flags);

    [DllImport("mfplat.dll")]
    static extern int MFShutdown();

    [DllImport("mfplat.dll")]
    static extern int MFCreateAttributes(out IntPtr attributes, uint initialSize);

    [DllImport("mfplat.dll")]
    static extern int MFCreateMediaType(out IntPtr type);

    [DllImport("mfplat.dll")]
    static extern int MFCreateSample(out IntPtr sample);

    [DllImport("mfplat.dll")]
    static extern int MFCreateMemoryBuffer(int maxLength, out IntPtr buffer);

    [DllImport("mfplat.dll")]
    static extern int MFCopyImage(IntPtr dest, int destStride, IntPtr src, int srcStride, int widthInBytes, int lines);

    [DllImport("mfreadwrite.dll", CharSet = CharSet.Unicode)]
    static extern int MFCreateSinkWriterFromURL(string url, IntPtr byteStream, IntPtr attributes, out IntPtr writer);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int NoArgsFn(IntPtr self);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetUInt32Fn(IntPtr self, in Guid key, uint value);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetUInt64Fn(IntPtr self, in Guid key, ulong value);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetGuidFn(IntPtr self, in Guid key, in Guid value);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int AddStreamFn(IntPtr self, IntPtr mediaType, out int streamIndex);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetInputMediaTypeFn(IntPtr self, int streamIndex, IntPtr mediaType, IntPtr encodingParameters);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int WriteSampleFn(IntPtr self, int streamIndex, IntPtr sample);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int LockFn(IntPtr self, out IntPtr data, out int maxLength, out int currentLength);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetLengthFn(IntPtr self, int length);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int AddBufferFn(IntPtr self, IntPtr buffer);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int SetTimeFn(IntPtr self, long hundredNanoseconds);
}

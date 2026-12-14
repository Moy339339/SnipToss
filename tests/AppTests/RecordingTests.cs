using System.IO;
using System.Runtime.InteropServices;
using SnipToss.App.Capture;
using static SnipToss.App.Native;

namespace AppTests;

/// <summary>
/// Screen recording without a screen: which region is recorded, what the video's size is, the file's name, and the MP4 writer itself
/// (frames in, a file out, read back by its header). The recorder on a display, the frame and the bar are in tests/shell/recording.spec.ts
/// </summary>
public class RecordingTests
{
    static RECT R(int left, int top, int right, int bottom) => new() { Left = left, Top = top, Right = right, Bottom = bottom };

    static (int, int, int, int) T(RECT r) => (r.Left, r.Top, r.Right, r.Bottom);

    static readonly RECT Display = R(0, 0, 1920, 1080);

    [Fact]
    public void The_region_is_made_even_by_dropping_the_last_pixel()
    {
        Assert.Equal((100, 50, 500, 350), T(ScreenRecorder.Fit(R(100, 50, 501, 351), Display)));
        Assert.Equal((100, 50, 500, 350), T(ScreenRecorder.Fit(R(100, 50, 500, 350), Display)));
    }

    [Fact]
    public void A_region_smaller_than_the_encoder_takes_grows_to_the_smallest_size_and_stays_on_the_display()
    {
        Assert.Equal((300, 300, 364, 364), T(ScreenRecorder.Fit(R(300, 300, 320, 310), Display)));
        // At the display's bottom-right corner there is no room to grow into: it moves back in
        Assert.Equal((1856, 1016, 1920, 1080), T(ScreenRecorder.Fit(R(1900, 1070, 1920, 1080), Display)));
    }

    [Fact]
    public void A_region_reaching_past_the_display_is_cut_at_its_edges()
    {
        Assert.Equal((0, 0, 1920, 1080), T(ScreenRecorder.Fit(R(-10, -10, 2000, 1100), Display)));
        // A display to the left of the primary one has negative coordinates
        Assert.Equal((-1200, 100, -1000, 300), T(ScreenRecorder.Fit(R(-1200, 100, -1000, 300), R(-1200, 0, 0, 1920))));
    }

    [Theory]
    [InlineData(1920, 1080, 1)]
    [InlineData(3840, 2160, 1)]
    [InlineData(3840, 2400, 1)]
    [InlineData(5120, 1440, 1)]
    [InlineData(4096, 2304, 1)]
    [InlineData(5120, 2880, 2)] // a whole 5K display
    [InlineData(7680, 4320, 2)] // 8K
    [InlineData(64, 64, 1)]
    public void A_region_larger_than_the_encoder_takes_is_scaled_down_by_a_whole_factor(int width, int height, int factor) =>
        Assert.Equal(factor, ScreenRecorder.Shrink(width, height));

    [Fact]
    public void The_encoder_takes_frames_from_64_pixels_a_side_up_to_36864_blocks()
    {
        Assert.True(Mp4Writer.Fits(64, 64));
        Assert.False(Mp4Writer.Fits(62, 200));
        Assert.True(Mp4Writer.Fits(4096, 2304));
        Assert.False(Mp4Writer.Fits(4096, 2306));
    }

    [Fact]
    public void The_bitrate_follows_the_frame_size_within_its_limits()
    {
        Assert.Equal(1_500_000, Mp4Writer.Bitrate(64, 64, 30));
        Assert.Equal(1920 * 1080 * 30 * 12 / 100, Mp4Writer.Bitrate(1920, 1080, 30));
        Assert.Equal(40_000_000, Mp4Writer.Bitrate(5120, 1440, 60));
    }

    [Fact]
    public void The_file_name_is_short_has_no_language_or_spaces_ignores_the_locale_and_numbers_same_second_files()
    {
        var culture = System.Globalization.CultureInfo.CurrentCulture;
        try
        {
            System.Globalization.CultureInfo.CurrentCulture = new System.Globalization.CultureInfo("th-TH");
            var at = new DateTime(2026, 10, 22, 14, 3, 5);
            Assert.Equal("rec-20261022-140305.mp4", RecordingSession.FileName(at, 1));
            Assert.Equal("rec-20261022-140305-2.mp4", RecordingSession.FileName(at, 2));
        }
        finally
        {
            System.Globalization.CultureInfo.CurrentCulture = culture;
        }
    }

    [Fact]
    public void Frames_written_come_out_as_an_MP4_with_one_H264_track_of_that_size_and_length()
    {
        using var dir = new TempDir();
        var path = dir.File("video.mp4");
        const int Width = 320, Height = 240, Frames = 45;
        var px = new int[Width * Height];
        var pinned = GCHandle.Alloc(px, GCHandleType.Pinned);
        try
        {
            using var writer = new Mp4Writer(path, Width, Height, 30, hardware: false);
            for (var i = 0; i < Frames; i++)
            {
                Array.Fill(px, unchecked((int)0xFF202020));
                Array.Fill(px, unchecked((int)0xFFFFFFFF), (120 * Width) + (i * 4), 40);
                writer.Write(pinned.AddrOfPinnedObject(), Width * 4, i);
            }
            writer.Finish();
            // Finished once: a second call does nothing, and writing afterwards is refused
            writer.Finish();
            Assert.Throws<InvalidOperationException>(() => writer.Write(pinned.AddrOfPinnedObject(), Width * 4, Frames));
        }
        finally
        {
            pinned.Free();
        }
        var bytes = File.ReadAllBytes(path);
        var text = System.Text.Encoding.Latin1.GetString(bytes);
        Assert.Equal("ftyp", text.Substring(4, 4));
        Assert.Contains("avc1", text); // the H.264 sample entry
        // The track header's size (16.16 fixed point, the last 8 bytes of tkhd) and the movie header's duration over its timescale
        var tkhd = text.IndexOf("tkhd", StringComparison.Ordinal);
        var box = (int)ReadUInt32(bytes, tkhd - 4);
        Assert.Equal((uint)Width << 16, ReadUInt32(bytes, tkhd - 4 + box - 8));
        Assert.Equal((uint)Height << 16, ReadUInt32(bytes, tkhd - 4 + box - 4));
        var mvhd = text.IndexOf("mvhd", StringComparison.Ordinal);
        Assert.Equal(0, bytes[mvhd + 4]); // version 0: 32-bit times
        var timescale = ReadUInt32(bytes, mvhd + 16);
        var duration = ReadUInt32(bytes, mvhd + 20);
        Assert.Equal(Frames / 30.0, (double)duration / timescale, 2);
    }

    static short[] Stereo(int frames, short value)
    {
        var pcm = new short[frames * 2];
        Array.Fill(pcm, value);
        return pcm;
    }

    [Fact]
    public void Sound_is_laid_on_the_timeline_where_it_was_captured_and_what_nobody_wrote_is_silence()
    {
        var mixer = new AudioMixer();
        mixer.Add(100, Stereo(50, 1000), 50);
        var got = new short[400 * 2];
        Assert.Equal(200, mixer.Take(200, got));
        Assert.Equal(200, mixer.Head);
        Assert.All(got.Take(100 * 2), v => Assert.Equal(0, v));
        Assert.All(got.Skip(100 * 2).Take(50 * 2), v => Assert.Equal(1000, v));
        Assert.All(got.Skip(150 * 2).Take(50 * 2), v => Assert.Equal(0, v));
        // Taken once: the same stretch is not handed out again, and what was taken leaves no trace for the next lap of the buffer
        Assert.Equal(0, mixer.Take(200, got));
        Assert.Equal(100, mixer.Take(300, got));
        Assert.All(got.Take(100 * 2), v => Assert.Equal(0, v));
    }

    [Fact]
    public void Two_sources_at_the_same_position_are_added_and_kept_within_16_bits()
    {
        var mixer = new AudioMixer();
        mixer.Add(0, Stereo(10, 20000), 10);
        mixer.Add(5, Stereo(10, 20000), 10);
        mixer.Add(5, Stereo(10, -30000), 5);
        var got = new short[15 * 2];
        Assert.Equal(15, mixer.Take(15, got));
        Assert.Equal(20000, got[0]);
        Assert.Equal(10000, got[5 * 2]); // 20000 + 20000 - 30000
        Assert.Equal(20000, got[(10 * 2) + 1]);
        mixer.Add(15, Stereo(4, 30000), 4);
        mixer.Add(15, Stereo(4, 30000), 4);
        Assert.Equal(4, mixer.Take(19, got));
        Assert.Equal(short.MaxValue, got[0]);
    }

    [Fact]
    public void Sound_from_before_what_was_taken_or_beyond_the_window_is_dropped_and_a_take_is_limited_by_its_buffer()
    {
        var mixer = new AudioMixer();
        var got = new short[1000 * 2];
        Assert.Equal(1000, mixer.Take(5000, got)); // no more than fits
        Assert.Equal(1000, mixer.Head);
        // Half of it lies before the head: only the rest is kept
        mixer.Add(900, Stereo(200, 7), 200);
        Assert.Equal(1000, mixer.Take(2000, got));
        Assert.All(got.Take(100 * 2), v => Assert.Equal(7, v));
        Assert.All(got.Skip(100 * 2), v => Assert.Equal(0, v));
        // Far beyond the four seconds held: dropped rather than wrapped onto the present
        mixer.Add(2000 + (AudioMixer.Rate * 5), Stereo(10, 9), 10);
        Assert.Equal(1000, mixer.Take(3000, got));
        Assert.All(got, v => Assert.Equal(0, v));
    }

    [Fact]
    public void A_file_with_sound_has_an_AAC_track_next_to_the_picture()
    {
        using var dir = new TempDir();
        var path = dir.File("sound.mp4");
        var px = new int[64 * 64];
        var pinned = GCHandle.Alloc(px, GCHandleType.Pinned);
        try
        {
            using var writer = new Mp4Writer(path, 64, 64, 30, hardware: false, audio: true);
            Assert.True(writer.HasAudio);
            var pcm = new short[1600 * 2];
            for (var i = 0; i < 30; i++)
            {
                writer.Write(pinned.AddrOfPinnedObject(), 64 * 4, i);
                for (var n = 0; n < 1600; n++) pcm[n * 2] = pcm[(n * 2) + 1] = (short)(Math.Sin(((i * 1600) + n) * 2 * Math.PI * 440 / 48000) * 8000);
                writer.WriteAudio(pcm, 1600, i * 1600L);
            }
            writer.Finish();
        }
        finally
        {
            pinned.Free();
        }
        var text = System.Text.Encoding.Latin1.GetString(File.ReadAllBytes(path));
        Assert.Contains("avc1", text);
        Assert.Contains("mp4a", text);
    }

    [Fact]
    public void A_file_made_without_sound_refuses_sound()
    {
        using var dir = new TempDir();
        using var writer = new Mp4Writer(dir.File("silent.mp4"), 64, 64, 30, hardware: false);
        Assert.False(writer.HasAudio);
        Assert.Throws<InvalidOperationException>(() => writer.WriteAudio(new short[20], 10, 0));
    }

    [Fact]
    public void An_odd_frame_size_is_refused_before_anything_is_written()
    {
        using var dir = new TempDir();
        Assert.Throws<ArgumentException>(() => new Mp4Writer(dir.File("odd.mp4"), 321, 240, 30, hardware: false));
        Assert.False(File.Exists(dir.File("odd.mp4")));
    }

    static uint ReadUInt32(byte[] b, int at) => ((uint)b[at] << 24) | ((uint)b[at + 1] << 16) | ((uint)b[at + 2] << 8) | b[at + 3];
}

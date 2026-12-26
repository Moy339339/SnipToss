using System.Runtime.InteropServices;

namespace SnipToss.App.Capture;

/// <summary>What ended a capture (written to the log: "it was copied by itself" can then be told apart from a key the user pressed)</summary>
enum FinishedBy
{
    CopyKey,
    Enter,
    DoubleClick,
    Button,
}

/// <summary>
/// Tells a Ctrl+C that another program sent from the user's own. Tools that offer to translate or look up selected text watch for mouse drags and, when a
/// drag ends, press Ctrl+C themselves to read what was selected. On the overlay every selection and mark is a drag and Ctrl+C means "done, copy it", so with
/// such a tool running the capture ended the moment the button was released, before anything could be written.
/// The key is ignored only when both hold: it was injected (not typed on a keyboard) and it came right after a release. A key from the keyboard always
/// counts; so does an injected one later on (remote control software, macro keyboards and key remappers inject the user's own keys)
/// </summary>
sealed class StrayCopy
{
    /// <summary>
    /// How long after a release an injected Ctrl+C is taken for a tool's. Tools that press the key at once need some 10 ms; those that first ask the
    /// program in front for its selected text, and press the key only when it has none, a few hundred
    /// </summary>
    public static readonly TimeSpan Window = TimeSpan.FromSeconds(1);

    TimeSpan? released;

    /// <summary>The left button was released on an overlay</summary>
    public void Released(TimeSpan now) => released = now;

    /// <summary>How long ago the button was released if this Ctrl+C is not the user's; null = it is the user's</summary>
    public TimeSpan? Ignored(bool injected, TimeSpan now) =>
        injected && released is { } at && now >= at && now - at < Window ? now - at : null;

    /// <summary>The time these are measured in (counts on while the clock is changed)</summary>
    public static TimeSpan Now => TimeSpan.FromMilliseconds(Environment.TickCount64);

    /// <summary>
    /// Whether the input message being handled came from a program (SendInput, or a key message posted to the window) rather than from a device.
    /// Only means something while a keyboard or mouse event is being handled. false when Windows cannot say: the key then counts as the user's
    /// </summary>
    public static bool InputIsInjected() => GetCurrentInputMessageSource(out var source) && source.OriginId != ImoHardware;

    const int ImoHardware = 1;

    [StructLayout(LayoutKind.Sequential)]
    struct InputMessageSource
    {
        public int DeviceType;
        public int OriginId;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetCurrentInputMessageSource(out InputMessageSource source);
}

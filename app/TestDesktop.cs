#if TEST_HOOKS
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using Microsoft.Win32;

namespace SnipToss.App;

/// <summary>
/// Test instances can keep their windows on a virtual desktop of their own (SNIPTOSS_TEST_DESKTOP = its number, 1 being the first), so the shell tests
/// don't open windows wherever the person using the computer is working. Uses the documented IVirtualDesktopManager, with which a process moves only
/// its own windows: each top-level window of the UI thread is moved just before it is first shown (WM_SHOWWINDOW, seen through a thread hook), and every
/// WPF window once more when it has loaded, for windows of other threads. The windows are never activated (a thread hook stops it): a window becoming
/// the active one on another desktop makes Windows switch the person over to that desktop. Tests about activation and keyboard focus are tagged
/// @foreground and run without this; the tests' browser is told not to slow down a window it can't see (tests/shell/harness.ts).
/// Windows of other processes (Windows Sandbox) can't be moved this way
/// </summary>
static class TestDesktop
{
    [ComImport, Guid("a5cd92ff-29be-454c-8d04-d82879fb3f1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IVirtualDesktopManager
    {
        [PreserveSig]
        int IsWindowOnCurrentVirtualDesktop(IntPtr topLevelWindow, out int onCurrentDesktop);

        [PreserveSig]
        int GetWindowDesktopId(IntPtr topLevelWindow, out Guid desktopId);

        [PreserveSig]
        int MoveWindowToDesktop(IntPtr topLevelWindow, ref Guid desktopId);
    }

    [ComImport, Guid("aa509086-5ca9-4c25-8f95-589d3c07b48a")]
    class VirtualDesktopManager { }

    [StructLayout(LayoutKind.Sequential)]
    struct CWPSTRUCT
    {
        public IntPtr lParam;
        public IntPtr wParam;
        public uint message;
        public IntPtr hwnd;
    }

    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hmod, uint dwThreadId);

    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

    const int WH_CALLWNDPROC = 4;
    const int WH_CBT = 5;
    const int HCBT_ACTIVATE = 5;
    const uint WM_SHOWWINDOW = 0x0018;
    const uint GA_ROOT = 2;

    static IVirtualDesktopManager? manager;
    static Guid desktop;
    // Kept so the delegates aren't collected while Windows still calls them
    static HookProc? hookProc, cbtProc;
    static IntPtr hook, cbtHook;

    /// <summary>Called once on the UI thread before any window exists; does nothing outside a test instance or without SNIPTOSS_TEST_DESKTOP</summary>
    public static void Install()
    {
        if (!AppPaths.IsTestInstance) return;
        if (!int.TryParse(Environment.GetEnvironmentVariable("SNIPTOSS_TEST_DESKTOP"), out var n) || n < 1) return;
        var ids = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops")?.GetValue("VirtualDesktopIDs") as byte[];
        if (ids is null || ids.Length < n * 16)
        {
            Log.Warn($"Test desktop {n}: there are only {(ids?.Length ?? 0) / 16} virtual desktops, windows stay where they open");
            return;
        }
        desktop = new Guid(ids.AsSpan((n - 1) * 16, 16));
        try
        {
            manager = (IVirtualDesktopManager)new VirtualDesktopManager();
        }
        catch (COMException ex)
        {
            Log.Warn("Test desktop: the virtual desktop manager is not available", ex);
            return;
        }
        hookProc = OnCallWndProc;
        hook = SetWindowsHookEx(WH_CALLWNDPROC, hookProc, IntPtr.Zero, GetCurrentThreadId());
        // A window becoming the active one on another desktop makes Windows switch the person at the computer over to that desktop
        // (restoring a minimized window, full screen, showing it again from the tray): the test windows are never activated
        cbtProc = OnCbt;
        cbtHook = SetWindowsHookEx(WH_CBT, cbtProc, IntPtr.Zero, GetCurrentThreadId());
        EventManager.RegisterClassHandler(typeof(Window), FrameworkElement.LoadedEvent, new RoutedEventHandler((s, _) => Move(new WindowInteropHelper((Window)s).Handle)));
        Log.Info($"Test desktop {n}: windows go to virtual desktop {desktop}");
    }

    static IntPtr OnCallWndProc(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0)
        {
            var m = Marshal.PtrToStructure<CWPSTRUCT>(lParam);
            if (m.message == WM_SHOWWINDOW && m.wParam != IntPtr.Zero && GetAncestor(m.hwnd, GA_ROOT) == m.hwnd) Move(m.hwnd);
        }
        return CallNextHookEx(hook, code, wParam, lParam);
    }

    static IntPtr OnCbt(int code, IntPtr wParam, IntPtr lParam)
    {
        // Non-zero stops the activation
        if (code == HCBT_ACTIVATE) return 1;
        return CallNextHookEx(cbtHook, code, wParam, lParam);
    }

    static void Move(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || manager is null) return;
        var hr = manager.MoveWindowToDesktop(hwnd, ref desktop);
        if (hr != 0) Log.Info($"Test desktop: window {hwnd} not moved (0x{hr:X8})");
    }
}
#endif

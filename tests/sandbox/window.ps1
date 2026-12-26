# Starts Windows Sandbox without its window getting in the way (dot-sourced by run.ps1, recording.ps1 and waveform.ps1).
#
# The window opens on a desktop of its own, a Windows desktop object that is never switched to: it does not appear on the screen or in the taskbar
# and never takes the keyboard, while the sandbox inside runs, draws and takes its simulated mouse and keyboard input as usual. The sandbox client is
# a child of WindowsSandbox.exe, so it inherits the desktop the first process was started on; the desktop goes away with its last process.
# Windows does not draw a desktop that isn't shown, so a picture of the window taken from outside is black. With -Show the window opens normally
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class SandboxDesktop {
    const string Name = "SnipTossSandbox";
    const uint GENERIC_ALL = 0x10000000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
        public int cb;
        public string lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr devmode, uint flags, uint access, IntPtr security);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string app, string commandLine, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    public static void Start(string exe, string file) {
        // The handle stays open until this script ends, so the desktop is there while the sandbox's processes start one after another
        if (CreateDesktopW(Name, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero) == IntPtr.Zero) throw new Win32Exception();
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(si);
        si.lpDesktop = "WinSta0\\" + Name;
        PROCESS_INFORMATION pi;
        if (!CreateProcessW(exe, "\"" + exe + "\" \"" + file + "\"", IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref si, out pi)) throw new Win32Exception();
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    }
}
'@

function Start-SandboxWindow([string] $Exe, [string] $File, [switch] $Show) {
    if ($Show) { & $Exe $File } else { [SandboxDesktop]::Start($Exe, $File) }
}

param([Parameter(Mandatory)][string]$ProfilePath)

$ErrorActionPreference = 'Stop'
$executable = Join-Path (Split-Path (Get-Command Obsidian.com -CommandType Application).Source) 'Obsidian.exe'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class ObsidianTestDesktop {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int size;
        public string reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedBytes, input, output, error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public int processId, threadId;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, int access, IntPtr security);
    [DllImport("user32.dll")]
    static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
        bool inheritHandles, int flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    public static void Run(string exe, string profile) {
        string name = "QuartoAdapter-" + Guid.NewGuid().ToString("N");
        IntPtr desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception();
        try {
            var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)), desktop = @"winsta0\" + name };
            var command = new StringBuilder("\"" + exe + "\" --user-data-dir=\"" + profile + "\" --remote-debugging-port=0 --remote-debugging-address=127.0.0.1");
            ProcessInfo info;
            if (!CreateProcess(exe, command, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref startup, out info))
                throw new Win32Exception();
            try {
                using (var host = Process.GetProcessById(info.processId)) {
                    var endOfInput = Console.In.ReadLineAsync();
                    while (!host.WaitForExit(200) && !endOfInput.IsCompleted) {}
                    if (!host.HasExited && !host.WaitForExit(2000)) { host.Kill(); host.WaitForExit(); }
                }
            } finally { CloseHandle(info.thread); CloseHandle(info.process); }
        } finally { CloseDesktop(desktop); }
    }
}
'@

[ObsidianTestDesktop]::Run($executable, $ProfilePath)

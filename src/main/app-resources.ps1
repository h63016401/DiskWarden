# Input is a JSON array of local paths chosen by the main process, never script.
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public static class AppResources {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern uint ExtractIconEx(string file, int index, out IntPtr large, IntPtr small, uint count);
    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr icon);

    public static string Image(string file, int index) {
        IntPtr handle = IntPtr.Zero;
        try {
            if (new DriveInfo(Path.GetPathRoot(file)).DriveType != DriveType.Fixed) return null;
            for (string p = file; p != null; p = Path.GetDirectoryName(p)) {
                if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0) return null;
            }
            if (ExtractIconEx(file,index,out handle,IntPtr.Zero,1) != 1 || handle == IntPtr.Zero) return null;
            using (var icon = Icon.FromHandle(handle))
            using (var bmp = icon.ToBitmap())
            using (var stream = new MemoryStream()) {
                bmp.Save(stream,ImageFormat.Png);
                return Convert.ToBase64String(stream.ToArray());
            }
        } catch { return null; }
        finally { if (handle != IntPtr.Zero) DestroyIcon(handle); }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct UniqueProcess {
        public int pid;
        public System.Runtime.InteropServices.ComTypes.FILETIME start;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct ProcessInfo {
        public UniqueProcess process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string app;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
        public uint type, status, session;
        public int restartable;
    }
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmStartSession(out uint handle, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmRegisterResources(uint handle, uint count, string[] files, uint apps,
        IntPtr applications, uint services, IntPtr serviceNames);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint handle, out uint needed, ref uint count, [In,Out] ProcessInfo[] records, ref uint reason);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint handle);

    public static object[] Holders(string[] paths) {
        uint h;
        if (RmStartSession(out h,0,new StringBuilder(33)) != 0) throw new IOException();
        try {
            if (RmRegisterResources(h,(uint)paths.Length,paths,0,IntPtr.Zero,0,IntPtr.Zero)!=0) throw new IOException();
            uint needed, count=8, reason=0;
            for (int attempt=0; attempt<3; attempt++) {
                var items = new ProcessInfo[count];
                int rc = RmGetList(h,out needed,ref count,items,ref reason);
                if (rc==234 && needed<=4096) { count=needed; continue; }
                if (rc!=0) throw new IOException();
                var result = new List<object>();
                for (int i=0; i<count; i++) {
                    var item=items[i];
                    result.Add(new {name=item.app, pid=item.process.pid, service=item.service});
                }
                return result.ToArray();
            }
            throw new IOException();
        } finally { RmEndSession(h); }
    }
}
'@
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($inputData.mode -eq 'icons') {
  $result = @{}
  foreach ($app in $inputData.items) {
    foreach ($candidate in $app.files) {
      $image = [AppResources]::Image($candidate.file,$candidate.index)
      if ($image) { $result[$app.id] = $image; break }
    }
  }
  ConvertTo-Json -InputObject $result -Compress
} else {
  ConvertTo-Json -InputObject ([AppResources]::Holders([string[]]$inputData.items)) -Compress
}

# Enumerate directory metadata only, including cloud placeholders. Never open
# file streams or descend through mount points, junctions or symbolic links.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.IO;
public class DWFolder {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Entry {
    public uint attributes;
    public longAlignment creation, access, write;
    public uint high, low, tag, reserved;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string name;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)] public string alt;
  }
  [StructLayout(LayoutKind.Sequential)] struct longAlignment { public uint low, high; }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr FindFirstFileW(string path,out Entry e);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern bool FindNextFileW(IntPtr h,out Entry e);
  [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr h);
  static bool linked(Entry e) {
    return (e.attributes & 0x400)!=0 && (e.tag & 0xffff0fff)!=0x9000001a;
  }
  public long size, pinned, online, local;
  public int files;
  public bool partial;
  public string path;
  public static DWFolder Measure(string root) {
    DWFolder s=new DWFolder(); s.path=root;
    var stack=new Stack<string>();
    string folder=@"\\?\"+root.TrimEnd('\\');
    var invalid=new IntPtr(-1);
    Entry e;
    var first=FindFirstFileW(folder,out e);
    if(first==invalid){s.partial=true; return s;}
    FindClose(first);
    if(linked(e)||(e.attributes&16)==0){s.partial=true; return s;}
    stack.Push(folder);
    int remaining=120000;
    while(stack.Count>0){
      string dir=stack.Pop();
      var h=FindFirstFileW(dir+@"\*",out e);
      if(h==invalid){ if(Marshal.GetLastWin32Error()!=2) s.partial=true; continue; }
      try {
        do {
          if(--remaining<0){s.partial=true; return s;}
          if(e.name=="."||e.name==".."||linked(e)) continue;
          if((e.attributes&16)!=0){stack.Push(dir+@"\"+e.name); continue;}
          long bytes=((long)e.high<<32)+e.low;
          s.files++; s.size+=bytes;
          if((e.attributes & (0x1000|0x40000|0x400000))!=0) s.online+=bytes;
          else if((e.attributes & 0x80000)!=0) s.pinned+=bytes;
          else s.local+=bytes;
        } while(FindNextFileW(h,out e));
        if(Marshal.GetLastWin32Error()!=18) s.partial=true;
      } finally {FindClose(h);}
    }
    return s;
  }
}
'@
$results = foreach ($dir in ($env:DW_STORAGE_ROOTS | ConvertFrom-Json)) {
  [DWFolder]::Measure($dir)
}
ConvertTo-Json -InputObject @($results) -Compress

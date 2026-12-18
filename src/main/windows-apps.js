'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const native=require('./native');
const { run } = require('./util');

// Read ARP directly. Never query Win32_Product (which can start MSI repairs),
// interpolate a registry value into a script, or pass an UninstallString to a shell.
const registry = String.raw`
$parent = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
function ReadEntry($k, $scope) {
  $release = [string]$k.GetValue('ReleaseType')
  $icon = [string]$k.GetValue('DisplayIcon')
  $id = $k.Name.Split('\')[-1]
  if (!$icon -and $k.GetValue('WindowsInstaller') -eq 1 -and $id -match '^\{[a-f0-9-]{36}\}$') {
    $g = $id -replace '[{}-]',''
    if ($g.Length -eq 32) {
      $code = -join $g[7..0+11..8+15..12+17,16,19,18,21,20,23,22,25,24,27,26,29,28,31,30]
      foreach ($base in 'HKEY_CURRENT_USER\Software\Microsoft\Installer','HKEY_CLASSES_ROOT\Installer') {
        $icon = [string][Microsoft.Win32.Registry]::GetValue("$base\Products\$code",'ProductIcon','')
        if ($icon) { break }
      }
    }
  }
  [pscustomobject]@{
    scope=$scope; key=$k.Name.Split('\')[-1]
    name=[string]$k.GetValue('DisplayName'); publisher=[string]$k.GetValue('Publisher')
    version=[string]$k.GetValue('DisplayVersion'); size=[double]$k.GetValue('EstimatedSize',0)*1024
    location=[string]$k.GetValue('InstallLocation'); command=[string]$k.GetValue('UninstallString')
    icon=$icon
    msi=($k.GetValue('WindowsInstaller') -eq 1)
    hasChildren=($k.SubKeyCount -gt 0)
    hidden=($k.GetValue('SystemComponent') -eq 1 -or $k.GetValue('NoRemove') -eq 1 -or
      !!$k.GetValue('ParentKeyName') -or $release -match 'Update|Hotfix|Security|Service Pack')
  }
}
`;
const inventory = registry + String.raw`
$rows = foreach ($scope in 'user','machine','machine32') {
  $hive = if ($scope -eq 'user') { 'CurrentUser' } else { 'LocalMachine' }
  $view = if ($scope -eq 'machine32') { 'Registry32' } else { 'Registry64' }
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive,$view)
  $top = $base.OpenSubKey($parent)
  if (!$top) { continue }
  foreach ($id in $top.GetSubKeyNames()) {
    $k = $top.OpenSubKey($id)
    if (!$k) { throw 'Inventory changed' }
    try { ReadEntry $k $scope } finally { $k.Close() }
  }
  $top.Close()
  $base.Close()
}
ConvertTo-Json -InputObject @($rows) -Compress
`;

// Only one current-user uninstall entry, without subkeys. Preserve value
// types and unexpanded strings. No .reg imports, elevated or recursive writes.
const registration = registry + String.raw`
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$a = $inputData.entry
if ($a.scope -ne 'user' -or !$a.key -or $a.key.Contains('\') -or $a.msi -or $a.hidden) { throw 'Invalid entry' }
$top = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parent,($inputData.mode -ne 'backup'))
$k = $top.OpenSubKey($a.key)
if ($inputData.mode -eq 'restore') {
  if ($k -or !(Test-Path -LiteralPath $inputData.dir -PathType Container)) { throw 'Conflict' }
  $k = $top.CreateSubKey($a.key)
  try {
    foreach ($v in $inputData.values) {
      $data = switch ($v.kind) {
        'DWord' { [int]$v.value }
        'QWord' { [long]$v.value }
        'MultiString' { ,([string[]]$v.value) }
        'Binary' { ,([Convert]::FromBase64String($v.value)) }
        'String' { [string]$v.value }
        'ExpandString' { [string]$v.value }
        default { throw 'Unsupported value type' }
      }
      $k.SetValue($v.name,$data,[Microsoft.Win32.RegistryValueKind]$v.kind)
    }
  } finally { $k.Close(); $top.Close() }
  'true'
  return
}
$b = ReadEntry $k 'user'
foreach ($prop in $b.psobject.Properties) {
  if ($prop.Value -cne $a.($prop.Name)) { throw 'Changed' }
}
if ($k.SubKeyCount -or $b.msi -or $b.hidden) { throw 'Protected' }
$values = foreach ($name in ($k.GetValueNames() | Sort-Object)) {
  $kind = $k.GetValueKind($name).ToString()
  $value = $k.GetValue($name,$null,'DoNotExpandEnvironmentNames')
  if ($kind -eq 'Binary') { $value = [Convert]::ToBase64String($value) }
  elseif ($kind -eq 'MultiString') { $value = [string[]]$value }
  elseif ($kind -in 'String','DWord','QWord','ExpandString') { $value = [string]$value }
  else { throw 'Unknown type' }
  [pscustomobject]@{name=$name;kind=$kind;value=$value}
}
$k.Close()
$copy = ConvertTo-Json -InputObject @($values) -Depth 6 -Compress
if ($inputData.mode -eq 'backup') { $copy; return }
if ($inputData.mode -ne 'forget' -or !$inputData.dir -or (Test-Path -LiteralPath $inputData.dir) -or
    $copy -cne (ConvertTo-Json -InputObject @($inputData.values) -Depth 6 -Compress)) { throw 'Changed' }
$top.DeleteSubKey($a.key)
$top.Close()
'true'
`;
const activity = String.raw`
$paths = @((Get-Process -ErrorAction Stop).Path)
$paths += @(Get-CimInstance -ClassName Win32_Service -Property PathName | ForEach-Object { $_.PathName })
ConvertTo-Json -InputObject $paths -Compress
`;

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows','System32');
async function query(script, env = process.env) {
  const result = await run(path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$ErrorActionPreference="Stop";' + script],
    { timeout:30000, env });
  if (result.failed) throw Error('Windows inventory unavailable');
  return JSON.parse(result.stdout);
}

const resources=fs.readFileSync(path.join(__dirname,'app-resources.ps1'),'utf8');
function request(script, data) {
  // Use a fixed command and send UTF-8 JSON on stdin. Large paths, icon lists
  // and registry data never appear in the command line.
  const source='$ErrorActionPreference="Stop";[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);'+script;
  return new Promise((resolve,reject)=>{
    const child=spawn(path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],
      {windowsHide:true,timeout:45000,stdio:['pipe','pipe','ignore']});
    let output='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',s=>{output+=s;});
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',code=>{
      if (code) return reject(Error('Windows operation failed'));
      try { resolve(JSON.parse(output)); } catch (e) { reject(e); }
    });
    child.stdin.end(JSON.stringify(data));
  });
}

function launch({ exe, args }) {
  return new Promise((resolve,reject) => {
    const child = spawn(exe, args, { shell:false, stdio:'ignore', cwd:path.dirname(exe) });
    child.once('error', reject);
    child.once('exit', resolve);
  });
}

function windowsApps(shell) {
  const e = process.env;
  const user = path.join(e.LOCALAPPDATA,'Programs');
  return {
    user, programs:[user,e.ProgramFiles,e['ProgramFiles(x86)']].filter(Boolean),
    stores:{ roaming:e.APPDATA, local:e.LOCALAPPDATA, low:path.join(e.USERPROFILE,'AppData','LocalLow'), shared:e.ProgramData },
    msiexec:path.join(system32,'msiexec.exe'),
    // The first list is accelerated. Actions always re-read via the
    // independent Windows adapter and compare registration before writing.
    read:() => query(inventory),
    listNative:async()=>{
      const response=await native.once('inventory',{});
      if(!Array.isArray(response?.items))return null;
      const items=[];
      for(const row of response.items){
        if(!row || !['user','machine','machine32'].includes(row.scope)||
           !['key','name','publisher','version','location','command','icon'].every(k=>typeof row[k]==='string')||
           !['hidden','msi','hasChildren'].every(k=>typeof row[k]==='boolean')||
           !Number.isSafeInteger(row.size)||row.size<0)return null;
        const {scope,key,name,publisher,version,size,location,command,icon,msi,hasChildren,hidden}=row;
        items.push({scope,key,name,publisher,version,size,location,command,icon,msi,hasChildren,hidden});
      }
      return items;
    },
    processes:()=>native.once('processes',{}),
    active:async()=>{
      // Keep the service and process guard even when the native snapshot is incomplete.
      const [paths,extra]=await Promise.all([query(activity),native.once('processes',{})]);
      if(!Array.isArray(paths)) throw Error('Process inventory unavailable');
      return Array.isArray(extra)?paths.concat(extra):paths;
    },
    icons:items=>request(resources,{mode:'icons',items}),
    holders:items=>request(resources,{mode:'holders',items}),
    backup:entry=>request(registration,{mode:'backup',entry}),
    forget:(entry,dir,values)=>request(registration,{mode:'forget',entry,dir,values}),
    restore:(entry,dir,values)=>request(registration,{mode:'restore',entry,dir,values}),
    launch, trash:p => shell.trashItem(p),
    reveal:p => shell.showItemInFolder(p),
    settings:() => shell.openExternal('ms-settings:appsfeatures'),
  };
}
module.exports = { windowsApps };

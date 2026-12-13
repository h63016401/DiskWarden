'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { run } = require('./util');

// Read ARP directly. Never query Win32_Product (which can start MSI repairs),
// interpolate a registry value into a script, or pass an UninstallString to a shell.
const registry = String.raw`
$parent = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
function ReadEntry($k, $scope) {
  $release = [string]$k.GetValue('ReleaseType')
  [pscustomobject]@{
    scope=$scope; key=$k.Name.Split('\')[-1]
    name=[string]$k.GetValue('DisplayName'); publisher=[string]$k.GetValue('Publisher')
    version=[string]$k.GetValue('DisplayVersion'); size=[double]$k.GetValue('EstimatedSize',0)*1024
    location=[string]$k.GetValue('InstallLocation'); command=[string]$k.GetValue('UninstallString')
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

// Only the exact, now orphaned, current-user entry. DeleteSubKey refuses
// nested keys. No administrative elevation or recursive registry cleanup.
const forget = registry + String.raw`
$a = $env:DW_APP_ENTRY | ConvertFrom-Json
if ($a.scope -ne 'user' -or !$a.key -or $a.key.Contains('\') -or !$env:DW_APP_DIR -or
    (Test-Path -LiteralPath $env:DW_APP_DIR -ErrorAction Stop)) { throw 'Not orphaned' }
$top = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parent,$true)
$k = $top.OpenSubKey($a.key)
$b = ReadEntry $k 'user'
foreach ($prop in $b.psobject.Properties) {
  if ($prop.Value -cne $a.($prop.Name)) { throw 'Changed' }
}
if ($k.SubKeyCount -or $b.msi -or $b.hidden) { throw 'Protected' }
$k.Close()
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
    read:() => query(inventory),
    active:() => query(activity),
    forget:(entry,dir) => query(forget,{ ...e, DW_APP_ENTRY:JSON.stringify(entry), DW_APP_DIR:dir }),
    launch, trash:p => shell.trashItem(p),
    reveal:p => shell.showItemInFolder(p),
    settings:() => shell.openExternal('ms-settings:appsfeatures'),
  };
}
module.exports = { windowsApps };

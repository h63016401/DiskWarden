'use strict';
const {psJson}=require('./util');

// Each block has its own error boundary. PowerShell 5.1 needs an explicit
// array for zero or one registered WSL distribution.
function blocks(letter){
  if(!/^[a-z]$/i.test(letter)) throw Error('Invalid volume');
  return {
    drive:'$v=Get-Volume -DriveLetter '+letter+' -EA Stop; [pscustomobject]@{free=[int64]$v.SizeRemaining;total=[int64]$v.Size;label=$v.FileSystemLabel}',
    distros:'Get-ChildItem "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss" -EA SilentlyContinue | ForEach-Object { $p=Get-ItemProperty $_.PSPath; if($p.BasePath -and $p.DistributionName){[pscustomobject]@{name=$p.DistributionName;base=$p.BasePath}} }',
    recyclebin:'$s=(New-Object -ComObject Shell.Application).NameSpace(10);$b=0;$c=0;if($s){foreach($i in $s.Items()){$b+=$i.Size;$c++}};[pscustomobject]@{size=$b;count=$c}',
    hiberfil:'$p=Get-ItemProperty "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power" -EA Stop; $ram=if($p.HibernateEnabled){(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory}else{0}; [pscustomobject]@{on=[int]$p.HibernateEnabled;ram=[int64]$ram;pct=[int]$p.HiberFileSizePercent}'
  };
}
const systemLetter=(process.env.SystemDrive||'C:').slice(0,1);
async function probe(only,letter=systemLetter,execute=psJson) {
  const parts=blocks(letter);
  const keys=only?[only]:Object.keys(parts);
  let script='$result=@{};';
  for(const key of keys){
    if(!Object.hasOwn(parts,key)) throw Error('Unknown probe');
    const expr='& { '+parts[key]+' }';
    script+='try{$result.'+key+'='+(key==='distros'?'@('+expr+')':expr)+'}catch{$result.'+key+'=$null};';
  }
  const data=await execute(script+'ConvertTo-Json -InputObject $result -Depth 5 -Compress',{timeout:45000});
  return only?data?.[only]??null:data;
}
module.exports={probe};

# Only a disposable GitHub-hosted Windows job may perform a real installation.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Installer test requires a disposable GitHub-hosted Windows runner.'
}
$pkg=Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json
$version=$pkg.version
$product=$pkg.build.productName
if ($product -notin 'DiskWarden','DiskWarden Beta') {throw 'Unexpected product'}
$setup=(Resolve-Path -LiteralPath "dist/DiskWarden-Setup-$version.exe").Path
$target=Join-Path $env:RUNNER_TEMP ('dw-install-'+[guid]::NewGuid().ToString('N'))
$exe=Join-Path $target "$product.exe"
$uninstall=Join-Path $target "Uninstall $product.exe"
$keys=@('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
if ((Test-Path -LiteralPath $target) -or (Get-Process -Name $product -ErrorAction SilentlyContinue) -or
    (Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object DisplayName -eq $product)) {
    throw 'Existing installation or process'
}
$install=Start-Process -FilePath $setup -ArgumentList "/S /currentuser /D=$target" -WindowStyle Hidden -Wait -PassThru
if ($install.ExitCode -ne 0 -or !(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $uninstall)) {
    throw "Install failed ($($install.ExitCode))"
}
$files=@("$product.exe",'resources\preview\diskwarden-preview.exe','resources\app.asar','resources\app-update.yml','resources\diskwarden-native.exe')
foreach ($file in $files) {
    if ((Get-FileHash -LiteralPath (Join-Path $target $file)).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path 'dist\win-unpacked' $file)).Hash) {
        throw "Installed file mismatch $file"
    }
}
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
try { $env:DW_CDP_PORT=[string]$listener.LocalEndpoint.Port } finally { $listener.Stop() }
$profileDir=Join-Path $env:RUNNER_TEMP ('dw-profile-'+[guid]::NewGuid().ToString('N'))
$argsForApp=@('--disable-gpu','--no-first-run','--remote-debugging-address=127.0.0.1',
    "--remote-debugging-port=$env:DW_CDP_PORT",('--user-data-dir="'+$profileDir+'"'))
$child=Start-Process -FilePath $exe -ArgumentList $argsForApp -PassThru -WindowStyle Hidden
try {
    node scripts/verify-installed.mjs $target
    if ($LASTEXITCODE -ne 0 -or $child.HasExited -or $child.Path -ne $exe) {
        throw 'Installed application did not pass the UI and IPC checks'
    }
    Write-Output "Verified DiskWarden $version files and responsive installed window"
} finally {
    if (!$child.HasExited -and $child.Path -eq $exe) { $child.Kill($true); $child.WaitForExit() }
}
$env:DW_INSTALLED_ROOT=$target
node scripts/verify-preview.cjs --installed
if ($LASTEXITCODE -ne 0) {throw 'Installed Tauri analyzer failed'}
$remove=Start-Process -FilePath $uninstall -ArgumentList '/S /currentuser' -WindowStyle Hidden -PassThru -Wait
$deadline=(Get-Date).AddSeconds(50)
while ((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 1 }
if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $exe)) {throw 'Uninstall failed'}
Write-Output 'Verified removal of the test application'

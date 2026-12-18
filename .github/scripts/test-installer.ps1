# Only a disposable GitHub-hosted Windows job may perform a real installation.
param([switch]$UpgradeFromBeta1)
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
if ($UpgradeFromBeta1) {
    if ($product -ne 'DiskWarden Beta' -or $version -ne '4.0.0-beta.2') {throw 'Unexpected upgrade rehearsal target'}
    $old=Join-Path $env:RUNNER_TEMP 'DiskWarden-Setup-4.0.0-beta.1.exe'
    Invoke-WebRequest -Uri 'https://github.com/h63016401/DiskWarden/releases/download/v4.0.0-beta.1/DiskWarden-Setup-4.0.0-beta.1.exe' -OutFile $old -TimeoutSec 120
    if ((Get-FileHash -LiteralPath $old -Algorithm SHA256).Hash -ne '2d890243ac7837d934ae87bdc153915db778a486b09aea466420596ddcd2f5fc') {
        throw 'Published Beta 1 checksum mismatch'
    }
    $first=Start-Process -FilePath $old -ArgumentList "/S /currentuser /D=$target" -WindowStyle Hidden -Wait -PassThru
    if ($first.ExitCode -ne 0 -or !(Test-Path -LiteralPath $exe)) { throw 'Beta 1 installation failed' }
    $priorHash=(Get-FileHash -LiteralPath (Join-Path $target 'resources\app.asar')).Hash
    # Confirm user data survives the upgrade. The disposable runner owns this
    # profile and the test never writes to the stable product's directories.
    $betaData=Join-Path $env:APPDATA 'DiskWarden Beta'
    New-Item -ItemType Directory -Force -Path $betaData | Out-Null
    $settingsPath=Join-Path $betaData 'settings.json'
    Set-Content -LiteralPath $settingsPath -Value '{"language":"zh-TW","theme":"light","autoLaunch":false,"checkUpdates":false,"notifyGrowthGB":7.5}' -Encoding utf8NoBOM
    $settingsHash=(Get-FileHash -LiteralPath $settingsPath).Hash
    $env:DW_VERIFY_BETA_UPGRADE='1'
    Write-Output 'Installed verified public Beta 1 and staged independent settings'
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
if ($UpgradeFromBeta1) {
    if ((Get-FileHash -LiteralPath (Join-Path $target 'resources\app.asar')).Hash -eq $priorHash) {throw 'Old package was not replaced'}
    if ((Get-FileHash -LiteralPath $settingsPath).Hash -ne $settingsHash) {throw 'Upgrade changed stored settings'}
    Write-Output 'Verified upgrade replaced Beta 1 and kept the beta profile'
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

$ErrorActionPreference='Stop'
function Get-PreviewRuntimeVersion {
    $client='Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($root in 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\Software') {
        $version=Get-ItemPropertyValue -LiteralPath (Join-Path $root $client) -Name pv -ErrorAction SilentlyContinue
        if ($version -and [version]$version -gt [version]'0.0.0.0') { return $version }
    }
}

# https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution
$runtime=Get-PreviewRuntimeVersion
if (!$runtime) {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
        throw 'WebView2 is missing. Automatic installation is limited to hosted Windows runners.'
    }
    $setup=Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setup -TimeoutSec 90
    $signature=Get-AuthenticodeSignature -LiteralPath $setup
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
        throw 'WebView2 installer signature verification failed'
    }
    $install=Start-Process -FilePath $setup -ArgumentList '/silent /install' -WindowStyle Hidden -Wait -PassThru
    $runtime=Get-PreviewRuntimeVersion
    if (!$runtime) {throw "WebView2 setup failed ($($install.ExitCode))"}
}
Write-Output "WebView2 runtime $runtime"

#requires -Version 5.1
<#
.SYNOPSIS
Registers (or removes) GlazeLauncher as the browser extension's native messaging host for the current user.

.DESCRIPTION
Writes the host manifest to %LOCALAPPDATA%\GlazeLauncher\browser\com.glazelauncher.browser.json and points
HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.glazelauncher.browser and the same key under Google\Chrome at
it. No administrator rights. The offline installer in glazewm-additions does the same on its own; this script is for
development and for a launcher installed by hand.

.EXAMPLE
.\Register-Host.ps1 -LauncherExe "$env:USERPROFILE\.glzr\launcher\GlazeLauncher.exe"
.\Register-Host.ps1 -Unregister
#>
[CmdletBinding()]
param(
    [string] $LauncherExe = (Join-Path $env:USERPROFILE '.glzr\launcher\GlazeLauncher.exe'),
    [ValidateSet('Edge', 'Chrome')] [string[]] $Browser = @('Edge', 'Chrome'),
    [switch] $Unregister
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$name = 'com.glazelauncher.browser'
$extensionId = 'dbefjjpmfkaeoiojfjhlkgnhanbaijke'
$folder = Join-Path $env:LOCALAPPDATA 'GlazeLauncher\browser'
$manifestPath = Join-Path $folder "$name.json"
$keys = @{
    Edge = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name"
    Chrome = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name"
}

if ($Unregister) {
    foreach ($b in $Browser) {
        if (Test-Path -LiteralPath $keys[$b]) { Remove-Item -LiteralPath $keys[$b]; Write-Host "Removed the $b host key." }
    }
    if ((Test-Path -LiteralPath $manifestPath) -and !(@($keys.Values) | Where-Object { Test-Path -LiteralPath $_ })) {
        Remove-Item -LiteralPath $manifestPath
        Write-Host "Removed $manifestPath."
    }
    return
}

$exe = (Resolve-Path -LiteralPath $LauncherExe).ProviderPath
$null = [IO.Directory]::CreateDirectory($folder)
$manifest = [ordered]@{
    name = $name
    description = 'GlazeLauncher: relays the browser extension to the launcher'
    path = $exe
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
[IO.File]::WriteAllText($manifestPath, (ConvertTo-Json $manifest), [Text.UTF8Encoding]::new($false))
foreach ($b in $Browser) {
    $null = New-Item -Path $keys[$b] -Force -Value $manifestPath
    Write-Host "Registered the host for $b."
}
Write-Host "Host manifest: $manifestPath -> $exe"

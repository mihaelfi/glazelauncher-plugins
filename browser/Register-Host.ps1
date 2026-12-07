#requires -Version 5.1
<#
.SYNOPSIS
Registers (or removes) GlazeBrowserHost as the browser extension's native messaging host for the current user.

.DESCRIPTION
Copies GlazeBrowserHost.exe (deployed next to GlazeLauncher.exe) to %LOCALAPPDATA%\GlazeLauncher\browser-host\, writes the
host manifest to %LOCALAPPDATA%\GlazeLauncher\browser\com.glazelauncher.browser.json naming that copy, and points
HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.glazelauncher.browser and the same key under Google\Chrome at it.
The browser keeps the host running while the extension's port is open; running it from a copy of its own keeps the
launcher's folder free for updates. A copy that is running is renamed aside (it's deleted later) and the new one takes its
place, so the next port the browser opens runs the new host. The launcher refreshes the copy itself at every start.
No administrator rights. The offline installer in glazewm-additions does the same on its own; this script is for
development and for a launcher installed by hand.

.EXAMPLE
.\Register-Host.ps1 -HostExe "$env:USERPROFILE\.glzr\launcher\GlazeBrowserHost.exe"
.\Register-Host.ps1 -Unregister
#>
[CmdletBinding()]
param(
    # GlazeBrowserHost.exe as deployed with the launcher. A path to GlazeLauncher.exe (the parameter's older name and
    # meaning) means the host next to it.
    [Alias('LauncherExe')] [string] $HostExe = (Join-Path $env:USERPROFILE '.glzr\launcher\GlazeBrowserHost.exe'),
    [ValidateSet('Edge', 'Chrome')] [string[]] $Browser = @('Edge', 'Chrome'),
    [switch] $Unregister
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$name = 'com.glazelauncher.browser'
$extensionId = 'dbefjjpmfkaeoiojfjhlkgnhanbaijke'
$hostExeName = 'GlazeBrowserHost.exe'
$folder = Join-Path $env:LOCALAPPDATA 'GlazeLauncher\browser'
$hostFolder = Join-Path $env:LOCALAPPDATA 'GlazeLauncher\browser-host'
$hostCopy = Join-Path $hostFolder $hostExeName
$manifestPath = Join-Path $folder "$name.json"
$keys = @{
    Edge = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name"
    Chrome = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name"
}

function Remove-Leftovers {
    Get-ChildItem -LiteralPath $hostFolder -Filter "$hostExeName.old-*" -ErrorAction SilentlyContinue | ForEach-Object {
        try { Remove-Item -LiteralPath $_.FullName -ErrorAction Stop } catch { } # still running; the launcher deletes it later
    }
}

if ($Unregister) {
    foreach ($b in $Browser) {
        if (Test-Path -LiteralPath $keys[$b]) { Remove-Item -LiteralPath $keys[$b]; Write-Host "Removed the $b host key." }
    }
    if ((Test-Path -LiteralPath $manifestPath) -and !(@($keys.Values) | Where-Object { Test-Path -LiteralPath $_ })) {
        Remove-Item -LiteralPath $manifestPath
        Write-Host "Removed $manifestPath."
        try { Remove-Item -LiteralPath $hostCopy -ErrorAction Stop; Write-Host "Removed $hostCopy." }
        catch [System.Management.Automation.ItemNotFoundException] { }
        catch { Write-Warning "$hostCopy is still running (a browser has the extension open); delete it after closing the browser." }
        Remove-Leftovers
    }
    return
}

$source = (Resolve-Path -LiteralPath $HostExe).ProviderPath
if ([IO.Path]::GetFileName($source) -ieq 'GlazeLauncher.exe') { $source = Join-Path ([IO.Path]::GetDirectoryName($source)) $hostExeName }
if (!(Test-Path -LiteralPath $source)) { throw "$source not found: deploy GlazeBrowserHost.exe (glazewm-additions, browser-host\) next to the launcher." }

$null = [IO.Directory]::CreateDirectory($hostFolder)
$staged = "$hostCopy.new"
Copy-Item -LiteralPath $source -Destination $staged -Force
try { Move-Item -LiteralPath $staged -Destination $hostCopy -Force }
catch {
    # A browser is running the old copy: Windows lets a running exe be renamed, not replaced.
    Move-Item -LiteralPath $hostCopy -Destination "$hostCopy.old-$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
    Move-Item -LiteralPath $staged -Destination $hostCopy
}
Remove-Leftovers

$null = [IO.Directory]::CreateDirectory($folder)
$manifest = [ordered]@{
    name = $name
    description = 'GlazeLauncher: relays the browser extension to the launcher'
    path = $hostCopy
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
[IO.File]::WriteAllText($manifestPath, (ConvertTo-Json $manifest), [Text.UTF8Encoding]::new($false))
foreach ($b in $Browser) {
    $null = New-Item -Path $keys[$b] -Force -Value $manifestPath
    Write-Host "Registered the host for $b."
}
Write-Host "Host manifest: $manifestPath -> $hostCopy"

param(
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$Launcher,
    [switch]$Remove,
    [string]$ShortcutDir = "",
    [string]$IconPath = ""
)
$ErrorActionPreference = 'Stop'
$startupDir = switch ($ShortcutDir) {
    'Desktop' { [Environment]::GetFolderPath('DesktopDirectory') }
    'StartMenu' { Join-Path ([Environment]::GetFolderPath('Programs')) 'Quasnooze' }
    default {
        if ([string]::IsNullOrWhiteSpace($ShortcutDir)) { [Environment]::GetFolderPath('Startup') } else { $ShortcutDir }
    }
}
$shortcutPath = Join-Path $startupDir 'Quasnooze.lnk'
$legacyShortcutPath = Join-Path $startupDir 'Pinch.lnk'
if ($Remove) {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
    if (Test-Path -LiteralPath $legacyShortcutPath) { Remove-Item -LiteralPath $legacyShortcutPath }
    exit 0
}
# Clean up legacy Pinch.lnk shortcut when registering the branded Quasnooze.lnk
if (Test-Path -LiteralPath $legacyShortcutPath) { Remove-Item -LiteralPath $legacyShortcutPath -Force }
$node = (Resolve-Path -LiteralPath $NodePath).Path
$script = (Resolve-Path -LiteralPath $Launcher).Path
if ([IO.Path]::GetFileName($node) -ne 'node.exe' -or [IO.Path]::GetFileName($script) -ne 'desktop.js') {
    throw 'Only the installed Node executable and Quasnooze desktop launcher are accepted.'
}
New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcutPath)
$link.TargetPath = $node
$link.Arguments = '"' + $script + '"'
$link.WorkingDirectory = Split-Path (Split-Path $script -Parent) -Parent
$link.WindowStyle = 7
$link.Description = 'Quasnooze resident assistant. Microphone starts muted.'
if ($IconPath -and (Test-Path -LiteralPath $IconPath)) { $link.IconLocation = (Resolve-Path -LiteralPath $IconPath).Path }
$link.Save()

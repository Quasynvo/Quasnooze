param([switch]$CheckOnly, [switch]$Doctor, [switch]$MicTest, [switch]$AudioSelfTest)
$ErrorActionPreference = 'Stop'
# This process-only execution policy is supplied by the explicit desktop launcher.
# No machine policy, administrator rights, Python, or cloud speech service is used.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Speech, System.Web.Extensions, WindowsBase, UIAutomationClient, UIAutomationTypes, System.Runtime.WindowsRuntime
# CodeDOM does not reliably resolve a bare System.Speech.dll from the GAC.
# Resolve the actual installed framework assemblies instead of guessing paths.
$references = @(
    [System.Uri].Assembly.Location
    [System.Linq.Enumerable].Assembly.Location
    [System.Drawing.Bitmap].Assembly.Location
    [System.Windows.Forms.Form].Assembly.Location
    [System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location
    [System.Web.Script.Serialization.JavaScriptSerializer].Assembly.Location
    [System.Windows.Rect].Assembly.Location
    [System.Windows.Automation.AutomationElement].Assembly.Location
    [System.Windows.Automation.AutomationProperty].Assembly.Location
    [System.WindowsRuntimeSystemExtensions].Assembly.Location
)
# Windows 10/11 OCR is projected through Windows.winmd. Prefer the OS copy;
# the SDK UnionMetadata fallback covers clean Windows CI images.
$winmd = Join-Path $env:WINDIR 'System32\WinMetadata\Windows.winmd'
if (-not (Test-Path $winmd)) {
    $unionRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\UnionMetadata'
    $winmd = $null
    if (Test-Path $unionRoot) {
        $winmd = Get-ChildItem $unionRoot -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } | Where-Object { Test-Path $_ } | Select-Object -First 1
    }
}
if (-not $winmd) { throw 'Windows OCR metadata (Windows.winmd) is required to compile the local screen-grounding fallback.' }
$references += $winmd
Add-Type -Path @((Join-Path $PSScriptRoot 'Companion.cs'), (Join-Path $PSScriptRoot 'ScreenOcr.cs'), (Join-Path $PSScriptRoot 'SpeechDoctor.cs')) -ReferencedAssemblies $references
if ($AudioSelfTest) {
    $report = [QuasnoozeSpeechDoctor]::AudioSelfTest()
    Write-Output $report
    if (($report | ConvertFrom-Json).status -eq 'synthetic audio fixture failed') { exit 1 }
    exit 0
}
if ($MicTest -and -not $Doctor) { throw '-MicTest requires -Doctor' }
if ($Doctor) { [QuasnoozeSpeechDoctor]::Run([bool]$MicTest); exit 0 }
if ($CheckOnly) { [QuasnoozeCompanion]::SelfTest(); exit 0 }
[QuasnoozeCompanion]::Run()

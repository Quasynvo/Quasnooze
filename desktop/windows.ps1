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
        $facade = Join-Path $unionRoot 'Facade\Windows.winmd'
        if (Test-Path $facade) { $winmd = $facade }
        else {
            $winmd = Get-ChildItem $unionRoot -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } | Where-Object { Test-Path $_ } | Select-Object -First 1
        }
    }
}
if (-not $winmd) { throw 'Windows OCR metadata (Windows.winmd) is required to compile the local screen-grounding fallback.' }
$references += $winmd
# WinRT metadata also needs the matching Foundation contracts. Discover the
# installed SDK version instead of hard-coding a contract version.
$sdkReferences = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\References'
if (Test-Path $sdkReferences) {
    $sdkVersion = Get-ChildItem $sdkReferences -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    if ($sdkVersion) {
        foreach ($contractName in @('Windows.Foundation.FoundationContract', 'Windows.Foundation.UniversalApiContract')) {
            $contractRoot = Join-Path $sdkVersion.FullName $contractName
            if (Test-Path $contractRoot) {
                $contract = Get-ChildItem $contractRoot -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName ($contractName + '.winmd') } | Where-Object { Test-Path $_ } | Select-Object -First 1
                if ($contract) { $references += $contract }
            }
        }
    }
}
$framework = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
foreach ($facadeName in @('System.Runtime.dll', 'System.Runtime.InteropServices.WindowsRuntime.dll')) {
    $facadePath = Join-Path (Join-Path $framework 'Facades') $facadeName
    if (Test-Path $facadePath) { $references += $facadePath }
}
# A .winmd is compiler-only metadata. Passing it through -ReferencedAssemblies
# makes Add-Type try to load it as a runtime assembly, which fails. Send every
# reference directly to csc instead.
$compilerOptions = foreach ($reference in $references) { '/reference:"' + $reference + '"' }
Add-Type -Path @((Join-Path $PSScriptRoot 'Companion.cs'), (Join-Path $PSScriptRoot 'ScreenOcr.cs'), (Join-Path $PSScriptRoot 'SpeechDoctor.cs')) -CompilerOptions $compilerOptions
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

param([switch]$CheckOnly, [switch]$Doctor, [switch]$MicTest, [switch]$AudioSelfTest, [switch]$VoiceHardware, [switch]$StateKeyGet, [switch]$StateKeySet, [string]$StateKeyPath, [switch]$SecretGet, [switch]$SecretSet, [string]$SecretPath, [string]$Corpus, [string]$Out, [string]$Room, [int]$WakeMinutes = 0, [int]$Limit = 0, [string]$NodeVersion, [switch]$Stable)
$ErrorActionPreference = 'Stop'
if ($SecretGet -or $SecretSet) {
    # Owner secrets at rest (#535): DPAPI-protected file in the data dir,
    # secret on stdin/stdout only — never argv. Same posture as StateKey.
    if ([string]::IsNullOrWhiteSpace($SecretPath)) { throw 'SecretPath is required.' }
    Add-Type -AssemblyName System.Security
    $entropy = [System.Text.Encoding]::UTF8.GetBytes('quasnooze-secret-v1')
    if ($SecretSet) {
        $raw = [Console]::In.ReadToEnd().Trim()
        if ([string]::IsNullOrWhiteSpace($raw)) { throw 'Empty secret supplied on stdin.' }
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($raw)
        $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        $dir = Split-Path -Parent $SecretPath
        if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $tmp = "$SecretPath.$PID.tmp"
        [System.IO.File]::WriteAllBytes($tmp, $protected)
        Move-Item -Path $tmp -Destination $SecretPath -Force
        exit 0
    }
    if (-not (Test-Path $SecretPath)) { exit 2 }
    $protected = [System.IO.File]::ReadAllBytes($SecretPath)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($protected, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.WriteLine([System.Text.Encoding]::UTF8.GetString($plain))
    exit 0
}
if ($StateKeyGet -or $StateKeySet) {
    if ([string]::IsNullOrWhiteSpace($StateKeyPath)) { throw 'StateKeyPath is required.' }
    Add-Type -AssemblyName System.Security
    $entropy = [System.Text.Encoding]::UTF8.GetBytes('quasnooze-state-key-v2')
    if ($StateKeySet) {
        $rawKey = [Console]::In.ReadToEnd().Trim()
        if ([string]::IsNullOrWhiteSpace($rawKey)) { throw 'Empty key supplied on stdin.' }
        $bytes = [System.Convert]::FromBase64String($rawKey)
        if ($bytes.Length -ne 32) { throw 'State key must be 32 bytes.' }
        $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        $dir = Split-Path -Parent $StateKeyPath
        if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $tmp = "$StateKeyPath.$PID.tmp"
        [System.IO.File]::WriteAllBytes($tmp, $protected)
        Move-Item -Path $tmp -Destination $StateKeyPath -Force
        exit 0
    }
    if (-not (Test-Path $StateKeyPath)) { exit 2 }
    $protected = [System.IO.File]::ReadAllBytes($StateKeyPath)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($protected, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.WriteLine([System.Convert]::ToBase64String($plain))
    exit 0
}
# This process-only execution policy is supplied by the explicit desktop launcher.
# No machine policy, administrator rights, Python, or cloud speech service is used.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Speech, System.Web.Extensions, WindowsBase, UIAutomationClient, UIAutomationTypes, System.Runtime.WindowsRuntime
# CodeDOM does not reliably resolve a bare System.Speech.dll from the GAC.
# Resolve the actual installed framework assemblies instead of guessing paths.
$references = @(
    [System.Object].Assembly.Location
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
# WinRT types live in the SDK API contracts. The UnionMetadata facade only
# forwards the old Windows.winmd identity to those contracts; referencing the
# full versioned Windows.winmd at the same time creates duplicate WinRT types.
$contractReferences = @()
$programFilesX86 = [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::ProgramFilesX86)
if ([string]::IsNullOrEmpty($programFilesX86)) { $programFilesX86 = ${env:ProgramFiles(x86)} }
$sdkReferences = $null
if (-not [string]::IsNullOrEmpty($programFilesX86)) { $sdkReferences = Join-Path $programFilesX86 'Windows Kits\10\References' }
if ($sdkReferences -and (Test-Path $sdkReferences)) {
    $sdkVersion = Get-ChildItem $sdkReferences -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    if ($sdkVersion) {
        foreach ($contractName in @('Windows.Foundation.FoundationContract', 'Windows.Foundation.UniversalApiContract')) {
            $contractRoot = Join-Path $sdkVersion.FullName $contractName
            if (Test-Path $contractRoot) {
                $contract = Get-ChildItem $contractRoot -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName ($contractName + '.winmd') } | Where-Object { Test-Path $_ } | Select-Object -First 1
                if ($contract) { $contractReferences += $contract }
            }
        }
    }
}
$unionRoot = $null
if (-not [string]::IsNullOrEmpty($programFilesX86)) { $unionRoot = Join-Path $programFilesX86 'Windows Kits\10\UnionMetadata' }
$winmd = $null
if ($contractReferences.Count -eq 2 -and (Test-Path $unionRoot)) {
    $facade = Join-Path $unionRoot 'Facade\Windows.winmd'
    if (Test-Path $facade) { $winmd = $facade }
}
if (-not $winmd) {
    # Older/minimal Windows installs may expose only the OS metadata. Use that
    # complete metadata set alone rather than mixing it with SDK contracts.
    $contractReferences = @()
    $winmd = Join-Path $env:WINDIR 'System32\WinMetadata\Windows.winmd'
    if (-not (Test-Path $winmd) -and $unionRoot -and (Test-Path $unionRoot)) {
        $winmd = Get-ChildItem $unionRoot -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName 'Windows.winmd' } | Where-Object { Test-Path $_ } | Select-Object -First 1
    }
}
if (-not $winmd) { throw 'Windows OCR metadata (Windows.winmd) is required to compile the local screen-grounding fallback.' }
$references += $winmd
$references += $contractReferences
$framework = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
foreach ($facadeName in @('System.Runtime.dll', 'System.Runtime.InteropServices.WindowsRuntime.dll')) {
    # Depending on the installed .NET Framework, facades live directly in the
    # runtime directory or in its Facades subdirectory.
    $facadePath = Join-Path $framework $facadeName
    if (-not (Test-Path $facadePath)) { $facadePath = Join-Path (Join-Path $framework 'Facades') $facadeName }
    if (Test-Path $facadePath) { $references += $facadePath }
}
# A .winmd is compiler-only metadata. Passing it through Add-Type's
# -ReferencedAssemblies makes PowerShell try to load it as a runtime assembly.
# Windows PowerShell 5.1 also cannot forward arbitrary compiler options through
# Add-Type, so invoke the framework compiler with every WinMD as a /reference.
$compiler = Join-Path $framework 'csc.exe'
if (-not (Test-Path $compiler)) { throw "The .NET Framework C# compiler is required at $compiler." }
$cacheDir = Join-Path $env:LOCALAPPDATA 'Quasnooze'
$stampPath = Join-Path $cacheDir 'QuasnoozeCompanion.sha256'
$assemblyPath = if ($Stable) { Join-Path $cacheDir 'QuasnoozeCompanion.dll' } else { Join-Path ([System.IO.Path]::GetTempPath()) ('QuasnoozeCompanion-' + [guid]::NewGuid().ToString('N') + '.dll') }
$sources = @(
    (Join-Path $PSScriptRoot 'Companion.cs')
    (Join-Path $PSScriptRoot 'PulseBar.cs')
    (Join-Path $PSScriptRoot 'ScreenOcr.cs')
    (Join-Path $PSScriptRoot 'SpeechDoctor.cs')
    (Join-Path $PSScriptRoot 'VoiceHardware.cs')
)
$useCache = $false
$stamp = ''
if ($Stable) {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
    $stamp = ((Get-FileHash -LiteralPath $sources -Algorithm SHA256 | ForEach-Object { $_.Hash }) -join '')
    $useCache = (Test-Path -LiteralPath $assemblyPath) -and (Test-Path -LiteralPath $stampPath) -and (((Get-Content -LiteralPath $stampPath -Raw).Trim()) -eq $stamp)
    $companionDllName = 'QuasnoozeCompanion.dll'
    $prebuiltDll = Join-Path $PSScriptRoot $companionDllName
    $prebuiltStamp = Join-Path $PSScriptRoot ($companionDllName + '.sha256')
    if ((Test-Path -LiteralPath $prebuiltDll) -and (Test-Path -LiteralPath $prebuiltStamp) -and (((Get-Content -LiteralPath $prebuiltStamp -Raw).Trim()) -eq $stamp)) {
        $assemblyPath = $prebuiltDll
        $useCache = $true
    }
}
if (-not $useCache) {
$compilerArguments = @('/nologo', '/codepage:65001', '/noconfig', '/nostdlib+', '/target:library', ('/out:"' + $assemblyPath + '"'))
$compilerArguments += foreach ($reference in $references) { '/reference:"' + $reference + '"' }
$compilerArguments += foreach ($source in $sources) { '"' + $source + '"' }
$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = $compiler
$startInfo.Arguments = $compilerArguments -join ' '
$startInfo.WorkingDirectory = $PSScriptRoot
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardOutput = $true
$startInfo.RedirectStandardError = $true
$startInfo.CreateNoWindow = $true
$compilerProcess = New-Object System.Diagnostics.Process
$compilerProcess.StartInfo = $startInfo
try {
    if (-not $compilerProcess.Start()) { throw "The C# compiler could not be started at $compiler." }
    $stdoutTask = $compilerProcess.StandardOutput.ReadToEndAsync()
    $stderrTask = $compilerProcess.StandardError.ReadToEndAsync()
    $compilerProcess.WaitForExit()
    $compilerOutput = @($stdoutTask.Result) + @($stderrTask.Result)
    $compilerExitCode = $compilerProcess.ExitCode
} finally {
    $compilerProcess.Dispose()
}
foreach ($line in $compilerOutput) { if ($line) { Write-Output $line } }
if ($compilerExitCode -ne 0) {
    $detail = ($compilerOutput | ForEach-Object { [string]$_ }) -join [Environment]::NewLine
    throw "The Windows companion did not compile (csc exit code $compilerExitCode).`n$detail"
}
if ($Stable) { Set-Content -LiteralPath $stampPath -Value $stamp -Encoding ascii }
}
Add-Type -Path $assemblyPath
if ($AudioSelfTest) {
    $report = [QuasnoozeSpeechDoctor]::AudioSelfTest()
    Write-Output $report
    if (($report | ConvertFrom-Json).status -eq 'synthetic audio fixture failed') { exit 1 }
    exit 0
}
# Issue #161: the scripted physical-microphone acceptance capture. It writes
# test-fixtures/voice-hardware/v1/results.json; scoring and the withheld rules
# live in scripts/evaluate-voice-hardware.js, never here.
if ($VoiceHardware) {
    if ([string]::IsNullOrEmpty($Corpus)) { throw '-VoiceHardware requires -Corpus PATH' }
    if ([string]::IsNullOrEmpty($Out)) { throw '-VoiceHardware requires -Out PATH' }
    if ($Room -ne 'quiet' -and $Room -ne 'kitchen-noise') { throw '-VoiceHardware requires -Room quiet or -Room kitchen-noise' }
    $report = [QuasnoozeVoiceHardware]::Run($Corpus, $Out, $Room, $WakeMinutes, $Limit, $NodeVersion)
    Write-Output $report
    if (($report | ConvertFrom-Json).status -eq 'failed') { exit 1 }
    exit 0
}
if ($MicTest -and -not $Doctor) { throw '-MicTest requires -Doctor' }
if ($Doctor) { [QuasnoozeSpeechDoctor]::Run([bool]$MicTest); exit 0 }
if ($CheckOnly) { [QuasnoozeCompanion]::SelfTest(); exit 0 }
[QuasnoozeCompanion]::Run()

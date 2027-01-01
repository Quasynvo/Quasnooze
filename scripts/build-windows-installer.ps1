param(
    [string]$NodeVersion = "22.22.0",
    [string]$AppVersion = "",
    [string]$OutDir = "dist",
    [string]$StageDir = "build\win-stage",
    [switch]$SkipInstaller
)
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pkg = Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
$appVersion = if (-not [string]::IsNullOrWhiteSpace($AppVersion)) { $AppVersion.Trim() } else { [string]$pkg.version }
if ([string]::IsNullOrWhiteSpace($appVersion)) { throw 'Could not read version from package.json.' }
$gitSha = ""
if ($env:GITHUB_SHA) {
    $gitSha = $env:GITHUB_SHA.Trim()
} else {
    try { $gitSha = (git -C $repoRoot rev-parse HEAD 2>$null | Out-String).Trim() } catch {}
}

$stageAbs = if ([IO.Path]::IsPathRooted($StageDir)) { $StageDir } else { Join-Path $repoRoot $StageDir }
$outAbs = if ([IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $repoRoot $OutDir }

Write-Host "=== Quasnooze Windows Alpha Build v$appVersion ==="
Write-Host "Stage: $stageAbs"
Write-Host "Out:   $outAbs"

# 1. Clean staging directory
if (Test-Path -LiteralPath $stageAbs) { Remove-Item -LiteralPath $stageAbs -Recurse -Force }
New-Item -ItemType Directory -Path $stageAbs -Force | Out-Null
New-Item -ItemType Directory -Path $outAbs -Force | Out-Null

# 2. Copy production runtime files only (never .git, .env, data/, test/, node_modules/)
$dirsToCopy = @('bin', 'src', 'public', 'scripts', 'desktop')
foreach ($d in $dirsToCopy) {
    $src = Join-Path $repoRoot $d
    if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $stageAbs $d) -Recurse -Force
    }
}
foreach ($f in @('package.json', 'LICENSE', 'README.md')) {
    $src = Join-Path $repoRoot $f
    if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $stageAbs $f) -Force
    }
}
# Remove dev-only test/browser scripts from staged scripts/
$keepScripts = @(
    'setup.js', 'migrate-state.js', 'retention-plan.js', 'support-bundle.js',
    'braincheck.js', 'pair.js', 'service.js', 'supervise.js', 'audit.js',
    'demo.js', 'desktop.js', 'desktop-doctor.js', 'install-desktop.js', 'voice-hardware-capture.js',
    'doctor.js', 'validate-product.js', 'validate-product.ps1'
)
Get-ChildItem (Join-Path $stageAbs 'scripts') -File | ForEach-Object {
    if ($keepScripts -notcontains $_.Name) { Remove-Item -LiteralPath $_.FullName -Force }
}

# 3. Download and SHA-256 verify official portable Node.js x64 runtime
$cacheDir = Join-Path $repoRoot 'build\cache'
New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
$zipName = "node-v$NodeVersion-win-x64.zip"
$zipPath = Join-Path $cacheDir $zipName
$sumsUrl = "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt"
$zipUrl = "https://nodejs.org/dist/v$NodeVersion/$zipName"

# Fallback to the runner's installed Node executable only if offline download fails,
# otherwise always fetch official SHA-verified zip.
$nodeDest = Join-Path $stageAbs 'node'
New-Item -ItemType Directory -Path $nodeDest -Force | Out-Null
$downloadedNode = $false
try {
    Write-Host "Downloading $zipUrl ..."
    Invoke-WebRequest -Uri $sumsUrl -OutFile (Join-Path $cacheDir 'SHASUMS256.txt') -UseBasicParsing
    if (-not (Test-Path -LiteralPath $zipPath)) {
        Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
    }
    $expectedLine = Get-Content (Join-Path $cacheDir 'SHASUMS256.txt') | Where-Object { $_ -match ([regex]::Escape($zipName) + '$') } | Select-Object -First 1
    if (-not $expectedLine) { throw "Checksum entry for $zipName not found in SHASUMS256.txt." }
    $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
    $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expectedHash -ne $actualHash) {
        throw "Node.js zip SHA-256 mismatch! Expected $expectedHash, got $actualHash"
    }
    Write-Host "Verified Node.js zip SHA-256: $actualHash"
    $extractTmp = Join-Path $cacheDir 'node-extract'
    if (Test-Path -LiteralPath $extractTmp) { Remove-Item -LiteralPath $extractTmp -Recurse -Force }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractTmp -Force
    $innerExe = Join-Path $extractTmp "node-v$NodeVersion-win-x64\node.exe"
    $innerLic = Join-Path $extractTmp "node-v$NodeVersion-win-x64\LICENSE"
    if (-not (Test-Path -LiteralPath $innerExe)) { throw "node.exe missing inside $zipName" }
    Copy-Item -LiteralPath $innerExe -Destination (Join-Path $nodeDest 'node.exe') -Force
    if (Test-Path -LiteralPath $innerLic) { Copy-Item -LiteralPath $innerLic -Destination (Join-Path $nodeDest 'LICENSE-NODE.txt') -Force }
    $bundledNodeVersion = & (Join-Path $nodeDest 'node.exe') --version
    $downloadedNode = $true
} catch {
    Write-Warning "Could not download Node.js $NodeVersion ($($_.Exception.Message)); falling back to host node.exe."
    $hostNode = (Get-Command node -ErrorAction Stop).Source
    Copy-Item -LiteralPath $hostNode -Destination (Join-Path $nodeDest 'node.exe') -Force
    $bundledNodeVersion = & (Join-Path $nodeDest 'node.exe') --version
}
Write-Host "Bundled Node.js runtime: $bundledNodeVersion"

# 4. Compile native WinForms tray launcher (Quasnooze.exe) using built-in .NET Framework csc.exe
$framework = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$csc = Join-Path $framework 'csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw "csc.exe not found at $csc" }

$launcherOut = Join-Path $stageAbs 'Quasnooze.exe'
$launcherSrc = Join-Path $repoRoot 'desktop\QuasnoozeLauncher.cs'
$icoPath = Join-Path $stageAbs 'desktop\quasnooze.ico'
$launcherArgs = @(
    '/nologo',
    '/codepage:65001',
    '/target:winexe',
    '/optimize+',
    ("/out:`"$launcherOut`""),
    ("/win32icon:`"$icoPath`""),
    '/reference:System.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Net.dll',
    ("`"$launcherSrc`"")
)
Write-Host "Compiling Quasnooze.exe launcher..."
& $csc @launcherArgs
if ($LASTEXITCODE -ne 0) { throw "QuasnoozeLauncher.cs failed to compile (exit $LASTEXITCODE)." }
if (-not (Test-Path -LiteralPath $launcherOut)) { throw "Quasnooze.exe was not generated." }

# Verify launcher self-test
$selfTestOut = & $launcherOut --self-test | Out-String
if ($LASTEXITCODE -ne 0) { throw "Quasnooze.exe --self-test failed: $selfTestOut" }
Write-Host "Quasnooze.exe compiled & self-tested OK"

# Precompile the native companion into the stage so installed launches
# never invoke csc at runtime (windows.ps1 -Stable prefers the staged DLL
# when its source stamp matches).
Write-Host "Precompiling native companion..."
$warmDir = Join-Path $stageAbs ".companion-cache"
New-Item -ItemType Directory -Path $warmDir -Force | Out-Null
$oldLocalAppData = $env:LOCALAPPDATA
$env:LOCALAPPDATA = $warmDir
try {
    & powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File (Join-Path $repoRoot "desktop\windows.ps1") -Stable -CheckOnly
    if ($LASTEXITCODE -ne 0) { throw "Native companion precompile failed (exit $LASTEXITCODE)." }
} finally {
    $env:LOCALAPPDATA = $oldLocalAppData
}
Copy-Item (Join-Path $warmDir "Quasnooze\QuasnoozeCompanion.dll") (Join-Path (Join-Path $stageAbs "desktop") "QuasnoozeCompanion.dll") -Force
Copy-Item (Join-Path $warmDir "Quasnooze\QuasnoozeCompanion.sha256") (Join-Path (Join-Path $stageAbs "desktop") "QuasnoozeCompanion.sha256") -Force
Remove-Item -LiteralPath $warmDir -Recurse -Force
Write-Host "Native companion precompiled into the stage."

# 5. Measure staged footprint
$stageFiles = Get-ChildItem -LiteralPath $stageAbs -Recurse -File
$stageBytes = ($stageFiles | Measure-Object -Property Length -Sum).Sum
Write-Host ("Staged files: {0}, size: {1:N2} MB" -f $stageFiles.Count, ($stageBytes / 1MB))

$installerPath = $null
$installerSizeBytes = 0
$installerSha256 = $null
$signed = $false

if (-not $SkipInstaller) {
    # Locate Inno Setup 6 (ISCC.exe)
    $isccCandidates = @(
        (Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
    $iscc = $isccCandidates | Select-Object -First 1
    if (-not $iscc) {
        throw "Inno Setup 6 (ISCC.exe) not found. Install via: choco install innosetup -y"
    }
    Write-Host "Using Inno Setup: $iscc"
    $issPath = Join-Path $repoRoot 'installer\windows\Quasnooze.iss'
    & $iscc "/DMyAppVersion=$appVersion" "/DStageDir=$stageAbs" "/DOutDir=$outAbs" $issPath
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup build failed (exit $LASTEXITCODE)." }

    $expectedExe = Join-Path $outAbs "Quasnooze-Setup-$appVersion-win-x64.exe"
    if (-not (Test-Path -LiteralPath $expectedExe)) { throw "Expected installer missing at $expectedExe" }
    $installerPath = $expectedExe

    # Optional Authenticode signing (#454): runs only when the maintainer has
    # configured the WINDOWS_SIGNING_PFX_BASE64 (+ optional _PASSWORD)
    # secrets. Without them the build stays bit-for-bit today's unsigned
    # Alpha. Signing happens BEFORE the size/hash/manifest below are
    # recorded, so SHA256SUMS.txt and build-manifest.json always describe
    # the exact bytes that ship.
    if (-not [string]::IsNullOrWhiteSpace($env:QUASNOOZE_SIGN_PFX_BASE64)) {
        $signtool = (Get-Command signtool.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
        if (-not $signtool) {
            $kits = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
            if (Test-Path -LiteralPath $kits) {
                $signtool = Get-ChildItem -LiteralPath $kits -Directory -ErrorAction SilentlyContinue |
                    Sort-Object Name -Descending |
                    ForEach-Object { Join-Path $_.FullName "x64\signtool.exe" } |
                    Where-Object { Test-Path -LiteralPath $_ } |
                    Select-Object -First 1
            }
        }
        if (-not $signtool) { throw "QUASNOOZE_SIGN_PFX_BASE64 is set but signtool.exe was not found (install the Windows SDK). Refusing to fall back to unsigned." }
        $pfxPath = Join-Path $outAbs ".quasnooze-signing.pfx"
        try {
            [IO.File]::WriteAllBytes($pfxPath, [Convert]::FromBase64String($env:QUASNOOZE_SIGN_PFX_BASE64))
            $signArgs = @('sign', '/fd', 'SHA256', '/f', $pfxPath, '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256')
            if (-not [string]::IsNullOrWhiteSpace($env:QUASNOOZE_SIGN_PFX_PASSWORD)) { $signArgs += @('/p', $env:QUASNOOZE_SIGN_PFX_PASSWORD) }
            $signArgs += $installerPath
            & $signtool @signArgs
            if ($LASTEXITCODE -ne 0) { throw "signtool failed (exit $LASTEXITCODE)." }
            $sig = Get-AuthenticodeSignature -LiteralPath $installerPath
            if ($sig.Status -ne 'Valid') { throw "Post-sign verification failed: $($sig.Status) - $($sig.StatusMessage)" }
            $signed = $true
            Write-Host "Installer Authenticode-signed: $($sig.SignerCertificate.Subject)"
        } finally {
            if (Test-Path -LiteralPath $pfxPath) { Remove-Item -LiteralPath $pfxPath -Force }
        }
    } else {
        Write-Host "No signing certificate configured (QUASNOOZE_SIGN_PFX_BASE64 unset); building unsigned Alpha installer."
    }

    $installerSizeBytes = (Get-Item -LiteralPath $installerPath).Length
    $installerSha256 = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()

    # Write SHA256SUMS.txt
    $sumsFile = Join-Path $outAbs 'SHA256SUMS.txt'
    $fileName = [IO.Path]::GetFileName($installerPath)
    Set-Content -LiteralPath $sumsFile -Value "$installerSha256  $fileName" -Encoding ascii
    Write-Host "Installer built: $installerPath ($([math]::Round($installerSizeBytes / 1MB, 2)) MB)"
    Write-Host "SHA-256: $installerSha256"
}

# 6. Write build manifest JSON
$manifest = [ordered]@{
    product = "Quasnooze"
    version = $appVersion
    appVersion = $appVersion
    gitCommitSha = $gitSha
    channel = "alpha"
    signed = $signed
    signingNote = if ($signed) { "Authenticode-signed (SHA-256, RFC 3161 timestamp); verify with Get-AuthenticodeSignature or against SHA256SUMS.txt." } else { "Unsigned development Alpha build; no publisher certificate configured." }
    builtAt = (Get-Date).ToUniversalTime().ToString("o")
    osVersion = [System.Environment]::OSVersion.VersionString
    bundledNodeVersion = $bundledNodeVersion.Trim()
    bundledNodeVerifiedFromOfficialSha = $downloadedNode
    stagedFileCount = $stageFiles.Count
    stagedSizeBytes = $stageBytes
    installerFile = if ($installerPath) { [IO.Path]::GetFileName($installerPath) } else { $null }
    installerSizeBytes = $installerSizeBytes
    installerSha256 = $installerSha256
    statuses = [ordered]@{
        build = "BUILD PASSED"
        installer = if ($installerPath) { "INSTALLER GENERATED" } else { "SKIPPED" }
    }
}
$manifestPath = Join-Path $outAbs 'build-manifest.json'
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding utf8
Write-Host "Manifest written: $manifestPath"

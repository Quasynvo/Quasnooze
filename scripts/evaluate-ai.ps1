# scripts/evaluate-ai.ps1 — One-command Windows launcher for Quasnooze Phase 6.7 AI Evaluation.
# Zero automatic model downloads; strictly local loopback Ollama + isolated temp workspaces.
#
# Examples:
#   .\scripts\evaluate-ai.ps1 -EvalMode model -Size quick
#   .\scripts\evaluate-ai.ps1 -EvalMode application -Size full -Model qwen3:4b
#   .\scripts\evaluate-ai.ps1 -CompareModes -Size standard
#   .\scripts\evaluate-ai.ps1 -EvalMode ui -Size quick
#   .\scripts\evaluate-ai.ps1 -ReportOnly
param(
  [ValidateSet("model", "application", "ui")]
  [string]$EvalMode = "application",
  [ValidateSet("quick", "standard", "full")]
  [string]$Size = "quick",
  [string]$Model = "qwen3:4b",
  [switch]$Acceptance,
  [switch]$CompareModes,
  [switch]$CompareInstalled,
  [switch]$ReportOnly,
  [switch]$Resume
)

$ErrorActionPreference = "Stop"

Write-Host "=== Quasnooze Phase 6.7 Local AI Evaluation ===" -ForegroundColor Cyan

if ($ReportOnly) {
  node scripts/evaluate-ai.js --report
  Write-Host "Report: reports\ai-eval-report.json" -ForegroundColor Green
  Write-Host "Dashboard: reports\ai-eval-dashboard.html" -ForegroundColor Green
  exit $LASTEXITCODE
}

# 1. Detect Ollama & list installed models (no automatic pulls!)
try {
  $ver = ollama --version 2>$null
  Write-Host "[OK] Ollama detected: $ver" -ForegroundColor Green
  $models = ollama list 2>$null
  Write-Host $models
  if ($models -match [regex]::Escape($Model)) {
    Write-Host "[OK] Target model '$Model' is installed." -ForegroundColor Green
  } else {
    Write-Host "[WARN] Model '$Model' not found locally. Install manually with: ollama pull $Model" -ForegroundColor Yellow
  }
} catch {
  Write-Host "[WARN] Ollama not detected — FULL_APPLICATION will run REAL_BACKEND_API + provider-boundary checks only." -ForegroundColor Yellow
}

# 2. Validate dataset & assertion registry before running
Write-Host "Validating evaluation dataset & 211 assertions..." -ForegroundColor Cyan
node scripts/evaluate-coverage.js | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node scripts/audit-assertions.js | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($Acceptance) {
  Write-Host "Running 30-scenario gold-standard acceptance suite..." -ForegroundColor Cyan
  node scripts/evaluate-acceptance.js --model $Model
  Write-Host "Acceptance Report: reports\acceptance-report.json" -ForegroundColor Green
  exit $LASTEXITCODE
}

# 3. Execute selected mode
$argsList = @("scripts/evaluate-ai.js", "--$Size")
if ($CompareModes) {
  $argsList += "--compare-modes"
} else {
  $argsList += @("--mode", $EvalMode)
}
if ($CompareInstalled) {
  $argsList += "--compare-installed"
} else {
  $argsList += @("--model", $Model)
}
if ($Resume) {
  $argsList += "--resume"
}

Write-Host "Running: node $($argsList -join ' ')" -ForegroundColor Cyan
& node @argsList
$code = $LASTEXITCODE

Write-Host "JSON Report : reports\ai-eval-report.json" -ForegroundColor Green
Write-Host "HTML Report : reports\ai-eval-dashboard.html" -ForegroundColor Green
exit $code

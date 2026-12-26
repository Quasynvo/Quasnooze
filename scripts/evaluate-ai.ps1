# scripts/evaluate-ai.ps1 — One-command Windows wrapper for Quasnooze Phase 6.5 AI Evaluation.
#
# Examples:
#   .\scripts\evaluate-ai.ps1 -EvalMode model -Size quick
#   .\scripts\evaluate-ai.ps1 -EvalMode application -Size full -Model qwen3:4b
#   .\scripts\evaluate-ai.ps1 -CompareModes -Size standard
#   .\scripts\evaluate-ai.ps1 -CompareInstalled -Size standard
#   .\scripts\evaluate-ai.ps1 -ReportOnly
param(
  [ValidateSet("model", "application", "ui")]
  [string]$EvalMode = "application",
  [ValidateSet("quick", "standard", "full")]
  [string]$Size = "quick",
  [string]$Model = "qwen3:4b",
  [switch]$CompareModes,
  [switch]$CompareInstalled,
  [switch]$ReportOnly,
  [switch]$Resume
)

$ErrorActionPreference = "Stop"

if ($ReportOnly) {
  node scripts/evaluate-ai.js --report
  exit $LASTEXITCODE
}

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

Write-Host "Running Quasnooze Phase 6.5 Evaluation: node $($argsList -join ' ')" -ForegroundColor Cyan
& node @argsList
exit $LASTEXITCODE

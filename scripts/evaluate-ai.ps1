# scripts/evaluate-ai.ps1 — One-command Windows wrapper for Quasnooze Phase 6 AI Evaluation.
#
# Examples:
#   .\scripts\evaluate-ai.ps1 -Mode quick
#   .\scripts\evaluate-ai.ps1 -Model qwen3:4b -Mode full
#   .\scripts\evaluate-ai.ps1 -CompareInstalled
#   .\scripts\evaluate-ai.ps1 -ReportOnly
param(
  [ValidateSet("quick", "standard", "full")]
  [string]$Mode = "quick",
  [string]$Model = "qwen3:4b",
  [switch]$CompareInstalled,
  [switch]$ReportOnly,
  [switch]$Resume
)

$ErrorActionPreference = "Stop"

if ($ReportOnly) {
  node scripts/evaluate-ai.js --report
  exit $LASTEXITCODE
}

$argsList = @("scripts/evaluate-ai.js", "--$Mode")
if ($CompareInstalled) {
  $argsList += "--compare-installed"
} else {
  $argsList += @("--model", $Model)
}
if ($Resume) {
  $argsList += "--resume"
}
$argsList += "--report"

Write-Host "Running Quasnooze Phase 6 AI Evaluation: node $($argsList -join ' ')" -ForegroundColor Cyan
& node @argsList
exit $LASTEXITCODE

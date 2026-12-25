param(
  [switch]$RealModel,
  [switch]$VoiceHardware,
  [string]$Out = "validation-report.json"
)

$ErrorActionPreference = "Stop"
Write-Host "=== Quasnooze Windows Product Validation ===" -ForegroundColor Cyan

$nodeArgs = @("scripts/validate-product.js", "--out", $Out)
if ($RealModel) { $nodeArgs += "--real-model" }
if ($VoiceHardware) { $nodeArgs += "--voice-hardware" }

& node @nodeArgs
$exitCode = $LASTEXITCODE

Write-Host "`nReport saved to: $Out" -ForegroundColor Green
exit $exitCode

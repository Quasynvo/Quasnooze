# Private Beta Tester Guide

Thank you for helping validate Quasnooze. Your goal is to test **real everyday workflows** honestly — confusing wording, slow steps, missing feedback, and edge cases are all valuable findings.

## Before you start
1. Follow [GETTING-STARTED.md](GETTING-STARTED.md) and confirm the installer checksum matches `SHA256SUMS.txt`.
2. **Never test file organization on irreplaceable personal folders.** Use the included disposable samples in `test-fixtures/beta-samples/` or the built-in **Guided Demo** (`[DEMO]` sandbox on `/beta.html`).
3. Leave **Local Product Metrics** disabled if you prefer, or opt in on `/beta.html` to capture local-only timing counts (zero conversation text is ever stored).

## Suggested 45-minute testing session
1. **First run & readiness (10 min):** Install, launch, complete Setup Guide, check `/beta.html` readiness indicators.
2. **Guided Demo (10 min):** Run all 8 `[DEMO]` steps on `/beta.html`, inspect the verification receipt, then click **Remove Demo Data** to verify clean removal.
3. **Structured scenarios (20 min):** Pick scenarios across all 5 categories in [TEST-SCENARIOS.md](TEST-SCENARIOS.md). Record pass/partial/fail notes as you go.
4. **Export feedback (5 min):** Save notes locally in **Beta & Feedback**, click **Preview redacted export**, confirm no private info appears, and share the downloaded JSON privately with the project team.

## Rules of honest reporting
- Report **what actually happened**, not what you think should happen.
- If a step requires Ollama and Ollama is not running, classify it as `ENVIRONMENT_BLOCKED` rather than inventing a pass or failure.
- Include reproduction steps, expected outcome, and actual outcome whenever possible.

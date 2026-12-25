# Historical State Fixtures (v0 Schema Compatibility)

No prior public `0.9.0` binary release tag exists in `Quasynvo/Quasnooze` git history.
Rather than inventing a fake historical release, these fixtures capture the documented
earlier JSON store schemas (e.g., `voice-calibration.json` v1, `memory.json`,
`tasks.json`, `reminders.json`, `onboarding.json`, `workflows.json`) so automated
tests and the Windows installer workflow can verify backward-compatible loading
and preservation honestly.

Genuine historical-release-to-current binary upgrade validation remains
`PENDING_NO_HISTORICAL_RELEASE` until an earlier immutable release artifact is
published and verified.

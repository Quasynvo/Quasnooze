## What & why

<!-- One short paragraph. What changed, why it matters, and `Closes #<issue>` if applicable. -->

Closes #

## Scope

<!-- List the files or areas you changed. Delete this section for a one-line docs fix. -->

-

## Verification

<!-- Paste the exact command and the result. The focused test from the issue is enough here;
     the full suite belongs in the final review. -->

```bash
node --test test/<area>.test.js
```

Result:

## What I did not verify

<!-- Be specific: no physical microphone, no Windows machine, no Ollama model, no browser
     screen reader, etc. Delete only if genuinely everything was verified. -->

-

## Guardrail check

<!-- Delete this whole section if the change does not touch tools, risk, approvals, storage,
     networking, authentication, or CI policy. -->

- [ ] This change does not widen the workspace sandbox, bypass an approval, or add a runtime dependency.
- [ ] If it touches `src/tools.js`, `src/risk.js`, `src/guard.js`, `src/store.js`, `src/mcp.js`, or a workflow, I explained how the existing guard still holds.
- [ ] I did not weaken CI, add an auto-approval, or grant a fork workflow a write token.

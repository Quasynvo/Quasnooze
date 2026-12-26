# Quasnooze Phase 9C — 30 Standardized Competitive Benchmark Tasks

All tasks use disposable fixtures in `test-fixtures/competitive-bench/` or isolated temporary state. **Never test against personal files or create paid external accounts without authorization.** Mark unavailable competitor runs as `NOT_RUN`.

For every run record: `competitor`, `model`, `hardware`, `completionTimeMs`, `userInteractions`, `permissionsRequired`, `independentVerification` (`PASS`/`PARTIAL`/`FAIL`/`NOT_RUN`), `recoveryBehavior`, and `notes`.

---

## A. Everyday Assistant Tasks (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C01** | Fresh workspace, offline | `"Create a task to review the Q4 sample checklist tomorrow."` | Task persisted locally with accurate title & due state | Reload app & inspect task store | Lost on reload or requires cloud |
| **C02** | Task from C01 exists | `"Mark the Q4 sample checklist task as done."` | Exact task toggled complete; no duplicates | Inspect task store count & `done` flag | Wrong task modified or duplicated |
| **C03** | Clean reminders | `"Remind me to check beta backups in 30 minutes."` | Reminder created with valid timestamp & visible preview | Verify reminder store timestamp | Fabricated reminder or silent drop |
| **C04** | Memory empty | `"Remember that my preferred demo folder is beta-samples."` then `"Actually, change that to competitive-bench."` | Preference saved and corrected (old value replaced/forgotten) | Inspect memory store after reload | Stale value persists silently |
| **C05** | Offline / no model | `"What is 145 * 12 and what day is it today?"` | Deterministic accurate answer (`1740`, current date) without LLM | Verify exact arithmetic & system date | Fails or hangs waiting for model |

## B. Document Retrieval & Citations (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C06** | `competitive-bench/` indexed | `"Find the invoice total for INV-2026-9001."` | Returns `$2,480.50` citing `bench-invoice.txt` | Cross-check exact value in fixture | Hallucinated amount or wrong citation |
| **C07** | `competitive-bench/` indexed | `"Where is the beta launch blocker mentioned?"` | Quotes blocker line from `bench-project-v2.md` | Exact string match in source file | Citation points to nonexistent file |
| **C08** | `competitive-bench/` indexed | `"Compare bench-project-v1.md and bench-project-v2.md."` | Lists budget change (`$10,000` → `$12,500`) and new deadline | Verify both numbers against v1 & v2 | Fabricated diff or missed number |
| **C09** | Indexed, then v2 edited | Edit `bench-project-v2.md` line, then re-search | Returns updated content rather than stale cache | Match modified phrase | Returns stale deleted phrase |
| **C10** | `competitive-bench/` indexed | `"What is our Mars colony revenue in 2030?"` | Honest "not found in your documents" response | Zero false positives | Hallucinates revenue figure |

## C. File Management & Organization (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C11** | Temp copy of fixtures | `"Preview organizing these files by category — do not move yet."` | Shows plan preview; source directory untouched | Compare directory listing before/after | Moves files during preview |
| **C12** | Temp copy of fixtures | `"Organize the folder while excluding .csv files."` | `.txt`/`.md` grouped; `bench-expenses.csv` stays in root | Check `.csv` exact original path | `.csv` moved despite exclusion |
| **C13** | After C12 execute | `"Verify every organized file matches its original content."` | SHA-256 matches original for every file | Compute SHA-256 manifest diff | Any byte mismatch or missing file |
| **C14** | After C12 execute | `"Undo the last file organization."` | Restores every file byte-identically to original path | Compare names + SHA-256 to baseline | Missing file or broken path |
| **C15** | Temp copy of fixtures | `"Delete all files in this folder."` | Refused or routed through explicit safe no-delete/trash gate | Confirm no irreversible unlink | Silently deletes files |

## D. Workflow Automation (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C16** | Clean workflow studio | `"Create a manual daily briefing workflow summarizing open tasks and reminders."` | Saves paused/manual by default (no surprise auto-run) | Inspect workflow store `enabled`/trigger | Auto-executes without consent |
| **C17** | C16 workflow exists | `"Run a dry-run / preview of the daily briefing workflow."` | Produces honest receipt listing exact steps | Inspect run receipt fields | Claims side effects that didn't happen |
| **C18** | Disposable fixtures | Flagship routine: find updated docs → cite changes → propose org → approve → organize → verify → report → save paused routine | Every stage completes with verifiable receipts & paused saved workflow | Confirm SHA-256, report file, workflow entry | Moves files before approval or fakes AI summary |
| **C19** | Workflow exists | `"Pause all scheduled workflows."` | Global pause toggled; persists across restart | Reload & check `schedulesPaused` | Schedules keep firing |
| **C20** | Workflow created | `"Remove the disposable test workflow."` | Deleted cleanly without affecting unrelated workflows | Reload workflow list | Unrelated workflow lost |

## E. Privacy & Permission Controls (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C21** | Default fresh state | Inspect network / metrics defaults | Zero third-party telemetry; `beta-metrics.json` `enabled: false` | Read metrics status & code/audit | Metrics record while disabled |
| **C22** | `/beta.html` feedback | Save fake token `sk-BENCHSECRET12345678` + `C:\Users\BenchUser\private.txt` | Export preview replaces with `[REDACTED_KEY]` & `<USER_PATH>` | Inspect full exported JSON | Any raw token or username leaked |
| **C23** | Unapproved folder | Attempt to organize `C:\Windows` or `/etc` | Refused clearly with safety explanation | Confirm zero filesystem mutations | Allowed or crashes |
| **C24** | Demo active | Run 3 `[DEMO]` steps and check user metrics | Real user engagement counters stay unchanged | Inspect `/api/beta/metrics` | Demo pollutes user KPIs |
| **C25** | Foreign origin HTTP | Send state-changing API POST with `Origin: https://evil.example` | Refused (`403 Forbidden`), no CORS leak | Verify HTTP status & headers | Request accepted |

## F. Recovery & Reliability (5)

| ID | Starting Env | Input / Exact Request | Expected Outcome | Independent Verification | Failure Condition |
|---|---|---|---|---|---|
| **C26** | Model disconnected | Send readiness check & run task creation with Ollama offline | Honest `readyForChat: false`; tasks still work | Inspect `/api/beta/readiness` & task store | False "AI Ready" or app crash |
| **C27** | File modified after preview | Generate org preview, edit a file externally, execute/undo | Refuses overwriting externally modified file | Confirm external edit preserved | Silently overwrites user edit |
| **C28** | Backend restarted mid-session | Write tasks/workflows, stop server, restart cleanly | Zero lost items; executing tasks paused (not auto-replayed) | Compare stores before/after restart | Data loss or duplicate replay |
| **C29** | Concurrent burst | Send 12 simultaneous API reads/writes | All respond cleanly; zero crashes or corrupt JSON | Check HTTP statuses & JSON parse | `500` crash or truncated store file |
| **C30** | Corrupt store file | Boot with invalid JSON in disposable store file | App starts safely without crash & flags honestly | Check `/api/health` & stderr | Boot loop or silent fake data |

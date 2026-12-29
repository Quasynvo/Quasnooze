Adds Quasnooze to *Productivity & Knowledge Management*.

Quasnooze is a local-first personal assistant. Conversations, memory,
reminders, schedules and settings are files on the machine running it, and
Ollama is the default reasoning provider; cloud models, browser speech and
chat channels are opt-in with separate boundaries. It is Node 22+ with **zero
runtime dependencies**, MIT licensed, and tested with 1,781 `node:test` cases.

The part that seemed relevant to this list: the local/tool boundary is
explicit rather than implied. Read-only shell commands run, anything else
requires approval in the interface, and a blocklist is enforced regardless
of approval — the model cannot talk its way past the gate. Called out in the
README rather than buried: local is not a synonym for encrypted, and plugins
are not OS-sandboxed.

Affiliation: I maintain Quasnooze.

Single entry, alphabetised after Orkas, following the entry format in
CONTRIBUTING.md. Happy to reword or move it.

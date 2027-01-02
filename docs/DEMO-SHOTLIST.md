# Demo recording shot list

The README would benefit from one real screen recording: **request → action
preview → approval → Verified result**. No such recording is published yet —
the current GIFs are scripted previews (`assets/quasnooze-showcase.gif` shows
voice-engine states; `assets/verify-demo.gif` renders scripted faults through
the real verifier). Record the sequence below on a real machine with the real
app, then add the recording to the *See it in action* section in `README.md`.

Timed execution sheet (captions, voiceover lines, export checklist):
[docs/submissions/demo-recording-script.md](submissions/demo-recording-script.md) (issue #497).

## Setup

- Fresh checkout or npm install; `quasnooze verify` passes first.
- A throwaway workspace folder (no personal files on screen).
- Ollama running locally with a small model pulled, **or** the deterministic
  demo path if a model is unavailable — but no mock/stub labelled as live.
- Screen capture at 720p or higher; hide notifications, paths with usernames,
  and any keys. Use fake content only (e.g. `packing.txt`).

## Shots (one continuous take, under 10 seconds if possible)

1. **Request** — type or say: "Save packing.txt with Passport, charger, tickets."
   Keep the request visible long enough to read.
2. **Preview** — the action preview appears: file path, content, and that it
   needs approval. Pause briefly so the classification is readable.
3. **Approval** — click **Approve** with the pointer (no spoken "yes"; a spoken
   yes must never approve a tool).
4. **Verified result** — the result is labelled **Verified** after read-back.
   End on that label; optionally show the file exists in the folder.

## Rules for the recording

- No cutting between request and result — one take, real timing.
- No personal data, real documents, or real names on screen.
- If a step fails, keep it in or re-record honestly; never fake a Verified.
- A second, optional clip may show `quasnooze verify` output in a terminal,
  captioned "fault-injection proof (scripted faults)", clearly separate from
  the live flow above.

## After recording

- Export as GIF under 2 MB (the repo keeps README animations below 2 MB) or
  link an MP4; save as `assets/demo-flow.gif`.
- Add the recording to the *See it in action* section in `README.md` and keep the scripted
  fault-injection proof clearly separate from the live flow.
- Alt text must say what actually happens on screen.

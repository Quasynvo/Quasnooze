# Your first contribution

This is the short path from “I would like to help” to a reviewed pull request.
It assumes no prior knowledge of Quasnooze and no AI model, API key, GPU or
Windows machine. Every command below was run from a clean checkout of the
repository on Node 22 before this page was published.

If a command fails on your machine, stop and open a Discussion with the exact
command and output. Do not work around a failure by adding a dependency or
weakening a check.

## 1. Choose an issue

Start with the [open `good first issue` queue](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Each issue states what to change, which files matter, one focused test command,
and what is deliberately out of scope.

Good signs:

- it has no assignee and no recent “I am working on this” comment;
- it says **no AI model required** and **no Windows required**;
- its verification command names one test file rather than “run everything”.

If an issue is labelled `up-for-grabs` but not `good first issue`, it is a
medium task with more design freedom. It is not a starter task. If an issue is
labelled `help wanted` with `difficulty/medium`, expect a larger change.

Do not open a new issue for a typo or a missing sentence. The documentation
issues already carry those exact scopes.

## 2. Claim it

Comment on the issue with one sentence:

> I would like to work on this. I will change `<file>` and verify with
> `<command>`.

That tells the next person the issue is taken without asking a maintainer to
assign it. You do not need to be assigned before you start. If you cannot
finish, comment again so someone else can pick it up.

## 3. Fork and clone

Fork the repository with the **Fork** button on GitHub, then clone **your fork**:

```bash
git clone https://github.com/<your-user>/Quasnooze.git
cd Quasnooze
git remote add upstream https://github.com/Quasynvo/Quasnooze.git
git fetch upstream
```

Keep `origin` pointing at your fork. `upstream` is read-only for you.

## 4. Create a branch

Branch from the current upstream `main`, not from an old local copy:

```bash
git switch -c docs/my-first-change upstream/main
```

Use a short name that describes the change: `docs/keyboard-shortcuts`,
`test/teach-rejections`, `fix/memory-source-label`. Do not reuse a branch name
for a second, unrelated change.

## 5. Minimum setup

For the tasks in the starter queue there is **no install step**. Quasnooze's
tests use the Node standard library, and the repository has no required runtime
dependencies. Check your Node version:

```bash
node --version
```

Node 22 or newer is required. If you use `nvm`, `nvm use 22` is enough.

The optional WhatsApp bridge is the one exception. It lives in
`optionalDependencies`; install it only if your issue explicitly touches
`src/channels/whatsapp.js`:

```bash
npm install
```

Do not commit `node_modules/`, `data/`, `.env`, or any key.

## 6. Run one focused test

Run the exact command in the issue before you change anything. It should pass
on a clean checkout. For example:

```bash
node --test test/docs.test.js
```

Other starter-level commands that work with no model and no install:

```bash
node --test test/fast-path.test.js
node --test test/indic-fast-path.test.js
node --test test/workflows.test.js
node --test test/desktop-http.test.js
node --test test/phase2-product.test.js
```

`node --test` runs the whole suite and takes much longer. Use it before you
open the pull request, not while you are editing one file.

On Windows, turn on **Developer Mode** before the full suite: several tests
create symlinks and Windows otherwise refuses. A focused test that does not
touch symlinks does not need it.

## 7. Make a docs-only change

Documentation is a real contribution here. A docs-only change is a good first
pull request because it needs no model, no API key, no microphone and often no
code.

1. Read the whole section you are editing, not just the sentence.
2. Check every command and file path you add against the checkout.
3. Do not claim a feature works if the code does not implement it. If you are
   unsure, say “not verified” in the pull request.
4. Run the documentation check:

```bash
node --test test/docs.test.js
```

5. Run `git diff --check` to catch trailing whitespace and conflict markers.

If your change adds an example command, run it. If it adds a link, click it. A
command that does not run is worse than an undocumented one.

## 8. Contribute without an AI model

Most of the repository does not need a model:

- `npm run demo` starts the whole panel against a **mock brain** with canned
  replies. It needs no Ollama, no cloud key and no download.
- The test suite sets `LLM_PROVIDER=mock` where a model would otherwise be
  called.
- The docs, frontend labels, workflow tests, memory scopes and palette tests in
  the starter queue run entirely offline.

Do **not** put a real key in `.env` just to reproduce a test. If an issue truly
needs a model, it will say which provider and model, and it will not be a
`good first issue` unless a mock path exists.

If you want to try a real local model later, follow
[the providers guide](PROVIDERS.md). That is a separate, optional step.

## 9. Open a pull request

Before pushing:

```bash
git diff --check
node --check <the JavaScript file you changed>
node --test <the focused test from your issue>
git status
```

Commit with a plain message:

```bash
git add <your files>
git commit -m "docs: add keyboard shortcut reference"
git push -u origin docs/my-first-change
```

Open the pull request against `Quasynvo/Quasnooze:main`. GitHub prints a compare
link after the push; you can also use the **Contribute → Open pull request**
button on your fork.

In the description:

- say what changed and why;
- write `Closes #<issue>` so the issue closes when the pull request merges;
- paste the exact test command and its result;
- list anything you did **not** verify, especially physical hardware;
- keep the pull request to one idea.

The repository's pull request template asks for only those details. Delete
sections that do not apply instead of writing “N/A” everywhere.

## 10. First-timer CI approval

Your first pull request will show **“awaiting approval”**. That is expected.
GitHub does not run workflows for a first-time contributor until a maintainer
approves them. Quasnooze keeps that gate because the test suite starts child
processes and boots a real local server.

You do not need to close and reopen the pull request, push an empty commit, or
ping repeatedly. A maintainer approves the run by hand and says so on the pull
request. After your first merged contribution, later runs normally start
automatically.

External pull requests never receive write tokens, and approval of a workflow is
not approval of the change. Both are separate decisions.

## 11. Review feedback

A review may ask for a smaller change, a test, or a clearer limitation. That is
normal. Push another commit to the same branch; do not open a second pull
request.

When you address a comment, reply with what you changed and the new test result.
If you disagree, explain the behaviour you observed. “It felt safer” is not a
threat model; point to the code path or the failing case.

If a review stalls, one polite comment after a few days is enough. The
repository's queue records a first-review target in
[`.github/roadmap.json`](../.github/roadmap.json) (`meta.reply_sla_hours`). Treat
that target as an aim, not a guarantee; maintainers review in their own time.

## Where to ask

- **Questions and setup help:** [GitHub Discussions](https://github.com/Quasynvo/Quasnooze/discussions)
- **A reproducible bug:** the bug issue template
- **A security problem:** the private security advisory link, never a public issue
- **The rules of the project:** [CONTRIBUTING.md](../CONTRIBUTING.md)

You do not need to star the repository, follow anyone, or post about the project
to contribute. A useful pull request is enough.

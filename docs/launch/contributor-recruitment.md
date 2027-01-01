# Contributor recruitment drafts

**Status: prepared, not published.** Nothing in this file posts, schedules or
messages anyone. A maintainer reviews each draft and adapts it to the current
rules of the place it is going. Do not post the same text unchanged in two
communities on the same day.

These drafts lead with the work, not with a request to star, follow or share.
They make no mentoring promise, no response-time guarantee and no claim about
how many people will be accepted. The repository's first-review target is
recorded in [`.github/roadmap.json`](../../.github/roadmap.json); if that target
changes, change these drafts rather than inventing a new one.

## Links to use

- Starter queue: <https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22>
- Help wanted: <https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22>
- First-contribution guide: <https://github.com/Quasynvo/Quasnooze/blob/main/docs/FIRST-CONTRIBUTION.md>
- Discussions: <https://github.com/Quasynvo/Quasnooze/discussions>
- Contributing rules: <https://github.com/Quasynvo/Quasnooze/blob/main/CONTRIBUTING.md>

Do not link a specific issue until it exists and its scope has been reviewed.
Query links stay correct as the queue changes.

---

## GitHub Discussion — “A small, specific starter queue (no model required)”

**Category:** Ideas or Q&A. **Title:** Start here if you want to contribute

```markdown
I have been tightening the contributor path on Quasnooze instead of adding
more labels.

The starter queue is small on purpose:
https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22

Most of those issues need no AI model, no API key, no GPU, no Windows machine
and no microphone. A few are documentation-only. Each one states:

- what changes and why a user would notice;
- the exact files and functions;
- one focused test command that works on a clean checkout;
- what is deliberately out of scope;
- how to claim it.

The full path — claim, fork, branch, run one test, open a PR, first-timer CI
approval — is here:
https://github.com/Quasynvo/Quasnooze/blob/main/docs/FIRST-CONTRIBUTION.md

Built-in tests need no install. `node --test test/docs.test.js` is a real first
command, and `npm run demo` runs the panel against a canned brain.

If you are not sure where to start, reply with the language or area you are
comfortable with (docs, browser JavaScript, tests, Windows). I will point you
at the closest issue. Claiming an issue is a one-line comment; you do not need
to wait for an assignment.

No star, follow or boost is required to contribute.
```

## LinkedIn — “The smallest useful contribution is a verified one”

```text
Most open-source “good first issue” lists are long, vague, and stale. I am
trying the opposite on Quasnooze: a small starter queue where every item names
the file, one focused test, the user impact, and the parts that are out of
scope.

The constraint that makes this work is boring: the built-in tests have zero
required runtime dependencies. A new contributor can clone the repo and run

    node --test test/docs.test.js

without installing a model, an API key, a GPU or a Windows desktop. Several
issues are documentation-only; others are browser accessibility, workflow
regression tests, or a memory-provenance label.

I am not promising mentorship or a response time. I am promising that the
issue will say what “done” means and that a focused test will tell you whether
you got there.

Starter queue: https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22
First contribution: https://github.com/Quasynvo/Quasnooze/blob/main/docs/FIRST-CONTRIBUTION.md

If you have ten minutes, read one issue and tell me whether the scope is
actually clear. That feedback is as useful as a pull request.
```

## DEV — “How I made the first contribution not require the whole product”

**Tags:** opensource, javascript, beginners, testing

```markdown
A first contribution should not require installing the product, configuring a
model, or owning the platform it runs on. On Quasnooze, that meant changing the
on-ramp before writing more “good first issue” labels.

## The old path

The repository already had a contributor queue and a test suite with no
required runtime dependencies. The gap was between those facts and what a
newcomer saw: a large README, a long issue list, and no single page that said
“run this one command first.”

## The new path

The first-contribution guide has one job: get someone from “I want to help” to a
reviewed pull request without a model or a Windows machine. It covers claiming,
forking, branching, the no-install test path, docs-only changes, the PR, the
first-timer CI approval, and review feedback.

The starter issues follow the same rule. Each names:

1. the user-visible reason;
2. current vs expected behaviour;
3. files and functions;
4. required knowledge;
5. a realistic effort range;
6. setup, including whether a model, Windows, a microphone or an API key is
   needed;
7. hints that do not give away the implementation;
8. one exact focused test command;
9. an acceptance checklist;
10. exclusions and claiming instructions.

## Why “one focused test” matters

“Run the full suite” is not a first step. It is a wall. A focused command such
as

    node --test test/workflows.test.js

gives a new contributor a tight loop and gives a reviewer a reproducible claim.
The full suite still runs before review, but it is not the entry fee.

## What I am not doing

- No auto-assigning strangers.
- No auto-approving external workflows.
- No weakening CI to make a first PR look green.
- No promise of mentoring or a response time.
- No “star this repo to join” gate.

The queue is deliberately small. A shorter list of specific, verified tasks is
more useful than a long list of plausible ones.

If you maintain a project with the same problem, the reusable part is not the
guide. It is the rule that every starter issue must name one command that
proves the change.
```

## Community intro — local developer meetup or Discord

```text
I maintain Quasnooze, a local-first AI assistant that verifies its own actions.
I am looking for a few people who want a small, well-scoped first contribution,
not a giant onboarding call.

Most starter issues need no model and no API key: documentation examples,
browser accessibility labels, and regression tests. The repo has no required
runtime dependencies, so the built-in tests run on a clean Node 22 checkout
without an install. Each issue names one focused test command and what is out
of scope.

Queue: https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22
Guide: https://github.com/Quasynvo/Quasnooze/blob/main/docs/FIRST-CONTRIBUTION.md

If you try one, tell me where the instructions stopped making sense. A precise
complaint about the guide is a contribution too.
```

## Short social post

```text
Small, specific open-source tasks — no model, GPU, API key or Windows machine
required. Every starter issue names one focused test and what is out of scope.
No star/follow required.

https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22
```

## What not to say

- Do not say “mentorship available” unless a maintainer has agreed to it.
- Do not say “responds within X hours” as a promise.
- Do not say “beginner-friendly” about an issue that needs a physical
  microphone, a Windows desktop, a cloud key or a large design decision.
- Do not ask for stars, follows, reposts or “engagement” as a condition of
  contributing.
- Do not post a specific issue link before the issue exists and its scope has
  been reviewed.

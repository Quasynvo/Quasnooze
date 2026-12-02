# Consent-based coding worktrees

Coding worktrees are **off by default**. This feature creates a Git branch and
linked worktree only after an explicit, separate human approval. It does not
merge, delete, install dependencies, start a server, run tests or execute repo
hooks. A linked worktree is **not an OS sandbox**: shell commands, Git's shared
metadata, network access, plugins and test scripts can reach the host and the
original repository. Never use this as a security boundary for untrusted code.

## Enable and prepare

1. Set `QUASNOOZE_CODING_MODE=on` and configure `QUASNOOZE_WORKSPACE` to contain
   the repository. Restart Quasnooze. Coding mode is separate from `/plan` and
   its design approval.
2. Explicitly add `.quasnooze-worktrees/` to that repository's
   `.git/info/exclude` or `.gitignore`. Quasnooze will not change ignore files.
3. In the desired interactive session, send `/coding prepare <path-to-repo>`.
   The path may identify a directory inside the repository, but both the real
   Git root and generated destination must be within an allowed workspace.
4. Review the original checkout's dirty/untracked paths, existing worktrees,
   generated branch/destination, and pinned HEAD. Approve the separate creation
   prompt. No branch or worktree is created if you decline. A changed repo
   between inspection and creation requires a fresh review and approval.
5. Subsequent file tools in that session are scoped to the created worktree;
   each dangerous tool action requires its own approval even if automatic
   approval was enabled. Existing risk screens and unattended refusal still
   apply. Shell starts in the worktree by default, but it is not confined there.
   Worktree `.git` metadata is not available to file tools. Global-journal
   `undo_last` and tracker tools are unavailable in coding mode because their
   storage can refer to another checkout. Other in-process plugins and external
   tools are not sandboxed.
6. `/coding off` releases the session binding, **without deleting anything**.
   Bindings are in memory only and do not survive restart. Worktrees, changes,
   and branches remain for owner inspection; the original checkout's dirty and
   untracked data are not copied, cleaned, committed, or overwritten.

## Safety checks and recovery

Git is invoked with fixed argument arrays and bounded execution. The executable
is searched only in absolute PATH directories outside configured workspaces (and,
on POSIX, not writable by group/others); Git must be installed there. Global and
system Git config, inherited `GIT_*` environment settings, prompts, lazy fetching, filesystem
monitor commands and Git hooks are suppressed for these operations. Active
repository hooks, local config includes, external filters, custom hooks or
attributes, partial clones, object alternates, unsupported worktree configuration,
submodules, linked Git roots,
symlinked repository/worktree paths or key Git metadata, and missing Git cause refusal. The worktree directory
must already be ignored; symlinked or occupied destinations are refused. Dirty
status, current HEAD and the existing worktree list are rechecked at approval.
Generated names cannot be supplied by a model. Large inspections fail closed.

The checkout contains committed files at the pinned SHA, not unsaved changes
from the original checkout. Concurrent processes can modify files or shared Git
metadata between checks; do not run this feature in an untrusted or concurrently
modified repository. No linked-worktree mechanism can prevent an approved shell
command from touching the original checkout or host.

If an operation is cancelled or fails after Git starts, Quasnooze deliberately
makes **no automatic cleanup attempt**: a branch, directory or Git worktree
record may remain. Inspect `git status`, `git worktree list` and the named
branch yourself. Review any unsaved data before deciding how to recover; merging,
removing a worktree, deleting a branch or running shell commands are separate
owner decisions and must never be implied by creation approval.

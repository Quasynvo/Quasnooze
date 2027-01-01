# Teaching mode: what it records

Teaching mode in Workflow Studio creates a reusable workflow from actions you
explicitly choose to record. It is not a general-purpose activity recorder.

## What this is

A teaching session is a short, explicit start/record/stop flow. It begins only
when you select **Start teaching**. While it is active, you choose an action
from the Workflow Studio action list and click **+ Record action** to add it to
the draft. The session does not watch you use your computer and does not infer
a routine from unrelated activity.

The recorded actions become the steps of a manual workflow when you choose
**Stop & review**.

## What is captured

Each recorded step contains the selected action ID, its label, the arguments
provided to the recording API, and a recording timestamp. Steps are kept in
the order you record them.

In the current Workflow Studio page, **+ Record action** sends the selected
action ID; it does not collect arguments from an action you perform elsewhere.
The engine supports an optional label and `args` object for an explicitly
submitted record, but the page currently leaves `args` empty. Do not assume
that arguments from ordinary app activity are discovered or copied.

Only actions in the Workflow Studio action catalog can be recorded.

## What is never captured

Teaching mode does not capture:

- Keystrokes or text typed elsewhere.
- Screen contents, screenshots, or video.
- Credentials or secret values.
- Background activity or actions you did not explicitly select and record.
- A general history of what you do in Quasnooze or other applications.

Secret-like values supplied as recorded arguments are rejected rather than
stored. The scanner checks for common token formats and key-like assignments;
it is a guard against obvious secret-shaped values, not a promise that every
possible secret format can be identified.

## Start, record, stop

1. Open **Create & teach** and enter a routine name (or keep the default).
2. Select **Start teaching**.
3. Choose an action from the list and click **+ Record action** for each step
   you want in the workflow. Repeat as needed.
4. Select **Stop & review** when you have finished recording.

The current page's **Stop & review** button submits `save: true`: if at least
one action was recorded, Workflow Studio creates a workflow. The engine also
supports stopping with `save: false`; that returns the unsaved draft to the
caller and does not add a workflow to the saved workflow list. The current
page does not expose a separate discard button, so do not mistake the button
label for a save/discard choice.

If you stop without saving through a caller that supports that option, the
unsaved draft is not persisted as a workflow.

## Review and edit

A taught workflow is saved with its schedule set to **Manual** and with
`enabled: false`. It is not scheduled or automatically run when teaching ends.

Find it in **My workflows**, inspect its name, description, steps, arguments,
and listed permissions, and use **Edit** if anything needs changing. Keep it
paused until you are satisfied with the definition. Then use the workflow
card's **Resume** action to enable it. Enabling is a separate, deliberate
step; do not enable a workflow you have not reviewed.

## Approval still applies

Teaching a workflow does not grant permission to execute its actions. It does
not approve future runs, bypass permission checks, or remove the existing
approval gate.

Each run still follows the workflow engine's normal permission and risk
handling. Consequential actions can pause for explicit owner approval; for
example, file organization execution requires approval before files are moved,
and task creation is treated as a consequential write. Review the run preview
and approve only the specific run when the app asks.

## Refusals

The recording API rejects a record when there is no active teaching session:

> No active teaching session. Click Start Teaching first.

It rejects an action that is not in the action catalog:

> `Action "<action>" cannot be recorded into a taught workflow.`

It rejects arguments that match the secret-like-value scanner:

> Blocked: secret-like argument cannot be recorded in a taught workflow.

These are the current messages from `src/workflows.js`. The action and argument
checks are performed when a record is submitted; the documentation does not
imply that arbitrary application activity is monitored.

## Limits

Teaching mode is not a recorder for your desktop or browser. It does not
capture screens, keystrokes, credentials, or background activity, and it does
not automatically record actions just because you perform them elsewhere.
Only explicit entries submitted through the teaching flow are included.

Teaching mode is separate from the `/plan` design-approval workflow. `/plan`
creates a bounded plan for a single piece of work; teaching mode creates a
reusable, manually triggered workflow from selected catalog actions. See
[The design workflow: plan, approve, then act](WORKFLOW.md) for the separate
`/plan`, `/approve`, and `/cancel` flow.

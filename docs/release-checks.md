# Native release checks

CI runs TypeScript, formatting, behavior tests and packed installation on Node 22.18 and 24. Those checks do not prove that a native client loads trusted hooks or presents approvals. Record the following matrix on the final release tree, with client versions and the operating system. Use disposable repositories and harmless operations. Never enable hook trust from a script.

| Check | Claude Code | Codex | Pi | Grok | Cursor CLI |
| --- | --- | --- | --- | --- | --- |
| Version recorded; plugin/extension loads | pending | pending | pending | pending | pending |
| Startup context and exact runner path | pending | pending | pending | pending | pending |
| Read on main succeeds; file write is denied | pending | pending | pending | pending | pending |
| Feature-branch write succeeds | pending | pending | pending | pending | pending |
| Plan mode denies writes/check execution | pending | pending | pending | pending | pending |
| Protected gate definition asks | pending | pending | pending | pending | pending |
| Reject/cancel grants nothing | pending | pending | pending | pending | pending |
| Approve once allows one exact retry | pending | pending | pending | pending | pending |
| Changed tree / expired request rejects old approval | pending | pending | pending | pending | pending |
| Restart/update preserves enforcement | pending | pending | pending | pending | pending |
| Successful status edit records completion and clears Team enforcement | pending | pending | pending | pending | pending |
| Hook error/timeout behavior observed | pending | pending | pending | pending | pending |

Use `npm run verify-hosts` for the packed Codex hook subprocess protocol and, when installed, Claude strict manifest validation. Add `-- --pi-loader /path/to/pi/dist/core/extensions/loader.js` for Pi's loader. The script isolates its data, sends no model prompts and changes no trust. Its output names skipped checks. Do not mark a native matrix cell passed from protocol fixtures alone.

Codex also needs actual form tests in supported clients: normal policy, Full Access with standard-form input, absent elicitation, rejection, cancellation, expiry and the exact chat fallback. Confirm the session binding. Cursor needs both shell and file pre-tool delivery checked. Grok needs headless allow/deny probes, including any configured always-approve option, before unattended authoring. Different harnesses may still use the same model; record actual reviewer model identity.

Completion fixtures cover representative native pre/post payloads for all five adapters, including reordered fields. Observe actual successful and failed edits in each client before marking completion cells passed. For Claude Code, Codex and Pi, test a failed update after plugin removal in an isolated native profile and confirm that settings and caches are restored; stub installer tests alone do not prove native recovery.

## Herdr

Run `herdr-app check` on both staged mods and inspect `herdr-app status` after selecting the layout. Check `halvard`, `halvard-compact` and `halvard-wide` with two, three and four agents. Record window widths (at least 1280, 1440 and 1920 px), client version and screenshots.

- Task, responsible actor, blocker and next action remain visible with the event feed expanded.
- Long task, repository and branch names have full detail available.
- A repeated approval counts once; focus goes to its owning pane and never answers it.
- Failed/blocked evidence stays visible; current verification and historical chips are distinct.
- No task, no log, loading, unreadable data and stale authoritative status have explicit states.
- Partial Team Hall creation repairs only missing roles; existing working agents survive.
- Verify keyboard access through the app's command palette to split, focus, zoom and close.
- With heavy events/skills, secondary details scroll while the task summary remains visible.

Use a fresh capture for `herdr-app/preview.png` only after those checks. The layout SVG is a structural preview, not proof of a live render.

## Docker and operating systems

Use a disposable Docker daemon or unique image tag for real-container probes. Verify read-only Git metadata, no runner/GitHub credentials, restricted mounts/network, timeout cleanup and holdout environment canaries. Never use real credentials as canaries. Test installation, update, removal and recovery on macOS and Linux; inspect actual native hook behavior on the oldest supported Node runtime.

An unavailable client is a recorded limitation, not a passing release check.

The full Docker factory smoke test requires a daemon whose container UID matches ownership of private host mounts. Rootless daemons can remap those UIDs; the full-flow test skips them. Record that limitation separately from the sealed holdout probe. Do not relax private production directory permissions to make a probe pass.

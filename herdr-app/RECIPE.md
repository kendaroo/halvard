# Halvard workflow-first layout

A warm amber workspace for protected agent work. The Watchtower shows the current task, responsible actor, blocker and next action before activity totals. The guardian, Saga and Runes remain as expandable narrative details.

![Structural layout preview](layouts/halvard.svg)

`preview.png` is the earlier live capture. It is retained as historical visual evidence; it does not show this revision. Replace it only with a new native Herdr capture after the [release checks](../docs/release-checks.md). The SVG is a structural diagram, not a screenshot.

## Layouts

- `halvard`: 200 px resizable sidebar, terminal work area and 352 px Watchtower.
- `halvard-compact`: 160 px sidebar and 280 px Watchtower for laptop windows.
- `halvard-wide`: 248 px sidebar and 400 px Watchtower for wide displays.

All use the existing tab/pane layout API, 32 px pane headers, 42 px tabs and 28 px status bar. Files/Changes remains a hidden 368 px stack. Select a named layout with `herdr-app do layout.switch --name <name>`; there is no unverified automatic window-size API. Test actual constraints and keyboard navigation in the app.

## Watchtower

The task card and operational card remain outside the scrolling details area, including while Saga events expand. Task titles expand on click and expose complete title/path/next-step text. Expanded titles have a 96 px scrolling cap to leave room for the operational card. Pane program names also expose their complete text in tooltips. Team Hall, Saga, Skills/Runes, Today’s totals and the guardian live below. Secondary groups start collapsed.

Session events name the trusted installed Halvard runner. For the focused repository the mod invokes `node <runner> status --json` on refresh, without a model or writes. Calls never overlap; same-repository/branch bursts are coalesced for five seconds, with a ten-second periodic refresh and a manual Refresh workflow action. A focus change during a running call queues the latest repository/branch. It checks repository and branch identity before accepting a response. The operational card shows check time, actor, blocker, next action, and gate/review freshness. Results older than 30 seconds are unavailable only for the repository/branch they belong to; a previous branch’s stale result never labels the new branch unavailable. Old installations without a runner field fall back to explicitly labeled historical events until updated and restarted. Read errors are visible, not silently treated as an empty successful workflow.

The log remains under `${HALVARD_DATA:-~/.halvard}/logs/<repo>/`, with `.repo` deciding ownership and a per-task event file. The mod follows root and task folders, parses appended complete lines, and publishes historical branch/chat verdicts in `halvard.status`. `halvard.repos` identifies each pane’s actual repository. Shared data-only validation and approval lifecycle modules are copied verbatim from `core/config/contracts.js` and `core/shared/requests.js`; parity tests prevent drift. The task card rereads a cached older task too, rather than assuming only the newest file can change.

Pending approvals are distinct request lifecycles, with original expiry and supersession. “Focus responsible pane” routes to the request’s session/terminal when available, or a blocked/identified actor pane. It never approves. Full request identities and exact operations stay in the harness approval surface; shortened log IDs cannot authorize anything.

## Headers and Team Hall

Headers prioritize role/harness and “Needs you” before branch and compact historical `Last G/R` evidence. Full branch and evidence text is in tooltips. Role explanations retain Jarl, Smith, Skald and Seer. Split, zoom and close remain available on hover and through Herdr’s native command palette; verify keyboard access in the actual app.

“Open / repair Team Hall” creates lead/developer/reviewer and optional investigator panes. Existing working panes are preserved; missing roles are added to the existing hall. Concurrent open requests share one attempt per repository, and each created role is saved immediately so partial failures remain repairable. Conflicting saved harness assignments are reported for human resolution. Creation/focus waits use the existing `tab.new`, `terminal.open` and `pane.focus` APIs. The header roles use `halvard.roles`; no guessed agent IDs or automatic approvals are introduced.

## Installation and verification

`sh scripts/install-herdr.sh` stages the complete layouts/theme/mods, runs both native checks before installation when Herdr is available, then uses core’s installation transaction. A conflict requires `--force`; links and non-file obstructions are refused. Reported replacement failures roll back, preserving backups if rollback itself fails. `--remove` deletes only unchanged installed files.

Node 22.18+ is required. The npm package deliberately omits the Herdr asset tree and this installer; run it from a clone. The mods use only the rendering, shared state, file reading, folder watching, execution and pane commands already used in the previous layout. Native rendering, narrow windows, four-agent layouts and current screenshots remain release checks that cannot be inferred from JSON or a mocked test.

# Halvard

A dark, warm-amber window for working with coding agents under the Halvard workflow. Spaces and agents sit on the left, tabs and framed terminal panes in the middle, and a watchtower panel on the right narrates the focused repository's Halvard run log: a mascot whose face follows the guard, today's scoreboard, the skills loaded on the task, a card for the branch's task and a folding feed of events. Every pane wears a header with its team role, its agent status and its branch's latest gate and review. A button on the watchtower opens a "hall" tab with one pane per harness of the repository's team.

![Halvard](preview.png)

## What you see

Left to right. A 248px sidebar on `chrome` (`#121418`): a 46px brand block (shipped `workspace-chrome`, draggable), the shipped `spaces` and `agents` lists sharing the height equally (each at least 90px), and a 69px footer (`workspace-chrome` with `footer: true`). A 1px `border` (`#2a2e36`) divider follows.

The work column: a 42px tab bar (shipped `tabs`, draggable), a body with 8px padding and 8px gaps, and a 28px status bar (shipped `workspace-status`). The body holds the active tab's panes, each with a 10px radius, a 1px border that turns `accent` (`#d4a84b`) on focus, and an always-shown 32px header. A hidden 368px files/changes panel (shipped `files` and `changes`, stacked) sits to their right, and the 340px watchtower on `surface` (`#1a1d23`) with a 10px radius and a 1px border closes the row (280px to 640px).

The watchtower, top to bottom, with 14px padding and 14px gaps:

- A mascot: a four-line ASCII face in JetBrains Mono 13px on a `raised` (`#242830`) tile, beside "Halvard keeps watch" (14px semibold), its mood line (12px, in the mood's color) and "repository · task" (11.5px, dim). Calm is `^ ^` with a smile in `done` green (`#8fa86a`); watchful is `- o` with a flat mouth in amber; alarmed is `O O` with `!!!` in `blocked` red (`#d0603f`), pulsing its opacity from 0.45 to 1 every 900ms.
- TODAY: eight tiles in two rows of four, each a 16px semibold number over a 10.5px dim label: blocked, asked, granted, streak, then gates held, gates fell, 1st-round pass, re-reviews.
- RUNES CAST ON THIS SAGA (or RUNES CAST TODAY when the branch has no task file): one tile per skill, two to a row, its count over its name without the `halvard-` prefix, most loaded first; a muted line when none.
- THIS SAGA: a card with the task's title (13px semibold, two lines at most), "branch · status", chips for the latest gate ("gate held 13:22") and review ("review r2 passed"), or dim "no gate yet" and "no review yet", and "next: …" from the task's Next step.
- THE SAGA: a folded block showing the event count ("16 events", or "last 20 events") and the newest line under its day; opened, every line under Today, Yesterday or "Thu 12 Nov" headers. Each line is a 40px mono time, a 46px colored tag (ENTER, BLOCK, ASK, WORD, GATE, SKALD, RUNE, SAGA, HAND, DONE) and the text, clipped to two lines.
- "Summon the hall": a full-width amber button, shown only when the repository's `.halvard.json` holds a valid team.

A pane header, left to right: the role chip when the summon opened the pane (JARL for lead, SMITH for dev, SKALD for reviewer, in amber), the program's icon and name, the branch (dim, truncated), the latest gate and review of the chat running in the pane: "gate held 13:22" or "gate fell 13:22" (a date such as "12 Nov" for an earlier day) and "review passed r2" or "review blocked r1" chips, and the agent's status. Chips are 18px high, 10.5px semibold, in their color over the same color at 15% alpha.

The theme `halvard` sets the terminal palette: background `#15181d`, foreground `#ddd5c3`, cursor `#d4a84b`, selection `#3a3426`, and a muted earth-tone ANSI set (red `#d0603f`, green `#8fa86a`, yellow `#d4a84b`, blue `#6b8fb3`, magenta `#a98bb8`, cyan `#6fa8a0`).

## How it behaves

Agent statuses in a pane header: working shows a spinning 12px spinner in `working` blue (`#6b8fb3`, one turn per 900ms); blocked shows a red "Needs you" chip; done shows a 7px green dot; idle shows nothing.

Hovering a header reveals four 14px buttons: split right, split down, zoom (unzoom when zoomed) and close, running `pane.split`, `pane.zoom` and `pane.close` on that pane. A click elsewhere on the header focuses the pane.

The watchtower follows focus. When a terminal in another repository takes focus, the panel switches to that repository's log; until the switch finishes it shows no task card and no summon button, so it never pairs one repository's task with another. A mod pane keeps the last repository. Outside a Git repository it says "Focus a terminal inside a Git repository to watch its Halvard run log."; for a space on another machine it says the run log is this computer's; for a repository with no log yet it shows "No run log yet for this repository."

The watchtower shows only for a repository that uses Halvard, one with a `.halvard.json` or a run log. When focus moves to a terminal outside one, or to a space on another machine, it hides its block with `layout.hide {id: "watchtower"}`, and `layout.show` brings it back when focus returns to one. Hidden, its timers keep running, so it notices within two seconds. It acts only when that changes, so a panel shown or hidden by hand stays so until the next change, and it decides nothing while a folder's repository is still being looked up.

The mood is alarmed while a problem from the last 10 minutes is unsettled: a failed gate or blocked review until a later pass of the same kind on its task (or, without a task, its branch), or a denial until its session logs another event; the mascot's line then names the newest such problem and counts the rest. Settled problems stay in the feed and the tallies. It is watchful while an approval request from the last 10 minutes has no outcome; calm otherwise. The scoreboard counts today; the streak counts consecutive passing gates.

New events appear within a few seconds of Halvard writing them. Clicking the closed saga opens it in place of the task card; clicking its header folds it again. Hovering a saga line shows its full text; hovering the task card shows its next step, or its title when it has none.

"Summon the hall" opens a tab named `hall` in the repository: the lead's harness on the left, the dev's to its right and the reviewer's under the dev. Each pane runs `env HALVARD_ROLE=<role> <harness>` (Codex as `codex --no-daemon`: its shared background server runs hooks in the environment of the terminal that started it), so Halvard knows the pane's role when one harness fills two roles; Halvard logs that role with the pane's `HC_TERMINAL_ID` when the session starts, and `halvard team panes` reads the map back for `halvard-team`, which drives the panes with `herdr-core` because the app sets no `HERDR_ENV`. When the lead pane of an earlier hall is still open in the repository, the button focuses it instead. While it runs the button reads "Summoning the hall…" and ignores clicks. If Herdr does not open every pane, a red line under the button names each missing role and its command, such as "the reviewer (codex)".

## Built from

`layouts/halvard.json`: a root `row` with `theme: "halvard"`, `titlebar: "none"`, traffic lights at `[12, 16]`, `terminal_padding: [14, 12]` and a 1px `border` divider. Its children are the `sidebar` column (blocks `brand`, `sidebar-lists` with `spaces` and `agents`, `sidebar-footer`) and the `work` column (blocks `tabs`, `work-body`, `status`). `work-body` is a row of `main` (content `tab: "active"`, pane gap 8, radius 10, `lone: true`, header `{ content: { mod: "halvard-session" }, height: 32, position: "top", reveal: "always" }`), the hidden `panel` column with a `stack` of `files` and `changes`, and the `watchtower` block with content `{ mod: "halvard-watch" }`. `layouts/halvard.svg` is the layout picker's preview.

`mods/halvard-watch` (`mod.json`: `place: "none"`): `main.js` draws the panel; `log.js` parses and summarizes the run log; `task.js` finds the branch's task file; `summon.js` reads the team and opens the hall; `rules.js` holds Halvard's rules for a valid team and task metadata. `log.js` and `rules.js` import nothing from Herdr, so `tests/herdr-app.test.ts` runs them under Node and checks the team rules against the engine's. It uses `exec`, `focused`, `nextCommand`, `panes`, `readTextFile`, `run`, `setShared`, `shared`, `spaces`, `theme` and `watchFolder` from `herdr`, and `readdir` from `fs/promises`. It runs `sh` (to read `$HALVARD_DATA` and to resolve a folder's repository with `git rev-parse --show-toplevel` and `pwd -P`) and `ls -t` (to order task files). Commands: `tab.new`, `pane.focus`, `terminal.open`, `layout.show` and `layout.hide`. It takes one command of its own, `halvard-watch.summon`, which `halvard team summon` sends with `herdr-app do`. A mod command carries no arguments, so the command leaves `{ task, at }` in `summon.json` in the focused repository's log folder; the watchtower summons the hall with `task` as the lead's first message (`tab.new`'s `task`), ignores a request older than a minute and takes each request once.

The team and task rules are Halvard's own: a team is valid when `src/project/config.ts` accepts it, and a task file names a branch only when its metadata passes `src/workflow/tasks.ts`.

The run log is Halvard's: `${HALVARD_DATA:-~/.halvard}/logs/<repo>/events.jsonl` and `<repo>/<task>/events.jsonl`, one JSON object per line with `at`, `kind`, `harness`, `branch`, `task` and the kind's fields. A `.repo` file in each folder names the repository's real path, which decides the folder when two repositories share a name. Task files live in the repository's `workflow.taskDirectory` from `.halvard.json` (default `docs/tasks`), each with a `<!-- halvard {...,"branch":"..."} -->` line; the newest file naming the branch wins. The team is `.halvard.json`'s `team` (`lead`, `dev`, `reviewer`, each `claude` or `codex`, with the reviewer never the dev).

`mods/halvard-session` (`mod.json`: `place: "none"`): the pane header. It reads props `{ pane, terminal }`, uses `panes`, `props`, `run`, `shared` and `theme`, and draws the shipped icons `mods/pane/split-right.svg`, `split-down.svg`, `zoom.svg`, `unzoom.svg`, `close.svg` and `mods/workspace-chrome/spinner.svg`.

The mods talk through shared state, so only the watchtower reads the log: `halvard.status` maps each repository root to `{ branches, terminals }`: `branches` holds each branch's latest `{ gate, review }`, and `terminals` holds, per Herdr terminal id, the same for the chat its newest `session` event names: gates whose `session` is that chat, and reviews whose `gateSession` is, since a review logs its own key as `session`. Halvard writes that id from `HC_TERMINAL_ID` when a session starts. A header uses its terminal's entry when there is one, so a new chat in a pane shows no verdicts until it runs its own gate, and falls back to `branches` otherwise; `halvard.repos` maps each pane folder to its repository root; `halvard.roles` maps pane ids to `lead`, `dev` or `reviewer`.

`themes/halvard.json`: the colors above plus `canvas` `#0f1115`, `popover` `#1f232a`, `hover` `#242830`, `selected` `#2c3039`, `input` `#3a3f49`, `muted` `#a69f90`, `dim` `#6f6a60`, `idle` `#6f6a60`, `solid` `#d4a84b`, and `accent_foreground` and `solid_foreground` `#15181d`.

## Watch out

The watchtower reads files outside its folder (the Halvard data folder, each repository's `.halvard.json` and task files) and runs `sh`, `git` and `ls`. The summon starts coding agents.

`run()` returns nothing, and a new pane reaches `panes()` only on a later frame, so the summon records the panes before each step and waits up to 3 seconds for a new one: the lead's in a tab that did not exist, each split's in the hall's tab. `pane.split` takes no `argv`, so each split focuses its neighbour, waits until `focused()` names it, and uses `terminal.open` with a `place`.

Focus is live data and `render` runs on every change, but resolving a folder's repository needs `git`, so render starts a lookup only for a new folder and a 2-second timer retries a repository whose log folder is missing. A lookup that finds nothing new must not call `cx.notify()`, or render and lookup feed each other. The timer also rereads `.halvard.json` and the task file every 10 seconds, because they change without a log event.

Most events land in `<repo>/<task>/events.jsonl`, and a folder watch may not report changes to files in subfolders, so the watchtower watches the log folder and each task folder in it, adding a watcher when a new task folder appears. A change anywhere rereads the log, one read at a time. Each file's last read is kept, and only lines appended after it are parsed; a file that shrank or whose last read lines changed is parsed again. Only text up to the last newline counts, because Halvard writes each line whole with its newline. The panel's summary is reused while the events, the task and the half minute are the same. The task lookup keeps the folder's file order: while `ls -t` lists the same order, only the newest file can have changed, so only it is read again.

The shared maps keep only folders and repositories a pane is still in; a folder no pane is in is looked up again if one returns.

Branch and skill names are data: keep them out of plain object keys or check own properties, or a branch called `__proto__` reaches `Object.prototype`. Read whole log files: the streak, the tallies and each branch's latest verdict need the full history. Keep a newline between files, so a torn last line cannot swallow the next file's first event.

Plain text collapses spaces, so the mascot's art uses no-break spaces. The panel counts skill events only; Halvard writes them when a tool call loads a skill. A remote space shows the quiet message, because the log is local.

## Done when

- `herdr-app check` passes for `mods/halvard-watch` and `mods/halvard-session`, and `layout.switch {name: "halvard"}` shows the layout with no errors in `herdr-app status`.
- Focusing a terminal in a repository with a Halvard run log shows its mascot, scoreboard, runes and saga; appending a line to its `events.jsonl` updates the panel within a few seconds.
- A `deny` event within 10 minutes turns the mascot alarmed and names it, until a later event from the same session; a failed `gate` followed by a passing one on the same branch leaves it calm; an `ask` without an `outcome` turns it watchful; neither, calm.
- Focusing a terminal outside a Halvard repository hides the watchtower; focusing one in a Halvard repository shows it again.
- A task file naming the focused branch shows its card; a branch without one shows none.
- Each pane header in that repository shows the branch's latest gate and review chips, including panes in repositories not focused since they opened. A pane where a new chat started shows none until that chat runs a gate or a review checks its gate.
- With a valid `team` in `.halvard.json`, "Summon the hall" opens a `hall` tab with the panes in the positions above, each running its harness, and their headers show JARL, SMITH, SKALD and SEER. Pressing it again while that hall's lead pane is open focuses it.
- Appending a line to a task's `<task>/events.jsonl` updates the panel and the pane headers within a few seconds.

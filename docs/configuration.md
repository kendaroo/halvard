# Configuration

## Project and personal settings

Project settings live in `.halvard.json` at the Git repository root. A file in a subdirectory is ignored, and the guard protects it from edits; the root file applies. Personal settings live in `~/.halvard/config/personal.json`, and `HALVARD_HOME` points to another directory. Only `personal.json` holds the [journal](#journal). Project settings win over personal ones.

Start from [examples/project.json](../examples/project.json), or run `setup` to get a proposal for your project. The example gate is for a Node project, so replace it for other stacks. Setup never runs the checks it detects or installs a toolchain.

With no configuration, the hooks protect `main` and `master` and find skills in `.agents/skills`. There is no default gate, so no task can be marked done until you set one.

| Setting             | Purpose                                                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`           | Schema version. Use `1`.                                                                                                                                                                                    |
| `protectedBranches` | Branches where the agent may only read.                                                                                                                                                                     |
| `taskFiles`         | Patterns that match task Markdown files.                                                                                                                                                                    |
| `doneMarker`        | Completion text. Default `**Status:** done.`; bare text is placed after `**Status:**`.                                                                                                                      |
| `gate`              | Executable and argument array that runs every project check, or a list of such arrays run in order as steps.                                                                                                |
| `review`            | Optional review wrapper, see [Review wrapper](#review-wrapper).                                                                                                                                             |
| `skillRoots`        | Directories holding `<name>/SKILL.md`.                                                                                                                                                                      |
| `requiredSkills`    | Skills whose full text is loaded at session start.                                                                                                                                                          |
| `extensions`        | Repository JavaScript modules exporting `pre`, `post` or both.                                                                                                                                              |
| `stack`             | Written by `bootstrap-apply`: the stack record name, the stacks commit, whether the record differed from it, and the stack gate that `setup` proposes while no gate is set. See [Stack records](stacks.md). |
| `team`              | The Herdr team, see [Team](#team).                                                                                                                                                                          |
| `factory`           | The backlog runner: backlog folder, author, setup, parallel jobs and limits. See [Factory](factory.md).                                                                                                     |
| `workflow`          | Task, branch and review preferences.                                                                                                                                                                        |

An unknown key, an invalid value or unreadable state makes the guard deny rather than guess. Keys from older versions, `readCommands`, `readOnlyTools` and `protectedPaths`, are accepted and ignored. In patterns, `*` matches within one path segment and `**` across segments. File-tool edits to Git metadata, workflow and harness configuration, and the configured gate, review and extension files ask you first.

## Workflow settings

| Setting                          | Default                                                                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `taskDirectory`                  | `docs/tasks`                                                                                                                       |
| `baseBranch`                     | `main`                                                                                                                             |
| `featurePrefix`, `fixPrefix`     | `feature/`, `fix/`                                                                                                                 |
| `requireReview`                  | `true`                                                                                                                             |
| `reviewers`                      | `{}`: each harness on its default model, at effort `high`                                                                          |
| `reviewTimeout`                  | `900` seconds, from 1 to 3600                                                                                                      |
| `reviewContext`, `reviewExclude` | Empty pattern lists                                                                                                                |
| `domainDocs`                     | `["GLOSSARY.md", "GLOSSARY-MAP.md", "**/GLOSSARY.md", "docs/adr/**"]`, see [Glossary and decision log](#glossary-and-decision-log) |
| `reviewExceptions`               | Empty, see [Review exceptions](#review-exceptions)                                                                                 |
| `reviewDeferrals`                | Empty, see [Review deferrals](#review-deferrals)                                                                                   |
| `stacks`                         | `null`. An absolute or `~/` path to a local clone of your [stack records](stacks.md)                                               |

The other harness reviews: Codex reviews Claude Code's work and Claude Code reviews Codex's. When the other harness does not answer `<cli> --version`, the runner falls back to a fresh, read-only session of the author's own harness, and the review record and summary say so. Every round after the first keeps the reviewer of the round before it. A review in a [team](#team) pane is never the author's.

`reviewers` sets only the model and the reasoning effort each harness reviews with. The effort is `low`, `medium`, `high` or `xhigh`; without one, both harnesses review at `high`, so a review's depth does not depend on which harness ran it. Claude gets `--effort`, Codex `model_reasoning_effort`, and the record and round summary name the effort used.

```json
{ "workflow": { "reviewers": { "claude": { "model": "opus" }, "codex": { "effort": "xhigh" } } } }
```

The reviewer runs in the repository with read-only access, so it can check a claim against the code: a Claude review gets only Read, Grep and Glob in restricted mode, which confines them to the repository and ignores settings files; a Codex review runs in its read-only sandbox with web search off. Neither can write, run a command that changes anything, or reach the network. Two harnesses can run the same model family, so a different harness does not guarantee a different model. Run `doctor --author claude` to see who reviews on this machine. `requireReview: false` drops the review requirement, but the gate still has to pass.

Besides the diff and the changed files, the prompt holds `AGENTS.md`, `CLAUDE.md`, `.halvard.json`, the required skills, the glossary and decision log, and the files the changed files cite as `path:line`, their tests, the files that import them and the files they import, one hop over TypeScript, JavaScript and Go import lines, up to 1 MiB; related files past that are named, and the reviewer reads them from the repository. Past 16 MiB in all, the review refuses to run; split the task. `reviewContext` adds other unchanged files the reviewer needs, such as docs and skills. `reviewExclude` keeps generated files out of what the reviewer sees but leaves them in the tree fingerprint, so the reviewer never approves a file it did not read.

### Glossary and decision log

`domainDocs` names the project's glossary and decision log: repo-relative patterns, like `reviewContext`. Session context lists the files that match, every skill reads the entries for the area it changes, and the reviewer always gets them in full and treats a recorded decision as binding unless the diff records a new one that supersedes it. `halvard-grill` creates `GLOSSARY.md` and `docs/adr/0001-<slug>.md` the first time it has something to write. A project that already keeps its decisions in one file points the setting there:

```json
{ "workflow": { "domainDocs": ["GLOSSARY.md", "docs/development/decisions.md"] } }
```

### Review wrapper

`review` is a one-element array naming an executable inside the repository, such as `["scripts/review.sh"]`. The guard recognises it only when run from the project root exactly as `REVIEW_GATE_SESSION=<session key> scripts/review.sh <task-file> <author> [round]`, where the round is 1 to 10. The wrapper has to call the runner's `review` command itself. The runner sits in a different place for each harness install, so session context prints the wrapper call with `HALVARD_RUNNER=<runner>` after the session key, and the wrapper runs `node "$HALVARD_RUNNER" review ...`. The guard accepts that variable only when it names the session's own runner. Because the guard recognises the call, the wrapper can run on protected branches, and edits to it ask first. `doctor` reports a wrapper that is missing or not executable.

Most projects need no wrapper. Without one, session context prints the runner's `review` command ready to run. CI and Git hooks should run the project's checks directly, because gate and review receipts live in the local session state.

### Review exceptions

A task gets two recorded review rounds. To allow more for one task, add an entry keyed by its repository-relative task file:

```json
{
  "workflow": {
    "reviewExceptions": {
      "docs/tasks/login.md": {
        "maxRound": 4,
        "reason": "Reviewer timed out twice; approved by the maintainer"
      }
    }
  }
}
```

`maxRound` is 3 to 10 and `reason` cannot be empty. The reason is stored with every extra round.

### Review deferrals

When you decide that a review finding belongs to later work, record the decision so the next round does not hold the task open for it. A deferral is also how a scope change made after round 1 retires a finding, because re-reviews hold the task to its Out of scope, Assumptions and Decisions as they stood at round 1; [usage](usage.md) describes the re-review rules. Each recorded round numbers its findings in `<reviewer>-review-round<N>.md`, and a deferral names one as `round<N>#<position>`:

```json
{
  "workflow": {
    "reviewDeferrals": {
      "docs/tasks/login.md": [
        {
          "finding": "round1#2",
          "approvedBy": "Andranik",
          "reason": "Moved to the session-expiry task"
        }
      ]
    }
  }
}
```

The next round's reviewer is told the finding is deferred and, if it still applies, reports it with `"deferral": "round1#2"` and the same severity, location and problem. The runner refuses a citation that does not repeat the deferred finding exactly. A deferred finding does not block a pass, and the receipt and round summary list every deferral with its approver. A blocking finding is deferred only when the entry also has `"override": true`; without it, the runner warns and the finding stays open. Deferrals belong in project configuration because the guard asks you before an agent edits it. Personal settings reject them.

## Gate steps

A gate given as a list of commands runs them in order and stops at the first failure:

```json
{
  "gate": [
    ["npm", "run", "format:check"],
    ["npm", "test"]
  ]
}
```

The full output of each run goes to its own `gate-<session key prefix>-<run>.log` in the task workspace of the current branch's task, or in `~/.halvard/workspace/<repo>/` when the branch has no task. The runner prints one pass, fail or skip line per step, the last 40 lines of a failing step and the log path. A single command array works as one step.

## The guard

The guard keeps a few rules and leaves everything else to the harness's own permissions:

- On a protected branch, file edits and obvious shell writes are denied: redirects to a file, writers such as `rm`, `mv`, `cp`, `touch`, `tee` and `sed -i`, and Git commands that change the tree, such as `git add`, `git restore` and `git checkout -- <path>`. Reads, tests and scripts run. Switching to a new branch with `git switch -c` or `git checkout -b`, or `task-start`, is how work leaves `main`.
- Commit, merge, push, rebase, tag, branch deletion, `gh pr create|merge|ready`, `gh release create` and package publishing ask you first, on every branch. On a protected branch each one must run alone and plain, without a pipe, chain, `cd` or variable, so you approve exactly what runs.
- Edits to `.halvard.json`, Git metadata, `.claude/`, `.codex/`, `.agents/plugins/` and the gate, review and extension scripts ask first.
- Plan mode and headless reviews are read-only: edits, writes, shipping and tools Halvard does not know are denied.
- A task is marked done only by an edit that changes nothing but its status line, with a gate receipt and a passing review for the current tree.

The guard reads command text. It catches ordinary spellings, including wrappers such as `env` and `sudo` and Git's `-C`, but it misses a command built in a variable or run from a script file. It is a guardrail for the workflow, not an OS sandbox; use the harness sandbox when you need one.

## Team

`halvard-team` asks for the team the first time and saves it here with `team set`. You can also write it yourself:

```json
{
  "team": {
    "lead": "claude",
    "dev": "codex",
    "reviewer": "claude",
    "monitor": { "watch": true, "nudge": true, "approve": "reads-edits-gate" }
  }
}
```

`lead`, `dev` and `reviewer` are required, and each is `claude` or `codex`. With two harnesses one of them fills two roles; the reviewer must not be the dev. `monitor` defaults to the values above:

| Setting   | Effect                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `watch`   | The lead reads the other panes and reports progress, stalls and errors to you.                                                                                                                    |
| `nudge`   | The lead may send one short prompt to an idle worker that stopped without a report.                                                                                                               |
| `approve` | `reads-edits-gate`: the lead answers a worker's prompt for a read, an edit inside the repository or task workspace, or the gate. Everything else comes to you. `none`: every prompt comes to you. |

Herdr starts each pane as `env HALVARD_ROLE=<role> <harness>` (Codex as `codex --no-daemon`, because its shared background server would run the hooks without the pane's role), and the guard reads the pane's role from that variable. A session without it counts as the dev when its harness is the saved dev, and as the lead otherwise.

Start a team task with `task-start --team`. It copies the saved team, with the task's branch and base, into `~/.halvard/logs/<repo>/<task>/team.json`, where agents cannot edit it, and the guard enforces the roles while that branch is checked out. Task files do not decide it: an edited `branch` or `mode` in one leaves the rule in place. A marker that does not read stops edits on its branch until you fix or remove it. Marking the task done removes its marker. In a team task only the dev changes repository files; the lead may still edit task notes, and the reviewer edits nothing. Shell commands are not mapped to the files they change, so they are not checked. A task started without `--team` is solo, whatever its task file says.

Commit, merge, push and publish always come to you. `team show` prints the saved team. `team panes` prints the Herdr app terminal of each role the summon started, from the newest session events that name a role, and reports a role missing when `herdr-core` answers and no longer runs its terminal; without an answer from `herdr-core` it prints the logged terminals unchecked. `team summon --task <file>` opens the hall from any Herdr app or herdr pane and gives the new lead the task file as its first message; `halvard-team` runs it when it starts in a pane that is not a lead. `team set --dev claude` changes only the roles you name; it asks before it writes, like any edit to `.halvard.json`.

## Task workspace

Each task gets a private folder outside the repository for team files: `~/.halvard/workspace/<repository folder name>/<task id>/`, or the same path under `HALVARD_WORKSPACE` when it is set. `task-start`, `task-resume` and `task-handoff` create it with mode 0700 and print its path. They refuse an existing folder that is a symlink or that other users can read. A `.repo` file records which repository owns the folder, so a second repository with the same folder name gets an error.

Briefs, reports and findings go there, never in a harness's own scratch directory. Name each file `<writer>-<topic>.md`. In a team the writer is the pane's role, `lead`, `dev` or `reviewer`, for example `lead-brief.md`; solo, it is the harness, `claude` or `codex`. The guard denies a file-tool write or Codex patch to a file carrying another writer's prefix, and rejects a patch that touches both the workspace and the repository. Every agent can read every file. Shell writes to the workspace are not checked. Recorded reviews add `<reviewer>-review-round<N>.md`. The task note itself stays in the repository.

Claude Code and Codex may still ask before writing outside the project. Add the workspace path to `permissions.additionalDirectories` for Claude, and to `writable_roots` under `[sandbox_workspace_write]` for Codex.

## Journal

The journal keeps a personal knowledge vault, a folder of Markdown outside every repository, current with your tasks. It follows Andrej Karpathy's [LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f): Halvard copies each task's raw material into the vault, and the agent maintains wiki pages from it. Set it in `personal.json` only; `.halvard.json` does not accept it.

```json
"journal": {
  "vault": "~/second-brain",
  "remote": "git@github.com:you/second-brain.git",
  "spaces": { "work": ["~/work"] },
  "defaultSpace": "personal",
  "source": "docs/tickets",
  "push": true
}
```

| Key            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vault`        | Absolute or `~/` folder of the vault. It may not lie inside or around Halvard's data folders, such as `~/.halvard`, which `clean-history` partly deletes, or its state folder under the temporary folder. `personal.json` with such a vault does not load; a link counts where it leads, and names that differ only in case count as one.                                                                |
| `remote`       | Git URL, `host:path`, or an absolute or `~/` path to a local repository. A relative path is refused, because Git would resolve it from a different folder when cloning than when pushing. `journal-init` clones it when the vault folder is missing, so a second machine gets the same vault. It is also the only place `push` publishes to.                                                             |
| `spaces`       | Space name to the folders whose repositories feed it. A repository goes to the space of the deepest folder that holds it.                                                                                                                                                                                                                                                                                |
| `defaultSpace` | Space for every other repository. Default `personal`.                                                                                                                                                                                                                                                                                                                                                    |
| `source`       | Repository folder of ticket notes, for example `docs/tickets`. A task's notes are the folder named after it and the files named after it: the key followed by a character that is not a letter or digit and more, such as `VIS-4804.md`, `VIS-4804-qa.md` or `VIS-4804.txt`, but not `VIS-48041.md`. Unset, only the task directory's folder of that name counts, because one task id can begin another. |
| `push`         | Your standing approval for the agent to commit the vault's space folders and push them to `remote` after each ingest, without asking. It covers the vault only; code repositories still ask. Without it the agent shows the changed pages and commits only on your yes, and never pushes. Needs `remote`. Default `false`.                                                                               |

Each space is its own wiki with `raw/journals/<repo>/<task>/`, `raw/processed/`, `wiki/tickets/`, `wiki/now.md`, `index.md` and `log.md`, described by the schema `journal-init` writes to the vault's `CLAUDE.md`. Links never cross spaces, so each space's graph stays separate and a space can be removed on its own.

`journal-init` creates the vault, clones `remote` when the folder is missing, or adopts the existing folder `vault` names, running `git init` in a plain folder. An existing Git repository becomes the vault only with `journal-init --adopt`, so a code checkout never does by accident. It checks that the folder is the top of its own Git repository before changing anything, clones with private permissions, then writes a `.halvard-vault` marker, makes the vault folder readable only by you, and never overwrites a file. It refuses a folder inside another Git repository, inside or around Halvard's data folders, or overlapping the repository it runs from. The other journal commands work only in a private folder with that marker at the top of its own Git repository, and refuse a vault that overlaps the repository they run from.

`journal-ingest <task>` takes a task id, a ticket key or a task file. An id names the one file called `<task>.md` under the project's `taskFiles` patterns, dot-folders included, and stops when there are several; pass the task file then. A journal folder keeps the task file it was first ingested from, and another task file with the same id stops the ingest. It copies into `raw/journals/<repo>/<task>/` the notes at the folder's top and, under `halvard/`:

- the task file;
- the task workspace's Markdown and JSON files, when its `.repo` marker names this checkout; gate logs stay out, because they hold raw command lines and output;
- the task's run-log events, keeping only time, kind, mode, harness, branch, task, gate result and seconds, review reviewer, round, verdict and finding severities, and the task and journal fields, so reasons, gate steps and session keys stay in Halvard's log;
- its entries in the retro logs: sections under a `## <date> | repo: <repo> | task: <task> | id: <digest>` heading, which `halvard-retro` writes with the heading `retro-events` prints. The digest tells apart checkouts with the same folder name. An entry without one, from an earlier retro skill, may belong to another checkout, so it is listed under `skipped` with the digest to add to its heading. `--adopt-retros` copies those entries instead, when you know they are this checkout's;
- a digest of the repository's remote without credentials, with only the host name folded to lower case and a local path resolved from the checkout, or of its folder, which ties the journal folder to one repository without recording either.

A task started with `task-start --ticket <KEY>` belongs to that tracker key. Its journal is `raw/journals/<repo>/<KEY>/`, the folder an ingest of the key itself uses, and its notes are the ones named after the key, not the task id, even when the task directory is the source. Several tasks of one key share that folder: the notes stay at its top, and each task's own files go under `halvard/<task-id>/` instead of `halvard/`, together with the task file it was first ingested from. A key's folder that already holds a task without a key, its files directly under `halvard/`, stops the ingest before it writes anything. The folder keeps the names `repository`, `task-file`, `team` and `retro` for itself, so `task-start --ticket` refuses them as task ids, and ingest refuses a keyed task that has one.

It reads only single-linked regular files inside their source folders, skips files over 5 MiB and hidden notes such as `.draft.md` and lists them under `skipped`, plans every destination before writing, refuses two copies whose names differ only in case, opens `log.md` for appending before it writes anything, and lists what it copied if a later write fails, writes only through plain folders inside the vault with private permissions, replaces changed copies and never deletes one. It appends a line to the space's `log.md` and prints the ticket page to write: `<KEY>.md` for a tracker key such as `VIS-4804`, given directly or by the task's `--ticket`, shared by every repository that works on it, and `<repo>-<id>--<task>.md` for a local task id, where `<id>` is the first six characters of the repository digest, so two repositories with the same folder name never share a page.

`journal-scan` refuses a vault with no commit yet, because the files `journal-init` created would count as earlier uncommitted work. It walks the Git repositories under each space folder, four levels deep, skipping hidden folders, `node_modules` and the vault itself, and lists under `unscanned` the folders it stopped at. For each it plans, without writing, an ingest of every ticket under `source` (a folder named after a task or key, or a file named after a key and a separator) and of every task already journaled from that repository, and lists those whose files differ from the vault copy, with `vaultNewer` naming any whose vault copy is newer than the repository's. A ticket it cannot plan is listed under `skipped` with the reason; a journal whose notes left the repository is left alone. It also records the vault's uncommitted journal files, with a hash of each, as a baseline in the workspace and prints its id. An ingest whose files the vault already holds writes nothing, not even the log line.

`journal-commit <message>` stages only the marker, `CLAUDE.md`, `AGENTS.md` and the space folders, deletions included, refuses when anything else is already staged or when Git ignores a Markdown file or a file under a space's `raw/` there, other than a dotfile, and commits. Other ignored files, such as a graph tool's cache, stay out of the commit. With `push`, it pushes to `origin`, adding `remote` as `origin` when there is none, and stops before committing unless `origin` fetches from and pushes only to `remote`, after Git's URL rewrites. It fetches the current branch, rebases onto it only when the remote has moved, stopping instead when tracked files in the vault have uncommitted changes, and pushes any commits the remote does not have yet to the same branch, and never tags, even with `push.followTags` set, so running it again after a failed push finishes the push. When one of those commits changes a file outside the journal paths, such as an earlier commit in an adopted vault, it stops before pushing: publish or drop that history yourself. With `--baseline <id>` from `journal-scan` it stages only journal files that changed since that scan, lists the files that were already uncommitted as `leftOut` and leaves them alone, and stops when one of those changed again. Before staging, it reads the lines the commit would add and refuses, naming file and line but not the value, when one matches a known credential shape: a private key, an AWS access key (`AKIA` or `ASIA`), a GitHub, Slack or OpenAI-style token, a JWT, or an Azure `SharedAccessKey` or `AccountKey`. `--allow-secrets` skips that check; the skill passes it only after you confirm.

The guard treats the three commands as writes outside the repository, so they run on protected branches, and denies them in plan, review and factory runs. Claude Code and Codex may still ask before an agent writes the vault's pages: add the vault folder to `permissions.additionalDirectories` for Claude and to `writable_roots` under `[sandbox_workspace_write]` for Codex, as for the workspace. Codex's patch tool edits only the repository and the task workspace, so a Codex agent writes vault pages with shell commands.

While `journal` is set, the hook tells the agent once per task after its first passing gate, its first passing review and when its task file's status line reads done, to follow the `halvard-journal` skill. The task is the one a `review` or `task-done` command, a review wrapper call or an edited task file names, else the branch's task. The run log records each reminder as a `journal-offer` event with the milestone and the task's base, and a milestone with such an event is not reminded again; a restarted task id is reminded afresh, and an offer the log could not record is tried again by the next hook. Only task files named with a lowercase slug, as `task-start` makes them, have a run log to remind from. Before showing a reminder the hook also claims a `journal-<milestone>-<base>.claim` file in the task's run-log folder, so two hooks at once remind only once. Plan, review and factory runs leave the reminder for a later call. The skill syncs that task: it ingests it, updates the ticket page, its project page and every other page that states the task's status, `now.md` and `index.md`, lints, updates the graph, then commits only what it changed. `halvard-retro` runs it again after appending a retro entry.

## Where Halvard keeps its data

Everything Halvard writes for you lives in one hidden folder. Session state, the gate and review receipts and pending approvals, stays in the temp directory, because it must not outlive the session.

| Path                                  | Holds                                                                     | Agents                                          |
| ------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------- |
| `~/.halvard/config/`                  | `personal.json`                                                           | read only                                       |
| `~/.halvard/workspace/<repo>/<task>/` | Briefs, reports, review reports and gate logs of one task                 | write their own `<role>-` or `<harness>-` files |
| `~/.halvard/workspace/retro-logs/`    | `<harness>-retro-log.md`, shared by every repository                      | write their own log                             |
| `~/.halvard/factory/<repo>/`          | Factory jobs, worktrees and the board; see [factory](factory.md#files)    | read only                                       |
| `~/.halvard/logs/<repo>/`             | The run log of solo and team work, kept for good; see [run log](#run-log) | read only                                       |
| `~/.halvard/metrics/`                 | Snapshots that `metrics --snapshot` saves; see [metrics](#metrics)        | read only                                       |

Only `~/.halvard/workspace` belongs in a harness sandbox grant. The guard denies a file-tool write or Codex patch anywhere else under `~/.halvard`, and a shell redirect there stops for approval. `HALVARD_DATA` moves the whole folder; `HALVARD_HOME`, `HALVARD_WORKSPACE` and `HALVARD_FACTORY_HOME` move one part each.

### Run log

The hook and the `gate`, `review` and `task-*` commands append one JSON line per event to `~/.halvard/logs/<repo>/<task>/events.jsonl` while a task's branch is checked out, and to `~/.halvard/logs/<repo>/events.jsonl` otherwise. Events are `session` (a session started), `deny` and `ask` (the guard's decision and reason), `outcome` (what became of an approval request: `approved`, `rejected`, `declined`, `cancelled`, `expired` or `host-allowed`), `gate` (passed or not, with the reason and seconds), `review` (reviewer, round, verdict and finding severities; a re-review adds `outcomes`, what became of each preceding finding: `fixed`, `unresolved` or `deferred`), `skill` (the name of a skill a finished tool call loaded, through Claude's Skill tool or a read of its `SKILL.md`), `task-start`, `task-handoff` and `task-done`, and `journal-offer` (the hook told the agent to journal a milestone). Each names the time, harness, session key, branch, task and mode: `solo`, or `team` for a task started with `task-start --team`. The session key is a digest; the harness's session id, prompts, commands and file contents are never written. A hook error is logged as a denial with the reason `hook error`, and a denial from a workflow extension with the reason `workflow extension`, because their own messages can quote paths or commands. A log that cannot be written never changes a decision. `retro-events` reads it. A factory run keeps its own event log in its job folder. Logs are kept until you delete them.

### Metrics

`halvard metrics` works out numbers from the run log each time it runs; nothing but the logs is kept. Run it from a repository; agents may run it too, because it only reads.

```sh
node <plugin-root>/bin/halvard.ts metrics                  # solo and team
node <plugin-root>/bin/halvard.ts metrics --mode team --since 30
node <plugin-root>/bin/halvard.ts metrics --snapshot       # also saves ~/.halvard/metrics/<repo>-<hash>-<mode>-<time>.json
```

It prints tasks started and done by mode (with `--since`, the tasks that started in the window, with their real first gate and review), the first gate pass rate, the first-round review block rate and re-review rate, `review.findings` (per reviewer and severity, how many findings the next round found fixed, unresolved or deferred, and `fixedRate`; findings of a passing round are never re-reviewed and do not count), and the guard's denials and asks by reason. For each ask reason, it counts the asked operations and what became of them, from the `outcome` events: approved, rejected, declined, cancelled, expired, host-allowed or unknown; `approvedRate` is the approved share. A rule whose asks you nearly always approve is friction; a rule that never appears may no longer be needed. `hookErrors` counts tool calls the hook blocked with an error. Denials on a branch without a task count for every mode.

## Extensions

An extension may export `pre({root, config, action})`, which returns a reason to deny, and `post({root, config, action})`, which returns feedback. Either may be async. File actions carry `{path, before, after}` previews, with `after: null` for a deletion. Shell actions carry the command and working directory.

Extensions are trusted project code, and a `post` hook cannot undo what a tool already did. Language-specific formatters and structural checks belong in extensions, not in the shared engine.

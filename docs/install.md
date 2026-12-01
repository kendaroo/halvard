# Install, update and uninstall

## Before you start

You need Node 22.18 or newer, Git, a POSIX shell, and the CLI of Claude Code, Codex or both. Check Node first, because an older Node cannot run the hooks and every tool call will be refused:

```sh
node --version   # must print v22.18.0 or newer
git --version
```

Install Halvard in both harnesses if you have both: the harness you open writes and the other one reviews.

## Install

### Claude Code

```sh
claude plugin marketplace add kendaroo/halvard
claude plugin install halvard@kendaro
```

The first command registers this repository as a plugin marketplace named `kendaro`. The second installs the plugin from it.

### Codex

```sh
codex plugin marketplace add kendaroo/halvard
codex plugin add halvard@kendaro
```

Codex reads the same marketplace file as Claude Code, so the marketplace has the same name.

The Codex plugin also declares a small MCP server, `halvard`, which shows Halvard's approval form (`hooks/codex-mcp.json`). It needs no network access, holds no credentials, and runs only when Codex starts it with the plugin's launch setting; the guard denies agents that try to start it. Codex may ask once before the agent first calls its `halvard_request_approval` tool; that prompt approves the tool call, not the Halvard request, which only the form's Approve once answer approves.

### After installing

1. Restart every open Claude Code and Codex session. A running session keeps its old hooks.
2. Approve the hook trust prompt when it appears. Halvard never grants trust for you.
3. Make the task workspace writable. Team briefs and reviews go to `~/.halvard/workspace`, outside your projects. Add its absolute path to `~/.claude/settings.json`:

   ```json
   { "permissions": { "additionalDirectories": ["/Users/you/.halvard/workspace"] } }
   ```

   and to `~/.codex/config.toml`:

   ```toml
   [sandbox_workspace_write]
   writable_roots = ["/Users/you/.halvard/workspace"]
   ```

   Merge these into any settings you already have, and replace `/Users/you` with your home directory. Grant only `workspace`: the rest of `~/.halvard` holds your settings and runner jobs.
4. Optionally create `~/.halvard/config/personal.json` for personal settings such as the [journal](configuration.md#journal).

Start a new session to check the install. A working install shows "Halvard is active" in the startup context.

### Herdr App layout

The `halvard` layout for [Herdr App](https://herdr.dev) adds a watchtower panel that narrates the focused repository's run log, pane headers with each pane's team role and latest gate and review, and the "Summon the hall" button that opens the team's three panes. From a clone of this repository, with Herdr App started at least once:

```sh
sh scripts/install-herdr.sh
herdr-app do layout.switch --name halvard
```

The script copies the layout, the theme and the `halvard-watch` and `halvard-session` mods into `$HERDR_APP_HOME` (default `~/.config/herdr-app`) and runs `herdr-app check` on each mod. It stops without copying anything if a file of the same name there differs; `--force` replaces such files. Run it again to update. `ctrl-shift-l` switches back to your previous layout; after switching away, `sh scripts/install-herdr.sh --remove` deletes the files that still match this copy and leaves any you changed. `herdr-app/RECIPE.md` describes the layout for building it from scratch.

## Update

```sh
claude plugin marketplace update kendaro
claude plugin uninstall halvard@kendaro
claude plugin install halvard@kendaro

codex plugin marketplace upgrade kendaro
codex plugin remove halvard@kendaro
codex plugin add halvard@kendaro
```

Before 0.3.1 the marketplace was named `ghulando`. If you installed it under that name, run the uninstall steps below with `ghulando` in place of `kendaro`, then install again.

The first command for each harness fetches the latest `main`. Both harnesses cache plugins by version, so the uninstall and reinstall pick up new code even when the version number has not changed. Restart each harness afterwards, and approve hook trust again if it asks.

To run your own changes, add the marketplace from your clone instead of GitHub (`claude plugin marketplace add /path/to/halvard`, and the same for Codex). Remove the GitHub marketplace first, because both use the name `kendaro`.

## Uninstall

```sh
claude plugin uninstall halvard@kendaro
claude plugin marketplace remove kendaro

codex plugin remove halvard@kendaro
codex plugin marketplace remove kendaro
```

Restart every session afterwards. Your settings, task workspaces and runner jobs stay in `~/.halvard`; delete that folder to remove them, and remove its workspace entry from `additionalDirectories` and `writable_roots`.

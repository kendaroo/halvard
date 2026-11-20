# Changelog

## Unreleased

A rewrite around Claude Code and Codex.

- Pi, Grok, Cursor and Ollama support is removed. The harness you open writes and the other one reviews; when the other one is missing, a fresh, tool-less session of the author reviews and the review says so. The `reviewers` setting is gone.
- The code moves from `core/` and `adapters/` to `src/`, with one small driver per harness in `src/harness/`. Source shrinks from about 18,400 to about 9,000 lines.
- The guard is a pure function over gathered facts, with a smaller shell reader in place of the read-command parser. `readCommands` is ignored.
- Team mode is three Herdr panes: lead, dev and reviewer. The investigator role is gone.
- The factory is a local runner over a `backlog/` folder of Markdown briefs: plan, your approval, build in a fresh worktree, the runner's own gate and review, then a draft pull request. Up to three jobs run at once. The container, issue-label, serve and learn features are gone.
- Install is through the plugin marketplaces only. The install, uninstall and `install-user` scripts are gone.
- Reviews converge. Only a blocking finding stops a pass, and blocking now needs a scenario a user meets in ordinary use. A re-review blocks a new issue only near a line changed since the last round, treats a previous finding as resolved once its scenario passes, and sees every earlier round's findings so it cannot ask to undo a fix it asked for.
- Fixed: `2>&1` after the gate command no longer loses its receipt; a factory job no longer fails done on a plan digest mismatch; factory worktrees of two repositories no longer share a workspace.

## 0.0.1

First release: one workflow engine with three modes (solo, team, factory) and native adapters for five harnesses (Pi, Claude Code, Codex, Grok Build, Cursor CLI). It adds portable task records, a configurable gate, and independent review by a different harness.

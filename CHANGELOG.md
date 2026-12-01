# Changelog

## 0.3.1

Runner contract 2, unchanged.

- The plugin marketplace is now named `kendaro`: install with `halvard@kendaro`. Remove the old `ghulando` marketplace first ([Install](docs/install.md#update)).

## 0.3.0

Runner contract 2, unchanged.

- The factory moved to halvard-forge, which runs on this contract. `halvard factory` now says so and exits 1, `src/factory/` and `docs/factory.md` are gone, and a `factory` key in `.halvard.json` is ignored.
- `~/.halvard/factory/` stays, guarded as before, for a runner's jobs and worktrees.

## 0.2.0

Runner contract 2.

- A runner sets `HALVARD_RUNNER=<command>` for the agents it starts, and the guard denies them any shell command that runs that command, so an agent cannot approve or build jobs through its own runner.

## 0.1.0

The first release a runner outside this repository can pin, starting with halvard-forge. See [Runner contract](docs/contract.md).

- `gate --json` prints the result as JSON and exits 2 when the checks fail, so a runner can tell failed checks from a gate that could not run.
- `version` prints the version and the runner contract number, 1.
- `src/engine.ts` is the library surface a runner imports. The factory runner and job store use only it.
- Guard messages in unattended runs say "unattended run" instead of "factory run".
- A proposed `react-router` stack record for TypeScript web apps on React Router 7 and Vite.

## 0.0.1

First release: one workflow engine with three modes (solo, team, factory) and native adapters for 2 harnesses (Claude Code, Codex). It adds portable task records, a configurable gate, and independent review by a different harness.

# Contributing

Branch, build and approval rules are in `AGENTS.md` at the repository root. Read [UPSTREAM.md](UPSTREAM.md) before editing a Halvard skill. [Architecture](docs/architecture.md) shows where things live.

Keep the engine generic: languages, check commands and formatters belong in the consuming repository's configuration. Do not use `any` or compiler suppression comments; take `unknown` at system boundaries and run it through the existing validation. Add a regression test for each behaviour change, including hostile flags and paths. Imports point down the layers that `tests/layers.test.ts` lists. Each harness's hook format, headless review and factory commands, and transcript format live in its driver in `src/harness/`.

## Checks

```sh
npm ci
npm run format:check
npm test
npm run verify-install
```

Prettier owns TypeScript formatting; run `npm run format` before committing. `npm test` typechecks and runs `tests/*.test.ts` against real temporary Git repositories. Reviewer and factory tests use stand-in `claude` and `codex` executables, so they check routing and state, not model quality. `verify-install` checks the manifest entry points and documentation links.

## Before a release

Bump the version in `package.json`, `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` together and add a CHANGELOG entry. Run the checks on the final tree.

Load the plugin in both harnesses with hook trust approved, and check four things: the startup context appears, a read works on a protected branch, a write is denied there, and a write works on a feature branch. When hook command paths change, Claude Code and Codex ask for hook trust again; approve it by hand and never edit trust settings from code.

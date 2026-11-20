# Changelog

## Unreleased

- The journal does less guarding of rare setups: ingest no longer checks the vault for entries whose names differ only in case, and `journal-commit` pushes only to `origin`.
- `journal-ingest` lists hidden notes under `skipped` instead of dropping them silently, and `--adopt-retros` copies retro entries whose heading has no repository id.

## 0.0.1

First release: one workflow engine with three modes (solo, team, factory) and native adapters for 2 harnesses (Claude Code, Codex). It adds portable task records, a configurable gate, and independent review by a different harness.

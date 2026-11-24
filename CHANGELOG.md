# Changelog

## Unreleased

- The journal has one command: the `halvard-journal` skill syncs every ticket whose notes changed, or one named ticket. `journal-scan` finds them across the space folders' repositories and records a baseline; `journal-commit --baseline` commits only what the sync changed, and every commit refuses lines that look like credentials unless `--allow-secrets` is given. An ingest with nothing new no longer writes a log line.
- `halvard-grill`, adapted from Matt Pocock's grill-with-docs: for a substantial or unclear task, `halvard-spec` offers rounds of numbered questions with recommended answers, and each answer goes to the task, the glossary or the decision log. `halvard-spec` asks its own questions the same way.
- `workflow.domainDocs` names the glossary and decision log. Session context lists them, the skills read them, and the reviewer always gets them and treats recorded decisions as binding.

## 0.0.1

First release: one workflow engine with three modes (solo, team, factory) and native adapters for 2 harnesses (Claude Code, Codex). It adds portable task records, a configurable gate, and independent review by a different harness.

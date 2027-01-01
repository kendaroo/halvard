# Halvard

Halvard is a development workflow for Claude Code and Codex: hooks that guard the
repository, a gate and a cross-harness review, and skills. Application stack rules
belong in consuming repositories; the only exception is the stack records in
stacks/, which halvard-bootstrap reads. The engine and skills name no stack. Read
UPSTREAM.md before changing adapted skills.

Work on feature or fix branches. Preserve dirty work. Never commit, push or
publish without explicit user approval. Do not enable hook trust automatically.

Install development tools with npm ci. Source and tests are strict TypeScript in
src/, bin/, scripts/ and tests/, and Node runs the .ts files directly: there is no
build step. Use only erasable syntax (no enums, namespaces or parameter
properties). npm run typecheck runs tsc without emit; npm test typechecks first.
Prettier formats: npm run format fixes, and the gate and CI run npm run format:check.
Keep .ts relative imports and shared src/types.ts contracts. Run npm run
format:check, npm test and npm run verify-install before independent read-only review. Review changes against
acceptance criteria and boundary/adversarial cases; fix findings before
finalizing. Keep the Claude and Codex manifests consistent.

Node >=22.18 and a POSIX shell are required.

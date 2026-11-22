# Halvard

Halvard is a development workflow for Claude Code and Codex: hooks, a gate, a cross-harness review and skills. These terms cover its journal.

## Journal

**Vault**:
The private Git folder, set in `personal.json`, where the journal keeps raw task material and the wiki the agent writes from it.
_Avoid_: second brain, journal repo, notes folder

**Space**:
One self-contained wiki inside the vault, chosen by the folder that holds the repository.
_Avoid_: tree

**Tracker key**:
The id of a ticket in an issue tracker, such as `STR-1234`, shared by every repository that works on it.
_Avoid_: ticket key, ticket id, Jira key

**Task id**:
The lowercase slug `task-start` gives a Halvard task, local to its repository.
_Avoid_: task key

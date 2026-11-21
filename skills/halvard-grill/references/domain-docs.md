# Glossary and decision log

Both live in the repository and are shared by every task. `workflow.domainDocs` in `.halvard.json` names them; session context lists the files that exist. Write to those files. When none exists yet, create `GLOSSARY.md` at the repository root or `docs/adr/0001-<slug>.md`, which the default patterns cover. Create a file only when you have something to write.

## Glossary

```md
# <Context name>

<One or two sentences on what this context is and why it exists.>

## Language

**Vault**:
The Git folder where the journal keeps task notes.
_Avoid_: journal repo, notes folder
```

- Pick one word per concept and list the others under `_Avoid_`.
- One or two sentences per term. Say what it is, not what it does or how it is built.
- Only terms specific to this project. General programming words do not belong, even when the project uses them a lot.
- Group terms under subheadings when clusters form.
- A repository with several contexts keeps a `GLOSSARY-MAP.md` at the root that lists each context, the path of its `GLOSSARY.md` and how the contexts relate. When the topic's context is unclear, ask.

## Decision log

A decision earns a record only when all three hold:

1. Hard to reverse: changing it later costs real work.
2. Surprising without context: a reader of the code would wonder why.
3. A real trade-off: there were real alternatives, and this one won for a reason.

Typical records: an architectural shape, how two parts of the system talk, a technology with lock-in, an ownership or scope boundary, a deliberate deviation from the obvious path, a constraint the code does not show, and an alternative rejected for a reason that is not obvious.

A record is a short title and one to three sentences: the context, the decision and why. Add Status, Considered options or Consequences only when they add something.

In `docs/adr/`, each record is its own file, numbered one above the highest existing number: `0007-journal-push-origin-only.md`. When the project's log is one file, such as a `decisions.md`, add a dated entry in its own style.

Never rewrite a recorded decision. When one changes, add a new record that supersedes it and mark the old one superseded, so the history stays readable.

# Adapted upstream skills

The Halvard skills are rewritten from these pinned sources and ship with this package.

| Source | Pinned commit | Used for |
|---|---|---|
| [Pstack](https://github.com/cursor/plugins/tree/6806285baa693aa11896f68bdb1b9d12d54ff779/pstack) | `6806285baa693aa11896f68bdb1b9d12d54ff779` | Investigation, architecture, impact, verification, verified slices, benchmark vetting, enforcing corrections, the reviewer's blocking bar |
| [Matt Pocock skills](https://github.com/mattpocock/skills/tree/558baad362af1352fb24c7998d758ba15ed8d581) | `558baad362af1352fb24c7998d758ba15ed8d581` | Requirements, specs, slices, debugging, tests, review, handoffs, setup, the skill frontmatter check, grilling, the glossary and decision log |
| [asd-ste100-skill](https://github.com/danyuchn/asd-ste100-skill/tree/3944283c183eea13fe5bd902b572da3b4de8bf44) | `3944283c183eea13fe5bd902b572da3b4de8bf44` | Writing for agents and parsers |

`third-party/sources.json` maps each original file to the skills adapted from it, with its SHA-256. Two entries are not skills: pstack's `worker.md` gave the review brief in `src/workflow/review.ts` its blocking bar and "the bar is the whole bar", and Matt Pocock's `check-frontmatter.mjs` became `tests/skills-frontmatter.test.ts`. The MIT notices are in `third-party/`.

The adaptations drop Cursor-only tools, fixed model names, automatic commits and shipping, mandatory parallel agents and issue-tracker publishing. halvard-write drops the asd-ste100 Python linter, because the package ships only Node. halvard-grill folds grilling and domain-modeling into one skill, drops the emoji in the question format, and writes decision records to the project's configured log. Halvard reviews before any commit and keeps superseded decision records, where Matt Pocock's skills now commit first and delete the old record.

To take an upstream change, fetch the new commit, compare each mapped skill, port what is useful, update the commit, hashes and this table, then rerun the behaviour checks. Installing the package never fetches upstream content.

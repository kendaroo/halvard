# Second opinion on the Claude Code audit

Reviewed 2026-11-17 against `123e85ac2aac5f8e55c946891368961a2a335e8a` and the working branch `fix/audit-reliability-workflow-herdr`.

The four findings reproduce. The earlier reliability/Herdr work did not close these authority and shell-classification gaps. The most consequential result was not merely an `allow` response: in disposable repositories, an agent-originated command approved a pending push, forged gate/review receipts unlocked completion, and three commands actually advanced local `main`.

I agree with the need to fix them. I would rate 1 and 2 **High workflow-integrity defects**, 3 **High for remote merging and Medium for some local/object-only operations**, and 4 **Medium**. Calling 1 universally Critical overstates what was established: the documented product is a hook-based workflow guard, and the attacker already runs arbitrary code as the same OS user. There is no new remote-code-execution or privilege-escalation finding. This distinction does not excuse bypassing normal guarded operations.

## Evidence and scope

I extracted the exact base commit into a separate directory, without creating another branch or changing the base sources. A temporary probe combined the supplied self-approval, grant/receipt-forgery and shipping probes, plus equivalent protected-ref probes. The fourth pasted probe was truncated, so its three described commands were reconstructed. Both versions produced the same **58 logged observations in seven isolated test cases** before these new fixes. Those observational probe tests do not assert that vulnerable behavior is desirable.

The approval and receipt forgeries were executed only against temporary fixture state. The ref tests executed only against temporary Git repositories. No real push, PR merge, publication or email was performed. The `gh`, `Git` and MCP observations are hook decisions; no native macOS or client-permission behavior was inferred from them.

The maintained assertions are in `tests/authority-guard.test.ts`, alongside the existing guard, layout, native-protocol and workflow suites. They cover all five harness identifiers at the engine boundary, not five live native client sessions. Temporary `audit-probes/` files are removed before formatting, testing and packaging.

## 1. Self-approval and terminal-only command bypasses

**Reproduces:** yes, on the base and the pre-fix branch. Both Claude and Codex fixture calls allowed quoted `approve` operands from `docs/`; executing the allowed command created a grant, and the original push retry stopped asking. Variable/substitution forms, the installed `halvard` spelling and terminal input also passed. The ordinary root spelling and ordinary migrate command were already denied, so the defect is inconsistent recognition rather than a wholly missing rule.

**Upstream defenses:** `runnerCall()` is intentionally strict about executable identity, syntax and cwd because it grants special workflow handling. It is unsuitable as the only detector for user-only commands. The regex misses quoted keys and substitutions. Checking only shell launches misses `write_stdin`. A native client's permission policy might separately prompt or deny, but the engine did not enforce its own rule. No live-client evidence establishes that every client will execute the command unprompted.

**Severity:** High. A normal supported tool route defeats explicit consent. Critical would require an independently demonstrated stronger threat model or consequence.

**Fix assessment:** a shared detector is the right small fix. It must cover dequoted commands, cwd variations, shell wrappers, opaque text mentioning Halvard and a terminal-only verb, and interactive terminal input. The implementation now uses that detector for approve, factory and migrate. Cursor puts the executable approval command in the user message rather than duplicating it in the agent message. That message change reduces exposure; it is not an authentication mechanism.

**Limits:** a TTY or an environment variable cannot prove human origin. An agent can allocate a PTY, unset variables, call differently named wrappers or invoke code indirectly. `approveFromTerminal()` cannot acquire an unforgeable human identity merely by adding those checks. A hard boundary needs an independent broker/credential boundary and OS isolation, not another regex.

## 2. Writable authority state and foreign verdicts

**Reproduces:** yes. Literal state reads passed, both a redirect and a whole-file write could forge a grant, and the redirect even passed in plan mode. Forging the two receipts changed a denied completion edit into an allowed one. A foreign verdict file was denied through Write and allowed through a redirect. The prior pane-request binding does not prevent the author from overwriting a verdict with the visible request ID and tree through an unguarded writer.

**Upstream defenses:** private directories and file modes protect against other users, not the same user. The plan-mode allowance follows the deliberate outside-project exception, but authority state is not ordinary scratch or memory. An in-project symlink escaping to the state store already fails closed in file normalization; I retained that positive protection in the assertions. It does not protect the plain absolute paths in the audit.

**Severity:** High workflow integrity. This is not merely the inevitable arbitrary-code limitation: the guard incorrectly accepted direct, recognizable authority writes as harmless outside work.

**Fix assessment:** exposing the existing ephemeral state root to every path guard is appropriate. Moving it into persistent data would add migration, lifetime and container-mount changes without establishing same-user isolation. More importantly, **adding the root alone is insufficient**: a protected-data redirect becomes `opaque`, and opaque commands still pass on a feature branch. Runtime must explicitly deny the recognized authority write.

The implementation now protects the current state location, denies literal file/patch writes and recognized shell destinations, and applies workspace ownership to redirects, `tee`, copies/moves and visible interpreter paths. Ordinary state reads, genuine runner gate/state writes, own-prefix workspace writes and directory creation retain passing coverage. The factory's own checkout remains writable as project files.

**Additional routes checked:** `tee`, `cp`, deletion, nested-shell redirects, visible inline-code paths, terminal input and symlink aliases. Inspection also found that adjacent output redirection (`printf x>file`) was not tokenized as a redirect; it now is. Relative writes after semicolon-separated `cd` commands check possible destinations instead of assuming an unresolved cwd is harmless. Typed shell text still cannot reveal every dynamically computed path or the effects of an arbitrary stored program. A private file that the agent can write as its OS user cannot become cryptographically trustworthy merely because ordinary Write calls are blocked.

## 3. Shipping commands and aliases

**Reproduces:** yes for the listed hook decisions. `gh pr merge`, local commit-producing verbs, explicit aliases and an existing configured `ci = commit` alias passed. Normal commit/merge/push already asked. The mixed-case executable spelling also passed classification, but on this Linux environment it is not proof that an executable named `Git` exists. macOS behavior remains unverified.

**Upstream defenses and scope:** some examples have different consequences. `commit-tree` creates an object without moving a branch or publishing anything. `pull --ff-only` can move a branch without manufacturing a merge commit. Rebase rewrites commits and invalidates verification even though it need not publish. These should not all inherit the impact of an automatic remote merge. MCP pass-through is explicitly documented: the host owns those permissions. It is a real capability boundary and was inadequately qualified in the README, rather than an undisclosed shell-classifier defect.

**Severity:** High for remote merge/publish bypasses; local/object-only examples have lower individual impact. They still conflict with the original broad “any commit” wording.

**Fix assessment:** extend the recognized commit-producing/shipping verbs, recognize PR creation/merge and visible API merges, and ask for unknown Git subcommands that may be aliases or external executables. Built-in Git commands cannot be replaced by Git aliases, so ordinary built-in reads do not require loading and interpreting the alias list. The implementation preserves normal reads, staging, ordinary fetch and local development-branch changes. Pull and rebase now ask; this adds a consent step for history-changing operations rather than preventing them.

Do not lowercase every Git argument or subcommand: Git's subcommands and options have their own case semantics, including `-C` versus `-c`. The implementation conservatively recognizes executable-name variants and treats unknown subcommands as uncertain. Native case-insensitive-filesystem execution is still a release check.

**Additional routes checked/fixed:** `gh api` REST and visible GraphQL merge calls, GitHub CLI aliases/extensions, quoted `git submodule foreach` shipping, `send-email`, and the configured-alias case. A local `git archive HEAD` remains allowed: producing an archive is not itself a commit or a publication. API calls concealed in arbitrary code and remote MCP tools remain outside this text-only guarantee. README and configuration documentation now state that limit consistently.

## 4. Updating a protected ref from a feature branch

**Reproduces:** yes. In each disposable repository, `git branch -f main HEAD`, `git update-ref refs/heads/main HEAD` and `git fetch . HEAD:main` returned allow and actually advanced `main` to the feature commit. The existing branch rule only inspected the checked-out branch. A local push spelling already asked, so that route was protected.

**Severity:** Medium is justified for the demonstrated local change. It is not evidence that remote push protection also failed. Forced changes or deletions could be more damaging depending on the user's unsaved history, but that broader consequence was not executed.

**Fix assessment:** inspect destinations as well as the current branch. The implementation now asks for protected destinations in branch moves/deletion, force-create, update-ref/symbolic-ref writes, explicit fetch refspecs and wildcard mappings. `update-ref --stdin` asks because the destination is absent from the launch text. Ordinary branch listings, updates of development branches and ordinary fetch remain allowed.

**Additional route:** a configured `remote.<name>.fetch` can update a local protected ref without a destination in the command text. A separate base probe executed `git fetch local` and actually advanced `main`; the fixed branch asked and left `main` unchanged. The guard conservatively checks repository fetch mappings without executing aliases, including for `--all`/`--multiple`, plus explicit refmap and inline-config destinations. Failure to inspect mappings does not establish that a fetch is safe. A repository with any configured protected-local-ref mapping can receive an extra approval prompt even when a particular fetch selects another remote. This is a deliberate conservative tradeoff, rather than silently assuming the normal remote-tracking-only configuration.

## Relationship to the earlier branch work

Already implemented before this second opinion: prepared pane/tree/gate review binding, indirect gate-definition protection, serialized ownership-safe locks, sealed holdout environments, late revert observation, approval-event deduplication, successful-edit completion receipts, status/readiness, factory recovery, transactional Herdr installation and workflow-first layouts.

Those are separate changes. In particular, event deduplication is not approval authentication, successful-edit receipts do not prevent a forged precondition, and a bound pane request does not enforce a writer's identity when another file route is allowed. This audit identified that distinction correctly.

## Validation and remaining limits

The first reproduction logs showed the same vulnerable decisions on both snapshots. After the new guards, self-approval/forgery attempts are denied, the original push still asks, forged completion remains denied, and the additional shipping/ref commands ask. Positive controls preserve state reads and ordinary development. A separate hook-only probe constructed the authority path from separate strings and was still allowed on both snapshots; it was not executed to write state. That is direct evidence of the same-user arbitrary-code limitation, not a claim that all forgery routes have been eliminated.

Final checks passed: `npm test` (523 passed, 0 failed, 2 optional Docker tests skipped), `npm run format:check`, `npm run verify-install` (including installed-package tests), `npm pack --dry-run`, and the packed Codex hook protocol. `npm audit --omit=peer` reported zero vulnerabilities. The 11 new authority-guard tests passed, including the adjacent/numbered redirects, cwd, configured-fetch and positive-control cases.

Herdr rendering, native macOS executable casing, live client trust/forms and the complete factory flow on a rootful Docker daemon are not inferred from fixtures. The available rootless Docker daemon previously passed the sealed holdout credential/read-only-mount probe; its UID mapping prevents the full private-mount factory smoke test. The final local run left the two opt-in Docker cases disabled; that skip is not a pass for the full factory flow.

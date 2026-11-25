export const planPrompt = (
  brief: string,
) => `You are the planning agent of a Halvard factory run. This session is read-only: do not edit files, commit or run commands that write.

Read AGENTS.md, CLAUDE.md if present, and the code the brief touches. Then reply with only the plan, in Markdown, with exactly these level-two sections:

## Acceptance criteria
Numbered. Each is one observable behaviour plus the command or check that proves it.

## Plan
Short ordered steps that name the real files.

## Out of scope
What a builder might be tempted to do but must not.

## Assumptions
Decisions you made where the brief is ambiguous. Mark each product or business decision with "(product decision)".

If the brief cannot be planned, reply with a first line STATUS: BLOCKED followed by the reason.

BRIEF
${brief}`;

export const buildPrompt = (
  task: string,
  note: string,
) => `You are the implementing agent of a Halvard factory job. This is an unattended run. Nobody can answer questions or approve anything, and the guard denies commit, push and every approval request.

Task file: ${task}. Read it, AGENTS.md, CLAUDE.md if present and the halvard skill, then implement the task on the current branch. The task file holds the brief and the approved plan: follow the approved plan without stopping for another approval, and do not edit its section.

Keep the task notes current. Run the full gate with the command from your session context until it passes on your final tree.
Do not run the independent review, do not mark the task done and do not commit: the factory runner does those.
${note ? `\n${note}\n` : ''}
End your final message with a line "STATUS: READY" when the gate passes, or "STATUS: BLOCKED: <reason>" when you cannot finish.`;

// The agent's last STATUS line: READY, or BLOCKED with its reason.
export function agentStatus(text: string) {
  const line = text
    .trimEnd()
    .split('\n')
    .reverse()
    .find((entry) => /^\s*STATUS:/.test(entry));
  if (!line) return { ready: false, reason: 'the agent ended without a STATUS line' };
  const blocked = line.match(/^\s*STATUS:\s*BLOCKED:?\s*(.*)$/);
  if (blocked) return { ready: false, reason: blocked[1]!.trim() || 'blocked without a reason' };
  return /^\s*STATUS:\s*READY\s*$/.test(line)
    ? { ready: true, reason: '' }
    : { ready: false, reason: `unexpected status: ${line.trim()}` };
}

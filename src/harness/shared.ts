import type { HookResult, NativeHookOutput } from '../types.ts';

// The hook answer both harnesses read. Codex does not enforce ask, so it gets a denial that
// names the approval dialog tool.
export function standardOutput(
  event: string | undefined,
  result: HookResult,
  { askAsDeny = false, dialog = '' } = {},
): NativeHookOutput {
  if (result.decision) {
    // A host with an approval dialog tool names it first; the text approval always works.
    const reason = result.request
      ? `${result.reason}\n${dialog ? `To ask the user, call the ${dialog} tool with request ${result.request}; it shows them an approval dialog. Otherwise the user ` : 'To approve this one operation, '}send${dialog ? 's' : ''} exactly: approve halvard ${result.request}`
      : result.reason;
    return {
      hookSpecificOutput: {
        hookEventName: event,
        permissionDecision: askAsDeny && result.decision === 'ask' ? 'deny' : result.decision,
        permissionDecisionReason: reason,
      },
    };
  }
  if (result.context) {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: result.context } };
  }
  return {};
}

// Helpers for reading transcript lines, which every harness writes as JSON objects.
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];
  return value.flatMap((block) => {
    const text = object(block).text;
    return typeof text === 'string' ? [text] : [];
  });
}

export interface PendingSummary {
  id: string;
  session: string | null;
  at: number;
  expiresAt: number;
  harness: string | null;
  tool: string | null;
}
export function pendingRequests(
  events: readonly { kind: string; at: string; [key: string]: unknown }[],
  now: number,
): PendingSummary[];

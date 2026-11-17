// Shared by the CLI and Herdr. Events are history; one session can wait on only one
// request. Repeated delivery never creates a request or moves its original expiry.
export function pendingRequests(events, now) {
  const requests = new Map();
  const sessions = new Map();
  const answered = new Set();
  for (const e of events) {
    if (e.kind === 'outcome' && typeof e.request === 'string') {
      answered.add(e.request);
      requests.delete(e.request);
      continue;
    }
    if (e.kind !== 'ask' || typeof e.request !== 'string') continue;
    if (answered.has(e.request)) continue;
    const at = typeof e.issuedAt === 'number' ? e.issuedAt : Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    if (typeof e.session === 'string') {
      const previous = sessions.get(e.session);
      if (previous && previous !== e.request) {
        answered.add(previous);
        requests.delete(previous);
      }
      sessions.set(e.session, e.request);
    }
    if (!requests.has(e.request) && !answered.has(e.request)) {
      requests.set(e.request, {
        id: e.request, session: typeof e.session === 'string' ? e.session : null,
        at, expiresAt: typeof e.expiresAt === 'number' ? e.expiresAt : at + 600000,
        harness: typeof e.harness === 'string' ? e.harness : null,
        tool: typeof e.tool === 'string' ? e.tool : null,
      });
    }
  }
  return [...requests.values()].filter((r) => r.expiresAt > now).sort((a, b) => a.at - b.at);
}

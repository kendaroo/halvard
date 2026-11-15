// Halvard's run log, read for the watchtower. Halvard writes one JSON line per event to
// <data>/logs/<repo>/events.jsonl and <data>/logs/<repo>/<task>/events.jsonl; each has
// `at` (ISO time), `kind`, `harness`, `branch`, `task` and the kind's own fields.

// Approval requests expire after ten minutes, so "recent" means the same.
export const RECENT = 10 * 60 * 1000;
export const FEED = 20;

// One event per line; a torn line, a non-object or an unparseable time skips only itself.
export function parseEvents(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!event || typeof event !== "object" || typeof event.kind !== "string") continue;
    const time = typeof event.at === "string" ? Date.parse(event.at) : NaN;
    if (Number.isNaN(time)) continue;
    events.push({ ...event, time });
  }
  return events.sort((a, b) => a.time - b.time);
}

const granted = (e) => e.kind === "outcome" && (e.outcome === "approved" || e.outcome === "host-allowed");
const failed = (e) => (e.kind === "gate" && e.passed === false) || (e.kind === "review" && e.verdict === "blocked");
const passed = (e, kind) => e.kind === kind && (kind === "gate" ? e.passed === true : e.verdict === "pass");
// A failure on a task is settled by a pass on that task; one without a task, by a pass on its
// branch, whatever task that pass has since; one with neither, by a pass with neither.
const settles = (fail, pass) =>
  fail.task ? pass.task === fail.task : fail.branch ? pass.branch === fail.branch : !pass.task && !pass.branch;

// The recent problems nothing has settled since, oldest first. A failed gate or blocked review
// stays until a later pass of the same kind settles it; a denial stays until its session logs
// any later event (a request, an answer, a skill, a gate or a review). Allowed tool calls are
// not logged, so they do not settle a denial. Walking back from the newest event finds what
// came later in one pass. The log itself is never changed.
export function alarms(events, now) {
  const open = [];
  const passes = [];
  const sessions = new Set();
  for (let i = events.length - 1; i >= 0 && events[i].time >= now - RECENT; i--) {
    const e = events[i];
    if (failed(e)) {
      if (!passes.some((p) => passed(p, e.kind) && settles(e, p))) open.push(problem(e));
    } else if (e.kind === "deny" && !(e.session && sessions.has(e.session))) {
      open.push(problem(e));
    }
    if (passed(e, "gate") || passed(e, "review")) passes.push(e);
    if (e.session) sessions.add(e.session);
  }
  return open.reverse();
}

function problem(e) {
  const on = e.branch ? ` on ${e.branch}` : "";
  const text =
    e.kind === "gate"
      ? `the gate fell${on}${e.reason ? `: ${e.reason}` : ""}, and has not held since`
      : e.kind === "review"
        ? `the skald blocked round ${e.round ?? "?"}${on}, and no review has passed since`
        : `the guardian blocked ${e.harness ?? "an agent"}${e.tool ? ` (${e.tool})` : ""}; nothing logged from it since`;
  return { kind: e.kind, time: e.time, text };
}

// Whether the watchtower should show: only for a local repository that uses Halvard. While
// the focused folder's repository is still being looked up, null: nothing changes yet.
export function watchShown({ remote, root, halvard, settled }) {
  if (remote) return false;
  if (!settled) return null;
  return Boolean(root) && halvard === true;
}

// task: the id of the focused branch's task file, or null; the runes count its events.
export function summarize(events, now, task) {
  const day = new Date(now).toDateString();
  const today = events.filter((e) => new Date(e.time).toDateString() === day);
  const recent = events.filter((e) => e.time >= now - RECENT);
  const answered = new Set(events.filter((e) => e.kind === "outcome").map((e) => e.request));
  const open = recent.filter((e) => e.kind === "ask" && !answered.has(e.request)).length;
  const unsettled = alarms(events, now);
  const alarm = unsettled.at(-1) ?? null;
  const mood = alarm ? "alarmed" : open > 0 ? "watchful" : "calm";

  const gates = events.filter((e) => e.kind === "gate");
  let streak = 0;
  for (let i = gates.length - 1; i >= 0 && gates[i].passed === true; i--) streak++;

  const count = (test) => today.filter(test).length;
  const score = {
    blocked: count((e) => e.kind === "deny"),
    asked: count((e) => e.kind === "ask"),
    granted: count(granted),
    held: count((e) => e.kind === "gate" && e.passed === true),
    fell: count((e) => e.kind === "gate" && e.passed === false),
    firstRound: count((e) => e.kind === "review" && e.round === 1 && e.verdict === "pass"),
    reReviews: count((e) => e.kind === "review" && (e.round ?? 1) > 1),
  };

  const branches = verdicts(events);

  // The runes cast on this branch's task, else today; most cast first.
  const tally = new Map();
  for (const e of task ? events.filter((e) => e.task === task) : today) {
    if (e.kind === "skill" && typeof e.skill === "string") tally.set(e.skill, (tally.get(e.skill) ?? 0) + 1);
  }
  const skills = [...tally]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return { mood, alarm, alarms: unsettled.length, open, streak, score, branches, task, skills, feed: events.slice(-FEED).map(narrate) };
}

// The latest gate and review per branch, for the pane headers. Branch names are keys, so the
// object has no prototype: a branch called __proto__ or constructor is just a name.
export function verdicts(events) {
  const branches = Object.create(null);
  for (const e of events) {
    if (!e.branch || (e.kind !== "gate" && e.kind !== "review")) continue;
    const entry = (branches[e.branch] ??= {});
    if (e.kind === "gate") entry.gate = { passed: e.passed === true, at: e.time };
    else entry.review = { verdict: e.verdict, round: e.round ?? null, reviewer: e.reviewer ?? null, at: e.time };
  }
  return branches;
}

// Per Herdr terminal, the latest gate and review per branch from the chat now running in it:
// the session its newest session event names. A gate logs that chat as its session; a review
// logs its own key as session and the chat whose gate it checked as gateSession. A new chat in
// a pane starts with none, because its gate receipt is its own. Terminal ids are keys, so the
// object has no prototype.
export function terminalVerdicts(events) {
  const current = new Map();
  for (const e of events) {
    if (e.kind === "session" && typeof e.terminal === "string" && e.terminal) current.set(e.terminal, e.session ?? null);
  }
  const terminals = Object.create(null);
  for (const [terminal, session] of current) {
    const chat = (e) => (e.kind === "review" ? e.gateSession : e.session) === session;
    terminals[terminal] = verdicts(session ? events.filter(chat) : []);
  }
  return terminals;
}

// tone: "good", "bad", "warn", "info" or "saga", for the line's color.
export function narrate(e) {
  const who = e.harness ?? "an agent";
  const tool = e.tool ? ` (${e.tool})` : "";
  const request = (e.request ?? "?").slice(0, 6);
  const line = (tag, tone, text) => ({ time: e.time, tag, tone, text });
  switch (e.kind) {
    case "session":
      return line("enter", "info", `${who} entered the hall`);
    case "deny":
      return line("block", "bad", `the guardian blocked ${who}${tool}: ${e.reason ?? "denied"}`);
    case "ask":
      return line("ask", "warn", `${who} asks leave${e.tool ? ` for ${e.tool}` : ""}, request ${request}`);
    case "outcome":
      return line("word", granted(e) ? "good" : "warn", `request ${request} ${e.outcome ?? "answered"}${e.via ? ` via ${e.via}` : ""}`);
    case "gate":
      return e.passed === true
        ? line("gate", "good", `the gate held${e.seconds ? ` in ${e.seconds}s` : ""}`)
        : line("gate", "bad", `the gate fell: ${e.reason ?? "failed"}`);
    case "review": {
      const findings = Array.isArray(e.findings) ? e.findings : [];
      const blocking = findings.filter((f) => f?.severity === "blocking").length;
      const verb = e.verdict === "pass" ? "passed" : "blocked";
      return line(
        "skald",
        e.verdict === "pass" ? "good" : "bad",
        `${e.reviewer ?? "the skald"} ${verb} round ${e.round ?? "?"} with ${findings.length} finding${findings.length === 1 ? "" : "s"}${blocking ? ` (${blocking} blocking)` : ""}`,
      );
    }
    case "skill":
      return line("rune", "saga", `${who} cast the ${e.skill ?? "unknown"} rune`);
    case "task-start":
      return line("saga", "saga", `a new saga begins: ${e.task ?? "untitled"}`);
    case "task-handoff":
      return line("hand", "saga", `${e.task ?? "a task"} passes from ${e.from ?? "?"} to ${e.harness ?? "?"}`);
    case "task-done":
      return line("done", "saga", `${e.task ?? "a task"} is done; the saga is sung`);
    default:
      return line(e.kind.slice(0, 5), "info", e.kind);
  }
}

// A log file's events, parsing only what was appended since `before` (this function's last
// result for the file, or null). Only text up to the last newline counts: Halvard writes each
// line whole with its newline, so a line without one is still being written. A file that
// shrank or whose last read lines changed was rewritten, and is parsed again.
const SAMPLE = 512;
export function appendEvents(before, text) {
  const end = text.lastIndexOf("\n") + 1;
  const tail = text.slice(Math.max(0, end - SAMPLE), end);
  const kept =
    before && end >= before.end && text.slice(Math.max(0, before.end - SAMPLE), before.end) === before.tail;
  if (kept && end === before.end) return before;
  const events = kept ? before.events.concat(parseEvents(text.slice(before.end, end))) : parseEvents(text.slice(0, end));
  return { end, tail, events };
}

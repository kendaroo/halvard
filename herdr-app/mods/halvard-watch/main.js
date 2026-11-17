// The watchtower: Halvard's run log for the focused pane's repository. A mascot whose
// mood follows the guard, today's scoreboard, the skills cast on the task, a card for the
// branch's task, the last events by day behind a fold, and a button that opens the team's
// hall when the repository has a team. For the halvard-session pane headers it publishes, for
// every local repository a pane is open in, each branch's latest gate and review, and each
// Herdr terminal's from the chat now in it, as shared "halvard.status", and each pane
// folder's repository as shared "halvard.repos".

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, focused, panes, readTextFile, run, setShared, shared, spaces, theme, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { FEED, appendEvents, summarize, terminalVerdicts, verdicts, watchShown } from "./log.js";
import { readTeam, summon } from "./summon.js";
import { readTask } from "./task.js";
import { workflowView, attentionPane } from "./workflow.js";

const FACES = {
  calm: { eyes: "^   ^", mouth: " \\_/ ", says: "calm: nothing stirs in the hall" },
  watchful: { eyes: "-   o", mouth: " ___ ", says: null },
  alarmed: { eyes: "O   O", mouth: " !!! ", says: null },
};

// Text is cut at a word, with an ellipsis, to at most this many characters.
const clip = (text, max) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : cut.length)}…`;
};

// A tooltip is one line as wide as its text, so long text gets line breaks; all of it shows.
const wrapped = (text, width = 60) => {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line].join("\n");
};

const clock = (time) => {
  const d = new Date(time);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The saga's day headers: "Today", "Yesterday", else "Thu 12 Nov".
const dayLabel = (time, now) => {
  const d = new Date(time);
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

// The repository's real path, as Halvard writes it into the log folder's .repo marker.
async function repoRoot(cwd) {
  const r = await exec("sh", ["-c", 'top=$(git rev-parse --show-toplevel 2>/dev/null) && cd "$top" && pwd -P'], { cwd });
  return r.code === 0 ? r.stdout.trim() || null : null;
}

// Halvard names the folder after the repository, with a digest suffix when two
// repositories share a name; the marker decides.
async function logDir(logs, root) {
  const name = root.split("/").pop();
  let entries;
  try {
    entries = await fs.readdir(logs);
  } catch {
    return null;
  }
  for (const entry of entries.filter((e) => e === name || e.startsWith(`${name}-`))) {
    const marker = await readTextFile(`${logs}/${entry}/.repo`);
    if (marker?.trim() === root) return `${logs}/${entry}`;
  }
  return null;
}

// The task folders in a log folder.
async function subfolders(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => `${dir}/${entry.name}`);
}

// Each log file's last parse, so a change parses only the lines appended since.
const parsed = new Map();

// Every event in a log folder: the repository's file and one file per task. The streak,
// tallies and latest verdicts need the whole history, so every file is read, but only its
// new lines are parsed.
export async function readLog(dir) {
  const files = [`${dir}/events.jsonl`, ...(await subfolders(dir)).map((folder) => `${folder}/events.jsonl`)];
  const events = [];
  for (const file of files) {
    const read = appendEvents(parsed.get(file) ?? null, (await readTextFile(file)) ?? "");
    parsed.set(file, read);
    events.push(...read.events);
  }
  return events.sort((a, b) => a.time - b.time);
}

const holds = (root) => (pane) => pane.cwd === root || pane.cwd?.startsWith(`${root}/`);

export default class Watch extends View {
  init(_props, cx) {
    this.logs = null;
    this.cwd = undefined;
    // The folder whose repository lookup finished; while it differs from cwd, root still
    // names the last repository.
    this.shown = undefined;
    this.root = null;
    this.dir = null;
    // Whether the repository uses Halvard: it has a .halvard.json or a run log.
    this.halvard = false;
    // Whether this mod last showed (true) or hid (false) its block; undefined before the first.
    this.visible = undefined;
    this.team = null;
    this.task = null;
    this.taskKey = null;
    this.taskFor = null;
    this.polls = 0;
    this.sagaOpen = false;
    this.statsOpen = false;
    this.skillsOpen = false;
    this.guardianOpen = false;
    this.taskExpanded = false;
    this.status = null;
    this.statusFor = null;
    this.statusBusy = false;
    this.statusAttempt = null;
    this.statusWanted = null;
    this.statusLegacy = false;
    this.statusError = null;
    this.readError = null;
    this.events = [];
    // Log folders being watched, each with { root }; the entry is replaced when a folder is
    // watched again, so the watchers of an earlier entry stop.
    this.watched = new Map();
    // Repositories whose log folder is being looked up.
    this.finding = new Set();
    // The last summary rendered, reused while the events, the task and the half minute match.
    this.memo = null;
    // Each pane folder's repository root, or null outside one; looked up once per folder.
    this.roots = new Map();
    this.remote = false;
    this.message = null;
    this.summoning = false;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'printf %s "${HALVARD_DATA:-$HOME/.halvard}"']);
      this.logs = `${r.stdout}/logs`;
      this.follow(cx);
      this.discover(cx);
    });
    // .halvard.json and the task file change without a log event, so reread them every 10 s.
    // A pane's folder can change without a focus change, so the timer also follows it.
    cx.timer.every(2000, (cx) => {
      if (this.root && ++this.polls % 5 === 0) {
        this.refreshTeam(cx);
        this.refreshTask(cx);
        this.refreshStatus(cx);
      }
      this.follow(cx, true);
      this.discover(cx);
      // Hidden, the block keeps its timers, so this also shows it again.
      this.place();
    });
    // Moods and open requests age out after ten minutes.
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Render runs on every focus change, so it calls this; it starts work only when the
  // focused folder or branch differs from the one shown. Only the timer retries a
  // repository whose log folder is missing, so a lookup never sets off the next one.
  follow(cx, retry = false) {
    if (!this.logs) return;
    if (this.root && `${this.root}\n${this.branch()}` !== this.taskKey) this.refreshTask(cx);
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space);
    const remote = Boolean(space?.machine);
    const cwd = remote ? null : f?.cwd || space?.folder || null;
    if (remote !== this.remote) {
      this.remote = remote;
      cx.notify();
    }
    if (remote) return;
    if (!cwd) {
      // A mod pane has no folder; keep watching the last repository. Anything else without
      // one, such as a local space with no folder, has no repository to show.
      const modPane = Boolean(f?.pane) && !f.terminal;
      if (!modPane && this.cwd !== null) {
        this.cwd = null;
        this.shown = null;
        this.root = null;
        this.dir = null;
        this.halvard = false;
        this.team = null;
        this.events = [];
        cx.notify();
      }
      return;
    }
    if (cwd === this.cwd && !(retry && this.root && !this.dir)) return;
    this.cwd = cwd;
    cx.spawn(async (cx) => {
      try {
      const root = await repoRoot(cwd);
      if (this.cwd !== cwd) return;
      const dir = root ? await logDir(this.logs, root) : null;
      const team = root ? await readTeam(root) : null;
      const config = root ? (await readTextFile(`${root}/.halvard.json`)) != null : false;
      if (this.cwd !== cwd) return;
      this.halvard = Boolean(dir) || config;
      const changed = this.shown !== cwd || JSON.stringify(team) !== JSON.stringify(this.team);
      this.team = team;
      this.shown = cwd;
      if (root === this.root && dir === this.dir) {
        this.place();
        if (changed) cx.notify();
        return;
      }
      this.root = root;
      this.dir = dir;
      this.events = [];
      this.readError = null;
      this.status = null;
      this.statusFor = null;
      this.refreshTask(cx);
      if (dir) {
        const events = await readLog(dir);
        if (this.dir !== dir) return;
        this.events = events;
        this.publish(root, events);
        this.watch(cx, root, dir);
      }
      this.refreshStatus(cx);
      this.place();
      cx.notify();
      } catch (error) {
        if (this.cwd !== cwd) return;
        this.readError = `Cannot read this repository: ${String(error)}`;
        this.shown = cwd;
        this.root = null;
        this.dir = null;
        this.task = null;
        this.team = null;
        this.status = null;
        cx.notify();
      }
    });
  }

  // Read authoritative state through the trusted runner that logged this session. The
  // command has no model calls or writes. Older installations fall back to clearly
  // labeled historical events until restarted with a runner that supports status.
  refreshStatus(cx, force = false) {
    const root = this.root;
    const branch = this.branch();
    const key = `${root}\n${branch}`;
    if (!root) return;
    if (this.statusBusy) { this.statusWanted = key; return; }
    if (!force && this.statusAttempt?.key === key && Date.now() - this.statusAttempt.at < 5000) return;
    const session = [...this.events].reverse().find((e) => e.kind === "session" && typeof e.runner === "string" && e.runner.startsWith("/") && e.runner.endsWith("/bin/halvard.ts"));
    this.statusLegacy = !session;
    if (!session) { this.status = null; this.statusFor = key; this.statusError = null; return; }
    this.statusAttempt = { key, at: Date.now() };
    this.statusBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [session.runner, "status", "--json"], { cwd: root });
        if (`${this.root}\n${this.branch()}` !== key) return;
        if (r.code !== 0) throw new Error(r.stderr || r.stdout || "Status command failed");
        const status = JSON.parse(r.stdout);
        if (status.version !== 1 || status.root !== root || status.branch !== branch) throw new Error("Status belongs to another repository or branch");
        this.status = status;
        this.statusFor = key;
        this.statusError = null;
      } catch (error) {
        if (`${this.root}\n${this.branch()}` === key) {
          this.status = null;
          this.statusFor = key;
          this.statusError = `Live status unavailable: ${String(error)}`;
        }
      } finally {
        this.statusBusy = false;
        const wanted = this.statusWanted;
        this.statusWanted = null;
        if (wanted && wanted !== key) this.refreshStatus(cx);
        cx.notify();
      }
    });
  }

  // Shows the watchtower in a repository that uses Halvard and hides it elsewhere. It acts
  // only when that changes, so a panel the user shows or hides by hand stays so until then.
  place() {
    const shown = watchShown({
      remote: this.remote,
      root: this.root,
      halvard: this.halvard,
      settled: this.shown !== undefined && this.cwd === this.shown,
    });
    if (shown === null || shown === this.visible) return;
    this.visible = shown;
    run(shown ? "layout.show" : "layout.hide", { id: "watchtower" });
  }

  refreshTask(cx) {
    const root = this.root;
    const branch = this.branch();
    const key = `${root}\n${branch}`;
    this.taskKey = key;
    cx.spawn(async (cx) => {
      let task;
      try { task = await readTask(root, branch); }
      catch (error) {
        if (this.taskKey === key) { this.readError = `Task unavailable: ${String(error)}. Check task-file access and refresh workflow.`; cx.notify(); }
        return;
      }
      if (this.taskKey !== key) return;
      const changed = this.taskFor !== key || JSON.stringify(task) !== JSON.stringify(this.task);
      this.task = task;
      this.taskFor = key;
      if (changed) cx.notify();
      this.refreshStatus(cx);
    });
  }

  refreshTeam(cx) {
    const root = this.root;
    cx.spawn(async (cx) => {
      const team = await readTeam(root);
      if (this.root !== root || JSON.stringify(team) === JSON.stringify(this.team)) return;
      this.team = team;
      cx.notify();
    });
  }

  // Reads and watches the log of every local repository a pane is open in, so its pane
  // headers show verdicts before it is ever focused. A repository with no log folder yet is
  // checked again on the next poll.
  discover(cx) {
    if (!this.logs) return;
    const local = new Set(spaces().flatMap((s) => (s.machine ? [] : s.tabs.map((tab) => tab.id))));
    const open = panes().filter((p) => p.cwd && local.has(p.tab));
    const cwds = new Set(open.map((p) => p.cwd));
    // A folder no pane is in any more is forgotten, and looked up again if one returns.
    for (const cwd of [...this.roots.keys()]) if (!cwds.has(cwd)) this.roots.delete(cwd);
    for (const p of open) {
      if (this.roots.has(p.cwd)) continue;
      const cwd = p.cwd;
      this.roots.set(cwd, null);
      cx.spawn(async () => {
        const root = await repoRoot(cwd);
        if (!this.roots.has(cwd)) return;
        this.roots.set(cwd, root);
        this.share();
      });
    }
    const watching = new Set([...this.watched.values()].map((w) => w.root));
    for (const root of new Set(this.roots.values())) {
      if (!root || watching.has(root) || this.finding.has(root) || !panes().some(holds(root))) continue;
      this.finding.add(root);
      cx.spawn(async (cx) => {
        try {
          const dir = await logDir(this.logs, root);
          if (!dir || this.watched.has(dir)) return;
          this.publish(root, await readLog(dir));
          this.watch(cx, root, dir);
        } finally {
          this.finding.delete(root);
        }
      });
    }
    this.share();
  }

  // Pane headers match a pane to its repository by "halvard.repos", not by folder nesting.
  // Both shared maps keep only folders and repositories a pane is still in.
  share() {
    const repos = Object.fromEntries([...this.roots].filter(([, root]) => root));
    if (JSON.stringify(repos) !== JSON.stringify(shared("halvard.repos") ?? {})) setShared("halvard.repos", repos);
    const live = new Set([...Object.values(repos), this.root]);
    const current = shared("halvard.status") ?? {};
    const status = Object.fromEntries(Object.entries(current).filter(([root]) => live.has(root)));
    if (Object.keys(status).length !== Object.keys(current).length) setShared("halvard.status", status);
  }

  // One watcher per log folder and per task folder in it, kept after focus moves on so the
  // repository's pane headers stay current; they stop once no pane is open in the
  // repository. A folder watch may not see changes to files in its subfolders, where most
  // events land, so each task folder has its own; a change in any rereads the log, one read
  // at a time.
  watch(cx, root, dir) {
    if (this.watched.has(dir)) return;
    const entry = { root };
    this.watched.set(dir, entry);
    const folders = new Set();
    let reading = false;
    let again = false;
    const current = () => this.watched.get(dir) === entry;
    const reread = async (cx) => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        do {
          again = false;
          const events = await readLog(dir);
          if (!current()) return;
          this.publish(root, events);
          if (dir === this.dir) {
            this.events = events;
            this.readError = null;
            this.refreshStatus(cx);
            cx.notify();
          }
          for (const folder of await subfolders(dir)) follow(folder);
        } while (again);
      } catch (error) {
        if (dir === this.dir) { this.readError = `Run log unavailable: ${String(error)}`; cx.notify(); }
      } finally {
        reading = false;
      }
    };
    const follow = (folder) => {
      if (folders.has(folder)) return;
      folders.add(folder);
      cx.spawn(async (cx) => {
        for (;;) {
          try {
            await watchFolder(folder);
          } catch {
            // The log folder itself is gone; a later lookup may watch it again.
            if (folder === dir && current()) this.watched.delete(dir);
            break;
          }
          if (!current()) break;
          if (dir !== this.dir && !panes().some(holds(root))) {
            this.watched.delete(dir);
            break;
          }
          await reread(cx);
        }
        folders.delete(folder);
      });
    };
    follow(dir);
    cx.spawn(async () => {
      for (const folder of await subfolders(dir)) follow(folder);
    });
  }

  publish(root, events) {
    const current = shared("halvard.status") ?? {};
    const status = { ...current, [root]: { branches: verdicts(events), terminals: terminalVerdicts(events) } };
    if (JSON.stringify(status) !== JSON.stringify(current)) setShared("halvard.status", status);
  }

  // One summon at a time: a second would take the first one's new panes for its own.
  async summonHall(cx) {
    const root = this.root;
    if (!root || this.summoning) return;
    this.summoning = true;
    this.message = null;
    cx.notify();
    try {
      this.message = await summon(root, cx);
    } catch (error) {
      this.message = `Team Hall could not finish opening: ${String(error)}. Existing panes were preserved; retry Open / repair Team Hall.`;
    } finally {
      this.summoning = false;
    }
  }

  mascot(t, mood, s) {
    const face = FACES[mood];
    const color = mood === "alarmed" ? t.blocked : mood === "watchful" ? t.accent : t.done;
    // Alarmed names the newest problem still unsettled, and how many more there are.
    const more = s.alarms > 1 ? ` (+${s.alarms - 1} more)` : "";
    const says =
      face.says ??
      (mood === "alarmed"
        ? `alarmed: ${s.alarm?.text ?? "the guardian struck"}${more}`
        : `watchful: ${s.open === 1 ? "1 request awaits" : `${s.open} requests await`} your word`);
    // Text collapses ordinary spaces, so the art uses no-break spaces to keep its shape.
    const art = ["  .-----.  ", ` / ${face.eyes} \\ `, ` \\ ${face.mouth} / `, " /|||||||\\ "].map((line) =>
      line.replaceAll(" ", " "),
    );
    const head = v_flex()
      .flex_none()
      .px(8)
      .py(6)
      .rounded(8)
      .bg(t.raised)
      .font_family("JetBrains Mono")
      .text_size(13)
      .text_color(color)
      .children(art.map((line) => div().h(17).flex_none().whitespace_nowrap().child(line)))
      .when(mood === "alarmed", (el) => el.loop("opacity", { from: 0.45, to: 1, period: 900 }));
    return h_flex()
      .flex_none()
      .gap(12)
      .items_center()
      .child(head)
      .child(
        v_flex()
          .flex_1()
          .gap(3)
          .min_w(0)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Halvard keeps watch"))
          .child(div().text_size(12).text_color(color).child(says))
          .child(div().truncate().text_size(11.5).text_color(t.dim).child(this.root.split("/").pop() + (s.task ? `  ·  ${s.task}` : ""))),
      );
  }

  tile(t, label, value, color, tip) {
    return v_flex()
      .flex_1()
      .min_w(0)
      .px(8)
      .py(6)
      .rounded(6)
      .bg(t.raised)
      .when(Boolean(tip), (el) => el.id(`tile-${tip}`).tooltip(tip))
      .child(div().text_size(16).font_semibold().text_color(color).child(String(value)))
      .child(div().truncate().text_size(10.5).text_color(t.dim).child(label));
  }

  heading(t, text) {
    return div().flex_none().text_size(10.5).font_semibold().text_color(t.muted).child(text);
  }

  scoreboard(t, s) {
    const tile = (label, value, color) => this.tile(t, label, value, color, label);
    const row = (tiles) => h_flex().flex_none().gap(6).children(tiles);
    return v_flex()
      .flex_none()
      .gap(6)
      .child(this.heading(t, "TODAY"))
      .child(
        row([
          tile("blocked", s.score.blocked, t.blocked),
          tile("prompts shown", s.score.asked, t.accent),
          tile("granted", s.score.granted, t.done),
          tile("streak", s.streak, t.done),
        ]),
      )
      .child(
        row([
          tile("gates held", s.score.held, t.done),
          tile("gates fell", s.score.fell, t.blocked),
          tile("1st-round pass", s.score.firstRound, t.done),
          tile("re-reviews", s.score.reReviews, t.accent),
        ]),
      );
  }

  // Skill names run longer than the scoreboard's labels, so their tiles sit two to a row.
  runes(t, s) {
    const tiles = s.skills.map(({ name, count }) => this.tile(t, name.replace(/^halvard-/, ""), count, t.accent, name));
    const rows = [];
    for (let i = 0; i < tiles.length; i += 2) {
      rows.push(h_flex().flex_none().gap(6).children(tiles.length > i + 1 ? tiles.slice(i, i + 2) : [tiles[i], div().flex_1().px(8)]));
    }
    return v_flex()
      .flex_none()
      .gap(6)
      .child(this.heading(t, s.task ? "RUNES CAST ON THIS SAGA" : "RUNES CAST TODAY"))
      .when(rows.length === 0, (el) =>
        el.child(div().text_size(11.5).text_color(t.dim).child(s.task ? "No runes cast on this saga yet." : "No runes cast today.")),
      )
      .children(rows);
  }

  chip(t, text, color) {
    return div()
      .flex_none()
      .px(6)
      .h(18)
      .flex()
      .items_center()
      .rounded(5)
      .bg(color + "26")
      .text_size(10.5)
      .font_semibold()
      .text_color(color)
      .child(text);
  }

  taskCard(t, s, branch, task) {
    const v = Object.hasOwn(s.branches, branch) ? s.branches[branch] : {};
    const gate = v.gate
      ? this.chip(t, `Last gate ${v.gate.passed ? "passed" : "failed"} ${clock(v.gate.at)}`, v.gate.passed ? t.done : t.blocked)
      : this.chip(t, "no gate yet", t.dim);
    const review = v.review
      ? this.chip(
          t,
          `Last review${v.review.round ? ` r${v.review.round}` : ""} ${v.review.verdict === "pass" ? "passed" : "blocked"}`,
          v.review.verdict === "pass" ? t.done : t.blocked,
        )
      : this.chip(t, "no review yet", t.dim);
    return v_flex()
      .flex_none()
      .gap(6)
      .child(this.heading(t, "CURRENT TASK"))
      .child(
        v_flex()
          .id("task-card")
          .flex_none()
          .gap(6)
          .px(10)
          .py(8)
          .rounded(6)
          .bg(t.raised)
          .tooltip(wrapped(`${task.title}\n${task.file}\n${task.next ?? ""}`))
          .on_click((_e, cx) => { this.taskExpanded = !this.taskExpanded; cx.notify(); })
          .child(div().max_h(this.taskExpanded ? 96 : 40).when(this.taskExpanded, (el) => el.overflow_y_scrollbar()).when(!this.taskExpanded, (el) => el.overflow_hidden()).text_size(13).font_semibold().text_color(t.foreground).child(this.taskExpanded ? task.title : clip(task.title, 80)))
          .child(div().truncate().text_size(11.5).text_color(t.dim).child(branch + (task.status ? `  ·  ${task.status}` : "")))
          .child(h_flex().flex_wrap().gap(6).child(gate).child(review))
          .when(Boolean(task.next), (el) =>
            // About two lines of the panel's width; the tooltip holds the rest.
            el.child(div().max_h(36).overflow_hidden().text_size(11.5).text_color(t.muted).child(clip(`next: ${task.next}`, 80))),
          ),
      );
  }

  // One saga line; a long reason is cut to two lines with an ellipsis, and hovering shows it all.
  line(t, line, id) {
    const tone = { good: t.done, bad: t.blocked, warn: t.accent, info: t.working, saga: t.ansi5 ?? t.accent };
    return h_flex()
      .id(id)
      .gap(8)
      .py(3)
      .items_start()
      .text_size(11.5)
      .tooltip(wrapped(line.text))
      .child(div().flex_none().w(40).whitespace_nowrap().font_family("JetBrains Mono").text_color(t.dim).child(clock(line.time)))
      .child(div().flex_none().w(46).whitespace_nowrap().font_semibold().text_color(tone[line.tone]).child(line.tag.toUpperCase()))
      .child(div().flex_1().min_w(0).max_h(36).overflow_hidden().text_color(t.foreground).child(clip(line.text, 56)));
  }

  // Closed, the saga shows its newest line; open, every line under its day.
  saga(t, s) {
    const now = new Date();
    const lines = [...s.feed].reverse();
    const rows = [];
    if (this.sagaOpen) {
      let day = null;
      lines.forEach((line, i) => {
        const label = dayLabel(line.time, now);
        if (label !== day) {
          day = label;
          rows.push(div().flex_none().pt(rows.length ? 8 : 2).pb(2).text_size(10.5).font_semibold().text_color(t.dim).child(label));
        }
        rows.push(this.line(t, line, `feed-${i}`));
      });
    } else if (lines.length) {
      rows.push(div().flex_none().text_size(10.5).text_color(t.dim).child(dayLabel(lines[0].time, now)));
      rows.push(this.line(t, lines[0], "feed-newest"));
    }
    const toggle = (_e, cx) => {
      this.sagaOpen = !this.sagaOpen;
      cx.notify();
    };
    // Closed, the whole block opens it; open, only the header folds it, so lines stay hoverable.
    const head = h_flex()
      .id("saga-fold")
      .flex_none()
      .gap(8)
      .items_center()
      .when(this.sagaOpen, (el) => el.on_click(toggle))
      .child(svg(`mods/workspace-chrome/chevron-${this.sagaOpen ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))
      .child(div().text_size(10.5).font_semibold().text_color(t.muted).child("EVENT FEED / SAGA"))
      .child(div().flex_1().text_size(10.5).text_color(t.dim).child(lines.length === FEED ? `last ${FEED} events` : `${lines.length} ${lines.length === 1 ? "event" : "events"}`))
      .child(div().text_size(10.5).text_color(t.dim).child(this.sagaOpen ? "fold" : "unfold"));
    return v_flex()
      .id("saga")
      .flex_none()
      .gap(4)
      .px(10)
      .py(8)
      .rounded(6)
      .bg(t.raised)
      .when(!this.sagaOpen, (el) => el.hover((st) => st.bg(t.hover)).on_click(toggle))
      .child(head)
      .children(rows);
  }

  button(t) {
    const base = div()
      .id("summon-hall")
      .flex_none()
      .px(10)
      .py(6)
      .rounded(6)
      .bg(t.solid)
      .text_color(t.solid_foreground)
      .text_size(12)
      .font_semibold();
    if (this.summoning) return base.opacity(0.5).child("Opening Team Hall…");
    return base
      .hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => {
        cx.spawn(async (cx) => {
          await this.summonHall(cx);
          cx.notify();
        });
      })
      .child("Open / repair Team Hall");
  }

  fold(t, title, field, content) {
    return v_flex().flex_none().gap(6)
      .child(h_flex().id(`fold-${field}`).gap(6).on_click((_e, cx) => { this[field] = !this[field]; cx.notify(); })
        .child(div().text_color(t.accent).child(this[field] ? "▾" : "▸"))
        .child(this.heading(t, title)))
      .when(this[field], (el) => el.child(content));
  }

  workflowCard(t, s, view) {
    const pane = attentionPane(this.events, panes(), this.root, shared("halvard.repos") ?? {}, view.actor, s.pending, this.branch());
    const alert = view.blocker || s.open > 0;
    return v_flex().flex_none().gap(6).p(10).rounded(6).bg(t.raised)
      .child(div().text_size(13).font_semibold().text_color(alert ? t.blocked : t.foreground).child(view.stage))
      .when(Boolean(view.actor), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(`Responsible: ${view.actor}`)))
      .when(Boolean(view.blocker), (el) => el.child(div().text_size(12).text_color(t.blocked).child(view.blocker ?? "")))
      .child(div().id("workflow-next").tooltip(wrapped(view.next)).text_size(12).text_color(t.foreground).child(`Next: ${view.next}`))
      .when(Boolean(view.command), (el) => el.child(div().id("workflow-command").tooltip(wrapped(view.command ?? "")).text_size(11).text_color(t.muted).child(view.command ?? "")))
      .child(div().text_size(10.5).text_color(t.dim).child(view.verified ? `Checked ${clock(Date.parse(view.at))} · gate ${view.gate.status} · review ${view.review.status}` : "Historical events · current-tree verification unavailable"))
      .when(this.statusLegacy, (el) => el.child(div().text_size(11.5).text_color(t.muted).child("This session uses an older Halvard install. Update Halvard and restart the agent to enable live status.")))
      .child(div().id('refresh-workflow').tooltip('Refresh current task and verification status now').text_size(11.5).text_color(t.accent)
        .on_click((_e, cx) => { this.refreshTask(cx); this.refreshStatus(cx, true); cx.notify(); }).child(this.statusBusy ? 'Checking workflow…' : 'Refresh workflow'))
      .when(Boolean(pane), (el) => el.child(div().id("focus-responsible").px(8).py(5).rounded(5).bg(t.solid).text_color(t.solid_foreground).text_size(12)
        .on_click(() => run("pane.focus", { pane })).child("Focus responsible pane")));
  }

  teamCard(t) {
    const roles = shared("halvard.roles") ?? {};
    const repos = shared("halvard.repos") ?? {};
    const open = panes().filter((p) => Object.hasOwn(repos, p.cwd ?? "") ? repos[p.cwd] === this.root : p.cwd === this.root);
    const rows = ["lead", "dev", "reviewer", "investigator"].filter((role) => this.team[role]).map((role) => {
      const p = open.find((pane) => roles[pane.pane] === role);
      const label = { lead: "Lead · Jarl", dev: "Developer · Smith", reviewer: "Reviewer · Skald", investigator: "Investigator · Seer" }[role];
      return h_flex().id(`team-${role}`).gap(6).text_size(11.5)
        .when(Boolean(p), (el) => el.on_click(() => run("pane.focus", { pane: p.pane })))
        .child(div().flex_1().text_color(t.muted).child(`${label}: ${this.team[role]}`))
        .child(div().text_color(!p || p.status === "blocked" ? t.blocked : t.foreground).child(p ? p.status ?? "status unknown" : "Missing / unassigned"));
    });
    return v_flex().flex_none().gap(6).child(this.heading(t, "TEAM HALL")).children(rows).child(this.button(t))
      .when(Boolean(this.message), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.message ?? "")));
  }

  quiet(t, text) {
    return v_flex()
      .size_full()
      .p(16)
      .gap(8)
      .bg(t.surface)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Halvard keeps watch"))
      .child(div().text_size(12).text_color(t.dim).child(text));
  }

  render(cx) {
    this.follow(cx);
    const t = theme();
    if (this.remote) return this.quiet(t, "The watchtower reads this computer's run log; the focused space lives on another machine.");
    if (!this.root) return this.quiet(t, this.readError ?? "Focus a terminal inside a Git repository to watch its Halvard run log.");
    const branch = this.branch();
    // Until the focused folder's repository is known, root may be the last one, even on a
    // branch of the same name; its task card and its hall wait.
    const settled = this.cwd === this.shown;
    // The task file decides the task, so the card and the runes always name the same one.
    const task = settled && this.taskFor === `${this.root}\n${branch}` ? this.task : null;
    const s = this.summary(task?.file.replace(/\.md$/, "") ?? null);
    const key = `${this.root}\n${branch}`;
    const stale = this.statusFor === key && this.status?.checkedAt && Date.now() - Date.parse(this.status.checkedAt) > 30000;
    const status = this.statusFor === key && !stale ? this.status : null;
    const view = workflowView(this.events, branch, task, status, this.readError || (this.statusFor === key ? this.statusError : null) || (stale ? "The last status check is stale." : null), !settled);
    return v_flex()
      .id("halvard-watch").size_full().p(12).gap(10).bg(t.surface)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().text_size(14).font_semibold().text_color(t.accent).child("ᛉ Halvard Watchtower"))
        .child(div().text_size(10.5).text_color(t.dim).child(s.mood)))
      .when(Boolean(task), (el) => el.child(this.taskCard(t, s, branch, task)))
      .child(this.workflowCard(t, s, view))
      .child(v_flex().flex_1().overflow_y_scrollbar().gap(12)
        .when(settled && Boolean(this.team), (el) => el.child(this.teamCard(t)))
        .when(!this.dir, (el) => el.child(div().text_size(12).text_color(t.muted).child("No run log yet. Start a Halvard session in this repository; use doctor --human to check readiness.")))
        .when(Boolean(this.dir), (el) => el.child(this.saga(t, s)))
        .child(this.fold(t, "SKILLS / RUNES", "skillsOpen", this.runes(t, s)))
        .child(this.fold(t, "TODAY’S TOTALS", "statsOpen", this.scoreboard(t, s)))
        .child(this.fold(t, "THE GUARDIAN", "guardianOpen", this.mascot(t, s.mood, s))));
  }

  // Render runs on every focus change and hover; the summary changes only with the events,
  // the task, and time, which moods and today's tallies follow to the half minute.
  summary(task) {
    const now = Date.now();
    const key = `${task}\n${Math.floor(now / 30000)}`;
    if (this.memo?.events !== this.events || this.memo.key !== key) {
      this.memo = { events: this.events, key, value: summarize(this.events, now, task) };
    }
    return this.memo.value;
  }

  branch() {
    const f = focused();
    return panes().find((p) => p.pane === f?.pane)?.branch ?? spaces().find((s) => s.id === f?.space)?.branch ?? null;
  }
}

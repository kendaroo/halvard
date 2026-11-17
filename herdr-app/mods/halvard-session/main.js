// A pane header for the halvard layout. Shows the pane's team role when "Summon the hall"
// opened it (shared "halvard.roles"), else the program; the agent's status; and for a
// repository pane its branch with the latest gate and review of its chat from the run log (shared
// "halvard.status", by repository, and "halvard.repos", each pane folder's repository, both
// written by halvard-watch). Buttons split, zoom and close the pane.
// Props from the app: { pane, terminal }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, shared, theme } from "herdr";

const ROLE = { lead: "lead", dev: "dev", reviewer: "reviewer", investigator: "investigator" };
const LORE = { lead: "Jarl", dev: "Smith", reviewer: "Skald", investigator: "Seer" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "13:22" today, else "12 Nov".
const clock = (time) => {
  const d = new Date(time);
  if (d.toDateString() !== new Date().toDateString()) return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// The latest gate and review on this pane's branch, from the repository Git resolved for
// its folder, so a nested repository never shows its parent's verdicts. A pane whose
// terminal started a Halvard session shows only that chat's verdicts, so a new chat never
// wears the last one's gate; any other pane shows the branch's.
function verdicts(p) {
  if (!p.cwd || !p.branch) return null;
  const root = (shared("halvard.repos") ?? {})[p.cwd];
  const entry = root ? (shared("halvard.status") ?? {})[root] : null;
  if (!entry) return null;
  // Terminal ids and branch names are keys; only the entry's own ones count, not Object's.
  const terminals = entry.terminals ?? {};
  const branches = p.terminal && Object.hasOwn(terminals, p.terminal) ? terminals[p.terminal] : entry.branches ?? {};
  return Object.hasOwn(branches, p.branch) ? branches[p.branch] : null;
}

export default class Session extends View {
  init() {
    this.hovered = false;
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

  button(t, id, name, command, args) {
    return div()
      .id(id)
      .tooltip(`${name.replaceAll("-", " ")} · also available in the command palette`)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${name}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = panes().find((pane) => pane.pane === props()?.pane);
    if (!p) return div();
    const pane = p.pane;
    const role = ROLE[(shared("halvard.roles") ?? {})[pane]];
    // Until a program sets a title, the title is the terminal's id, which names nothing.
    const title = p.title === p.terminal ? null : p.title;
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const v = verdicts(p);
    const evidence = [
      v?.gate ? `Last gate: ${v.gate.passed ? "passed" : "failed"} ${clock(v.gate.at)}` : "No gate recorded",
      v?.review ? `Last review: ${v.review.verdict} ${clock(v.review.at)}${v.review.round ? `, round ${v.review.round}` : ""}` : "No review recorded",
      "Historical results; use Halvard status for current-tree verification.",
    ].join("\n");
    return h_flex()
      .id(`halvard-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(role), (el) => el.child(div().id(`role-${pane}`).tooltip(LORE[role] ?? role).child(this.chip(t, (role ?? "").toUpperCase(), t.accent))))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().id(`program-${pane}`).tooltip(name).flex_none().truncate().max_w(100).font_medium().text_color(t.foreground).child(name))
      .when(p.status === "blocked", (el) => el.child(this.chip(t, "Needs you", t.blocked)))
      .when(p.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(p.status === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .child(div().id(`branch-${pane}`).tooltip(p.branch ?? "No branch").flex_1().min_w(0).truncate().text_color(t.dim).child(p.branch ?? ""))
      .when(Boolean(v?.gate || v?.review), (el) => el.child(div().id(`evidence-${pane}`).tooltip(evidence)
        .child(this.chip(t, `Last ${v?.gate ? `G${v.gate.passed ? "✓" : "×"}` : "G—"} ${v?.review ? `R${v.review.verdict === "pass" ? "✓" : "×"}` : "R—"}`,
          v?.gate?.passed === false || v?.review?.verdict === "blocked" ? t.blocked : t.muted))))
      .when(this.hovered, (el) =>
        el
          .child(this.button(t, `hh-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `hh-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
          .child(this.button(t, `hh-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
          .child(this.button(t, `hh-x-${pane}`, "close", "pane.close", { pane })),
      );
  }
}

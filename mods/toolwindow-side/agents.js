// Changed from `sheet-side` in Herdr 0.1.21 (Apache License 2.0, see /NOTICE): draws the agents
// under their space, on two lines each.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { place as placeOf } from "./spaces.js";
import { agents, terminals, panes, focused, spaces, home, hc, openOverlay, run, setAgentOrder, window, layoutOptions } from "herdr";

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
export const mostUrgent = list => list.reduce((top, status) => urgency(status) > urgency(top) ? status : top, null);
const WORDS = { blocked: "Needs you", working: "Working", done: "Done", idle: "Idle" };
export const cardBg = t => t.surface;
// A space's color, faint: the agent in use, letter tiles, count badges and the card's edge.
export const tint = (color, alpha) => /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : color;

// Keep the same title rules as the shipped Agents list.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = a.pane_name ? a.pane_name : tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

// A title for two lines of `cols` letters, ending in "…" when it's longer. Text widths can't be
// measured here, so this goes by the usual letter; the row cuts what is still too long.
export function twoLines(text, cols) {
  let line = 1, used = 0, out = "";
  for (const word of text.split(/(?<=\s)/)) {
    if (used && used + word.trimEnd().length > cols) { line++; used = 0; }
    const room = (3 - line) * cols - used;
    if (line > 2 || word.trimEnd().length > room) {
      const rest = line > 2 ? "" : [...word].slice(0, Math.max(0, room - 1)).join("");
      return `${(out + rest).trimEnd()}…`;
    }
    out += word; used += word.length;
    while (used > cols && line < 2) { line++; used -= cols; }
  }
  return out;
}

// Agents idle for this long share one line at the end of their card.
const QUIET = 3600000;
// Space id -> true while its quiet agents are shown. Read fresh, like the helper folds.
function quietChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("quiet.open") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

export function mark(t, status, compact = false) {
  if (status === "blocked") return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

// A terminal that works outside its space's folder says where. That folder is the space's first
// terminal's, as on its card: the one it was made in may be long out of date.
const plain = path => (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").replace(/^[A-Za-z]:.*/, x => x.toLowerCase());
function elsewhere(cwd, folder) {
  const at = plain(cwd), base = plain(folder);
  // Everything is in the home folder, so there only the folder itself counts.
  return !at || !base || at === base || (base !== plain(home()) && at.startsWith(`${base}/`)) ? null : cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
}

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      // Herdr's own time when it has one; else when this list saw it change.
      const same = (previous?.s ?? previous?.status) === status, at = a.since ?? (same ? previous.at : now);
      if (same && previous.at === at) continue;
      this.changed[a.address] = { s: status, at };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  row(t, a, { label, detail }, members, now, folded, forced, fill, width) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const duration = age(now - this.changed[a.address].at);
    const away = spaces().some(s => s.tabs.some(c => c.id === a.tab && c.settled && !c.active));
    const ps = panes(), own = spaces().find(s => s.id === a.space);
    const folder = own ? elsewhere(ps.find(p => p.pane === a.pane)?.cwd, placeOf(own, ps)) : null;
    const pic = appIcon(a.program, 16, t);
    const tone = a.status === "idle" ? t.dim : t[a.status] ?? t.dim;
    const title = detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label);
    // What the icon, the paddings and the marks beside the title leave, in letters.
    const cols = Math.max(12, Math.floor((width - 78 - (a.pinned ? 16 : 0) - (members.length ? 32 : 0)) / 6.6));
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    return h_flex().id(`agent-${a.address}`).relative().min_h(42).py(5).px(6).gap(10).rounded(7).flex_none().items_center()
      .when(a.focused, el => el.bg(tint(fill, "29")))
      .when(!a.focused && a.status === "blocked", el => el.bg(tint(t.blocked, "1a")))
      .when(!a.focused, el => el.hover(s => s.bg(t.hover))).cursor_pointer()
      .tooltip([a.space_name, title, folder && `works in ${folder}`].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .when(this.drag?.over && this.drag.terminal === a.address, el => el.opacity(0.5))
      .on_mouse_down("left", () => { this.drag = { terminal: a.address, space: a.space, over: null }; })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .on_mouse_down("right", () => openOverlay({ mod: "toolwindow-side", kind: "popup", width: 216, height: 320,
        props: { menu: "agent", agent: a.address, pinned: Boolean(a.pinned) } }))
      .child(h_flex().id(`agent-icon-${a.address}`).relative().size(28).flex_none().items_center().justify_center().rounded(8).bg(t.hover)
        .child(pic ?? svg("mods/workspace-chrome/terminal.svg").size(14).text_color(t.muted))
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))
        .child(div().absolute().right(-3).bottom(-3).size(11).rounded_full().border(2).border_color(cardBg(t)).bg(tone)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().min_w(0).items_start().gap(5)
          .child(div().min_w(0).whitespace_normal().max_h(34).overflow_hidden().line_height(1.3).text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(twoLines(title, cols)))
          .when(a.pinned, el => el.child(svg("mods/workspace-chrome/pin.svg").size(11).mt(3).flex_none().text_color(t.dim))))
        // The pin sits on this line, so pointing at a row never wraps its title anew.
        .child(h_flex().h(14).min_w(0).items_center().gap(4)
          .child(div().flex_1().min_w(0).truncate().line_height(1.3).text_size(11).text_color(tone)
            .when(a.status === "blocked", el => el.font_medium())
            .child([WORDS[a.status], duration, away && "Hidden", folder].filter(Boolean).join(" · ")))
          .when(this.hovered === a.address, el => el.child(this.pin(t, a)))))
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
        .text_size(11.5).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
        .when(!forced, btn => btn.h(18).px(3).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))));
  }

  pin(t, a) {
    return div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(a.pinned ? "Unpin" : "Pin to the top of its space")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.togglePin(a, cx);
      })
      .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13));
  }

  // Opens the next agent that needs you, in the order of the list, starting over after the last.
  nextWaiting() {
    const list = this.waiting ?? [], at = list.indexOf(focused()?.pane);
    if (list.length) run("pane.focus", { pane: list[(at + 1) % list.length] });
  }

  // "3 idle": a click shows or hides them.
  quietRow(t, space, count, open) {
    return h_flex().id(`quiet-${space}`).h(26).px(6).gap(10).rounded(7).flex_none().items_center().cursor_pointer()
      .text_size(11.5).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(`Idle for over an hour. Click to ${open ? "hide" : "show"} them.`)
      .on_click((_e, cx) => {
        // Spaces that are gone leave with the next click.
        const live = new Set(spaces().map(s => s.id)), next = Object.fromEntries(Object.entries(quietChoices()).filter(([id]) => live.has(id)));
        if (open) delete next[space]; else next[space] = true;
        localStorage.setItem("quiet.open", JSON.stringify(next));
        cx.notify();
      })
      .child(h_flex().w(28).flex_none().justify_center().child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11)))
      .child(`${count} idle`);
  }

  // A terminal without an agent, in a hidden tab: it has no other place to come back from.
  hiddenRow(t, tab, lead, rail, space) {
    const live = clean(lead.title), name = tab.named ? tab.name : live && live !== lead.terminal && !/^[~/]|^[A-Za-z]:\\/.test(lead.title) ? live : lead.program?.name ?? "Terminal";
    const show = () => run("tab.select", { id: tab.id });
    const pic = (appIcon(lead.program, rail ? 13 : 16, t) ?? svg("mods/workspace-chrome/terminal.svg").size(14).text_color(t.muted));
    const box = h_flex().id(`hidden-${tab.id}`).rounded(7).flex_none().items_center().cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip(`${name} · hidden, click to show`).on_click(show)
      .on_mouse_down("right", () => openOverlay({ mod: "toolwindow-side", kind: "popup", width: 216, height: 320, props: { menu: "hidden", tab: tab.id } }));
    if (rail) return h_flex().flex_none().justify_center().child(box.w(36).h(24).justify_center().child(pic));
    return box.min_h(42).py(5).px(6).gap(10)
      .when(this.drag?.over && this.drag.terminal === lead.terminal, el => el.opacity(0.5))
      .on_mouse_down("left", () => { this.drag = { terminal: lead.terminal, space, over: null }; })
      .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(8).bg(t.hover).child(pic))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().min_w(0).truncate().line_height(1.3).text_color(t.muted).child(name))
        .child(div().h(14).line_height(1.3).text_size(11).text_color(t.dim).child("Hidden")));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, fill) {
    const pic = appIcon(k.program, 14, t);
    return h_flex().id(`helper-${parent}-${k.address}`).h(26).pl(20).pr(6).rounded(7).flex_none().items_center()
      .when(k.address === shown, el => el.bg(tint(fill, "29"))).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(mark(t, status, true));
  }

  // Space id -> { rows, count, status, tally }: the agents drawn under each space. `order`: the spaces as listed; `fills`: their colors.
  bySpace(t, rail, order, fills, width) {
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const status = a => [a.status, ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    const at = new Map(order.map((id, i) => [id, i]));
    const place = a => at.get(a.space) ?? order.length;
    const asks = a => Number(status(a) === "blocked");
    // Quiet ones: idle with all their helpers, not pinned. One alone keeps its row.
    const shownQuiet = quietChoices(), still = new Map();
    for (const a of list) {
      if (a.pinned || nested.has(a.address) || status(a) !== "idle" || now - this.changed[a.address].at < QUIET) continue;
      // Folded, the one in use stays in sight.
      if (a.focused && !shownQuiet[a.space]) continue;
      still.set(a.space, [...(still.get(a.space) ?? []), a.address]);
    }
    const quiet = new Set([...still.values()].filter(l => l.length > 1).flat());
    // In a space, by activity and not by tab: those that need you, pinned ones, working ones, the
    // latest to finish, then the quiet ones. A finished one keeps its place once it's been seen.
    const works = a => Number(status(a) === "working"), latest = a => this.changed[a.address].at;
    const ordered = list.filter(a => a.pinned || !nested.has(a.address)).map((a, i) => ({ a, i }))
      .sort((x, y) => place(x.a) - place(y.a) || asks(y.a) - asks(x.a) || Number(Boolean(y.a.pinned)) - Number(Boolean(x.a.pinned))
        || Number(quiet.has(x.a.address)) - Number(quiet.has(y.a.address)) || works(y.a) - works(x.a)
        || latest(y.a) - latest(x.a) || x.i - y.i).map(({ a }) => a);
    setAgentOrder(ordered.map(a => a.address));
    this.waiting = [...new Set([...ordered, ...list])].filter(a => a.status === "blocked").map(a => a.pane);
    const titles = labelsFor(ordered), shown = focused()?.agent, choices = helperChoices(), out = new Map();
    for (const a of ordered) {
      if (!out.has(a.space)) out.set(a.space, { agents: [], rows: [], count: 0, status: null, focused: -1 });
      out.get(a.space).agents.push(a);
    }
    for (const group of out.values()) {
      group.count = group.agents.length;
      const states = group.agents.map(status);
      group.status = mostUrgent(states);
      group.tally = ["blocked", "working", "done"].map(s => [s, states.filter(x => x === s).length]).filter(([, n]) => n);
      group.agents.forEach((a, i) => {
        if (!rail && quiet.has(a.address)) {
          const open = Boolean(shownQuiet[a.space]), all = still.get(a.space);
          if (!quiet.has(group.agents[i - 1]?.address)) group.rows.push(this.quietRow(t, a.space, all.length, open));
          if (!open) return;
        }
        if (a.focused) group.focused = group.rows.length;
        // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
        if (rail) {
          group.rows.push(h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(24).px(1).gap(3)
            .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .tooltip(`${a.space_name} · ${titles.get(a.address).label}`).on_click(() => run("pane.focus", { pane: a.pane }))
            .child(h_flex().flex_1().min_w(0).justify_end().child(appIcon(a.program, 13, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
            .child(mark(t, a.status, true))));
          return;
        }
        const kids = helpers.get(a.address), fill = fills.get(a.space) ?? t.accent;
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        group.rows.push(this.row(t, a, titles.get(a.address), kids, now, folded, forced, fill, width),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, fill))));
      });
    }
    const everyPane = panes();
    for (const s of spaces()) for (const tab of s.tabs) {
      if (!tab.settled || tab.active) continue;
      const own = everyPane.filter(p => p.tab === tab.id), lead = own.find(p => p.terminal);
      if (!lead || own.some(p => p.terminal && listed.has(p.terminal))) continue;
      if (!out.has(s.id)) out.set(s.id, { agents: [], rows: [], count: 0, status: null, focused: -1, tally: [] });
      out.get(s.id).rows.push(this.hiddenRow(t, tab, lead, rail, s.id));
    }
    return out;
  }
}

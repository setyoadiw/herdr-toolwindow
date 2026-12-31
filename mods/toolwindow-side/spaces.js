// Changed from `sheet-side` in Herdr 0.1.21 (Apache License 2.0, see /NOTICE): each space is a
// card with its agents in it (agents.js).
// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now: branch, ahead/behind, changed files. Click to
// switch, right-click for its menu, drag to reorder.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { cardBg, mark, mostUrgent, tint } from "./agents.js";
import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;
// Repos whose changed files are counted together: this reads the whole folder, so fewer.
const COUNTS_AT_ONCE = 2;
// The same question the Git panel asks, so both show the same number.
const STATUS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"];
// "?? folder/" is a repository of its own, such as a worktree: not a change here.
export const countFiles = out => out.split("\0").filter(e => e && !(e.startsWith("??") && e.endsWith("/"))).length;
// The Git panel's last answer for a repo while it's recent; null without that panel.
const fromGitPanel = (top, on) => globalThis.gitConsole?.repo?.recent?.(top, on) ?? null;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.files = {}; // location key -> { count, seen, cost, at }: its changed files
    this.toCount = new Set(); // locations whose files to count next
    this.counting = 0;
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.closed = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]")); } catch { this.closed = new Set(); }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    const news = this.hearGitPanel();
    if (news || sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      delete this.files[k];
      this.toCount.delete(k);
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // While the Git panel watches a repo, its answers are used as they come. True when a number changed.
  hearGitPanel() {
    let news = false;
    for (const [key, g] of Object.entries(this.git)) {
      const out = g && fromGitPanel(g.top, JSON.parse(key)[0]), was = this.files[key];
      if (typeof out !== "string" || out === was?.seen) continue;
      const count = countFiles(out);
      this.files[key] = { ...was, count, seen: out };
      if (count !== was?.count) news = true;
    }
    return news;
  }

  // Counts changed files apart from the branch, which must not wait for a big folder.
  countLater(key, cx) {
    this.toCount.add(key);
    if (this.counting >= COUNTS_AT_ONCE) return;
    this.counting++;
    cx.spawn(async cx => {
      try {
        while (this.toCount.size) {
          const [key] = this.toCount;
          this.toCount.delete(key);
          const g = this.git[key], was = this.files[key], began = Date.now(), [on] = JSON.parse(key);
          // A slow one is counted less often: at most a fifth of the time goes to it.
          if (!g || fromGitPanel(g.top, on) !== null || (was?.cost > 1000 && began - was.at < was.cost * 5)) continue;
          try {
            const r = await exec("git", STATUS, { cwd: g.top, on });
            if (!this.git[key]) continue;
            const at = Date.now();
            // Unknown isn't "none": no number then.
            this.files[key] = { count: r.code === 0 ? countFiles(r.stdout) : null, seen: null, cost: at - began, at };
          } catch { if (this.git[key]) this.files[key] = { count: null, seen: null, cost: Date.now() - began, at: Date.now() }; }
          if (this.files[key]?.count !== was?.count) cx.notify();
        }
      } finally { this.counting--; }
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, top, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      this.countLater(key, cx);
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    openOverlay({ mod: "toolwindow-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null, files: this.files[key]?.count ?? 0 };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors, agentList, width) {
    this.agentList = agentList;
    const rows = this.ordered(sp, ms), groups = agentList.bySpace(t, collapsed, rows.map(r => r.w.id),
      new Map(rows.map(r => [r.w.id, markFill(t, colors[r.w.id])])), width);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = r => {
      const fill = markFill(t, colors[r.w.id]);
      const group = groups.get(r.w.id), open = !this.closed.has(r.w.id);
      const inside = group && open ? group.rows : [];
      return collapsed ? [this.compact(r, t, fill), ...inside] : this.card([this.row(r, t, fill, fromIndex, sp, group, open), ...inside], r.w, t, fill, group?.status === "blocked");
    };
    // The row to keep in view: the agent in use, else its space.
    const activeRow = list => {
      let n = 0;
      for (const r of list) {
        const group = groups.get(r.w.id), open = !this.closed.has(r.w.id);
        if (r.w.active) return n + (group && open ? group.focused + 1 : 0);
        n += 1 + (group && open ? group.rows.length : 0);
      }
      return -1;
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = activeRow(rows);
      return rows.flatMap(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m), waiting = folded ? mostUrgent(mine.map(r => groups.get(r.w.id)?.status)) : null;
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(waiting === "blocked" || waiting === "done", el => el.child(mark(t, waiting, true)))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.flatMap(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : activeRow(mine);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Under the name: "herdr \u00b7 spike \u21912 \u21931    3 changed". The repo goes when the
  // name already says it. The branch gives way when the line is full.
  gitLine(g, files, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, raw].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .h(16)
      .pl(28)
      .pr(4)
      .min_w(0)
      .gap(5)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none())
      .child(div().min_w(0).truncate().tooltip(where).child(where))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)))
      .child(div().flex_1())
      .when(files > 0, (el) => el.child(div().flex_none().text_color(t.muted).tooltip(`${files} changed file${files === 1 ? "" : "s"}`).child(`${files} changed`)));
  }

  // On a folded card: "1 needs you \u00b7 2 working". Idle agents are left to the badge.
  tally(group, t) {
    const words = { blocked: n => n === 1 ? "needs you" : "need you", working: () => "working", done: () => "done" };
    return h_flex().h(16).pl(28).min_w(0).gap(4).items_center().text_size(11)
      .children(group.tally.flatMap(([s, n], i) => [
        ...(i ? [div().flex_none().text_color(t.dim).child("\u00b7")] : []),
        div().min_w(0).truncate().text_color(tone(t, s)).when(s === "blocked", el => el.font_medium()).child(`${n} ${words[s](n)}`)]));
  }

  toggle(id, cx) {
    // Spaces that are gone leave with the next click.
    const live = new Set(spaces().map(s => s.id));
    this.closed.has(id) ? this.closed.delete(id) : this.closed.add(id);
    if (machines().every(m => m.layout === "ready")) for (const k of this.closed) if (!live.has(k)) this.closed.delete(k);
    this.save("spaces.folded", [...this.closed]);
    cx.notify();
  }

  // Opens the menu of what to start in this space. Like the arrow, it doesn't open or drag the space.
  add(w, t) {
    return h_flex().id(`space-add-${w.id}`).size(20).flex_none().items_center().justify_center().rounded(4)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("New terminal or agent here")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => { if (this.pressed === null && !this.agentList?.drag) cx.stop_propagation(); })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "toolwindow-side", kind: "popup", width: 216, height: 320, props: { menu: "add", space: w.id } });
      })
      .child(svg("mods/workspace-chrome/plus.svg").size(12));
  }

  // The arrow doesn't start a drag or open the space.
  arrow(w, group, open, t) {
    const slot = h_flex().id(`space-fold-${w.id}`).w(14).h(20).flex_none().items_center().justify_center().rounded(4);
    if (!group) return slot;
    return slot.cursor_pointer().hover(s => s.bg(t.hover)).tooltip(open ? "Hide its agents" : "Show its agents")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => { if (this.pressed === null && !this.agentList?.drag) cx.stop_propagation(); })
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(w.id, cx); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim));
  }

  // A space's card, drawn row by row: the list scrolls to its direct children, so each row stays one.
  card(rows, w, t, fill, waiting) {
    const list = this.agentList, target = list?.drag?.over === w.id;
    // An agent held over another card on the same machine goes there.
    const over = (_e, cx) => {
      const drag = list?.drag;
      if (!drag) return;
      const from = spaces().find(s => s.id === drag.space), next = from && from.id !== w.id && (from.machine ?? null) === (w.machine ?? null) ? w.id : null;
      if (drag.over !== next) { drag.over = next; cx.notify(); }
    };
    const drop = (_e, cx) => {
      const drag = list?.drag;
      if (!drag) return;
      list.drag = null;
      if (drag.over === w.id) { setShared("toolwindow-move", { terminal: drag.terminal, space: w.id }); run("toolwindow-tabs.move"); }
      cx.notify();
    };
    const edge = target ? t.accent : waiting ? tint(t.blocked, "b3") : w.active ? tint(fill, "80") : t.border;
    return rows.map((row, i) => {
      const first = i === 0, last = i === rows.length - 1;
      return v_flex().flex_none().px(3).bg(cardBg(t)).border_l(1).border_r(1).border_color(edge)
        .when(first, el => el.pt(3).border_t(1).rounded_t(10))
        .when(last, el => el.pb(3).mb(7).border_b(1).rounded_b(10))
        .when(target, el => el.bg(t.hover))
        .on_mouse_move(over).on_mouse_up("left", drop)
        .child(row);
    });
  }

  // The space's first letter (or leading emoji, or a branch for a worktree) on its own color.
  tile(w, tree, fill, size) {
    const emoji = EMOJI.exec(w.name)?.[0];
    if (lettersOn() && !tree) return letterMark(w.name, fill, size, 11);
    return h_flex().size(size).flex_none().items_center().justify_center().rounded(6).bg(tint(fill, "33")).text_color(fill).text_size(11).font_bold()
      .child(tree ? svg("mods/workspace-chrome/branch.svg").size(12).text_color(fill) : emoji ?? ([...w.name][0]?.toUpperCase() ?? "?"));
  }

  row({ w, i, g, files, tree }, t, fill, fromIndex, sp, group, open) {
    const active = w.active, on = active && !(group && open && group.focused >= 0); // the agent in use is lit instead
    const emoji = EMOJI.exec(w.name)?.[0];
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(5)
      .pr(4)
      .min_h(32)
      .py(6)
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(tint(fill, "29")))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .h(20)
          .child(this.tile(w, tree, fill, 20))
          .child(div().flex_1().min_w(SIDE_MIN).truncate().font_medium().text_color(active ? t.foreground : t.muted).child(emoji && !tree ? w.name.slice(emoji.length).trimStart() : w.name))
          .when(group?.count > 0, el => el.child(div().flex_none().px(7).py(1).rounded_full()
            .bg(tint(fill, "24")).text_size(11).text_color(fill).child(String(group?.count ?? ""))))
          .child(h_flex().flex_none().gap(1).child(this.add(w, t)).child(this.arrow(w, group, open, t))),
      )
      .when(Boolean(g), el => el.child(this.gitLine(g, files, tree, w.name, t)))
      // Open, its agents say it themselves.
      .when(!open && group?.tally.length > 0, el => el.child(this.tally(group, t)));
  }

  compact({ w }, t, fill) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip(w.name)
      // The same mark as the open list (its letter tile), so a folded space is still recognised.
      .child(this.tile(w, false, fill, 20))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  rows(t, collapsed, sp, agentList, width) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    return this.grouped(t, collapsed, sp, ms, colors, agentList, width);
  }
}

// Changed from `sheet-side` in Herdr 0.1.21 (Apache License 2.0, see /NOTICE): adds the "add" menu
// of a space's + button and the "agent" menu.
import * as fs from "fs/promises";
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, closeOverlay, exec, home, keys, knownAgents, machines, openOverlay, panes, props, run, setShared, shared, spaces, terminals, window } from "herdr";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  return svg(name === "restart" ? "mods/toolwindow-side/restart.svg" : `mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

// Herdr's own + menu keeps the agents it found here, by machine: shown at once while asking again.
const KNOWN = "new-menu.agents";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// The Claude Code conversation a terminal is in: its label where a hook keeps one, else what it was
// started with. Null when unknown.
export function claudeSession(terminal) {
  const argv = terminal?.foreground?.argv ?? [], at = argv.findIndex(x => x === "--resume" || x === "-r" || x === "--session-id");
  return [terminal?.labels?.["claude-resume.session"], at < 0 ? null : argv[at + 1]].find(id => UUID.test(id ?? "")) ?? null;
}

const isClaude = a => a.app === "claude-code" || a.program?.key === "claude";
// A conversation is only saved, and can only go on, once something was said in it.
async function saved(session) {
  if (!session) return false;
  const root = `${home()}/.claude/projects`;
  try {
    for (const folder of await fs.readdir(root)) {
      if (await fs.exists(`${root}/${folder}/${session}.jsonl`)) return true;
    }
  } catch {}
  return false;
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.focus = cx.focus_handle();
    this.focus.focus();
    if (options.menu === "agent" || options.menu === "hidden") this.scroll = ScrollHandle.new();
    if (options.menu === "hidden") return;
    if (options.menu === "agent") {
      // The conversation a restart goes on with, once known.
      cx.spawn(async cx => {
        const a = agents().find(x => x.address === options.agent), session = a && isClaude(a) ? claudeSession(terminals().find(x => x.address === a.address)) : null;
        const away = spaces().find(s => s.id === a?.space)?.machine;
        if (session && (away || await saved(session))) { this.session = session; cx.notify(); }
      });
      return;
    }
    if (options.menu === "add") {
      this.scroll = ScrollHandle.new();
      const machine = spaces().find(s => s.id === options.space)?.machine, where = machine ?? "";
      this.agents = shared(KNOWN)?.[where] ?? null;
      cx.spawn(async cx => {
        try {
          this.agents = await knownAgents({ on: machine });
          setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents });
        } catch { this.failed = true; }
        cx.notify();
      });
    }
    if (options.menu === "machines") {
      this.scroll = ScrollHandle.new();
      cx.spawn(async cx => {
        try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
      });
      return;
    }
    const space = spaces().find(s => s.id === options.space);
    const cwd = space && place(space, panes());
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find(s => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      { label: "Add machine", icon: "plus", action: () => { close(); run("mod.open", { name: "machine-add" }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); run("app.settings", { section: "machines" }); } },
    ];
  }

  // A terminal or an installed agent, in a new tab of this space and in its folder.
  addItems() {
    const { space: id } = this.options;
    const start = argv => () => {
      closeOverlay(props().overlay);
      const space = spaces().find(s => s.id === id), folder = space && place(space, panes());
      // Herdr's own worktree window asks for the branch, then starts it there.
      if (space && this.apart) openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: id, action: "new", ...(argv ? { argv } : {}) } });
      else if (space) run("tab.new", { space: id, ...(folder ? { folder } : {}), ...(argv ? { argv } : {}) });
    };
    return [
      { label: "Terminal", icon: "terminal", action: start() },
      ...(this.agents ?? []).filter(a => a.installed).map((a, i) => ({ label: a.name, agent: a, separated: i === 0,
        hint: i < 9 ? String(i + 1) : "", action: start(a.run) })),
      ...(this.git ? [{ label: "In a new worktree", icon: "git-branch", separated: true, checked: Boolean(this.apart), hint: this.apart ? "" : "W",
        action: () => { this.apart = !this.apart; } }] : []),
    ];
  }

  // "Move to Space" opens the list of the other spaces on the same machine in place of the menu.
  moveItem(id) {
    if (!this.others(id).length) return [];
    return [{ label: "Move to Space", icon: "layers", more: true, action: () => { this.moving = true; this.at = 0; } }];
  }

  others(id) {
    const from = spaces().find(s => s.id === id);
    return from ? spaces().filter(s => s.id !== id && (s.machine ?? null) === (from.machine ?? null)) : [];
  }

  targets(id, terminal) {
    return this.others(id).map(s => ({ label: s.name, icon: "folder", action: () => {
      closeOverlay(props().overlay);
      setShared("toolwindow-move", { terminal, space: s.id });
      run("toolwindow-tabs.move");
    } }));
  }

  agentItems() {
    const a = agents().find(x => x.address === this.options.agent);
    if (!a) return [];
    if (this.moving) return this.targets(a.space, a.address);
    const pinned = this.options.pinned, alone = panes().filter(p => p.tab === a.tab).length === 1;
    const act = (name, args) => () => { closeOverlay(props().overlay); run(name, args); };
    const terminal = terminals().find(x => x.address === a.address);
    return [
      { label: "Rename", icon: "square-pen", action: alone ? act("tab.rename", { id: a.tab }) : act("pane.rename", { pane: a.pane }) },
      { label: pinned ? "Unpin" : "Pin to top", icon: pinned ? "pin-off" : "pin", action: act("terminal.pin", { terminal: a.address, pinned: !pinned }) },
      ...this.moveItem(a.space),
      { label: this.restarting ? "Restarting…" : this.sure ? "Click again to restart" : "Restart", icon: "restart", danger: this.sure,
        action: cx => { if (this.sure) this.restart(a, terminal, this.session, alone, cx); else { this.sure = true; this.sureClose = false; } } },
      // One that is busy or waits for an answer closes on the second click.
      { label: this.sureClose ? "Click again to close" : "Close", icon: "x", separated: true, danger: this.sureClose, action: () => {
        if (!this.sureClose && (a.status === "working" || a.status === "blocked")) { this.sureClose = true; this.sure = false; }
        else (alone ? act("tab.close", { id: a.tab, confirmed: true }) : act("pane.close", { pane: a.pane }))();
      } },
    ];
  }

  // A hidden terminal without an agent.
  hiddenItems() {
    const id = this.options.tab, home = spaces().find(s => s.tabs.some(x => x.id === id))?.id;
    const terminal = panes().find(p => p.tab === id && p.terminal)?.terminal;
    if (this.moving) return this.targets(home, terminal);
    const act = (name, args) => () => { closeOverlay(props().overlay); run(name, args); };
    return [
      { label: "Show", icon: "terminal", action: act("tab.select", { id }) },
      { label: "Rename", icon: "square-pen", action: act("tab.rename", { id }) },
      ...(terminal ? this.moveItem(home) : []),
      { label: "Close", icon: "x", separated: true, action: act("tab.close", { id, confirmed: true }) },
    ];
  }

  // Starts the agent again in a new tab in its folder, then ends the old one. A Claude Code
  // conversation goes on when its id is known.
  restart(a, terminal, session, alone, cx) {
    if (this.restarting) return;
    this.restarting = true;
    this.failed = null;
    const space = spaces().find(s => s.id === a.space), tab = space?.tabs.find(x => x.id === a.tab);
    cx.spawn(async cx => {
      try {
        const known = (await knownAgents({ on: space?.machine })).find(k => k.installed && k.key === a.program?.key);
        if (!known) throw new Error(`Don't know how to start ${a.program?.name ?? "it"}`);
        const folder = panes().find(p => p.pane === a.pane)?.cwd ?? terminal?.cwd ?? space?.folder;
        const before = new Set(terminals().map(x => x.address));
        run("tab.new", { space: a.space, ...(folder ? { folder } : {}), argv: [...known.run, ...(session ? ["--resume", session] : [])], ...(tab?.named ? { name: tab.name } : {}) });
        // Only once the new one is there: a failed start must not cost the old one.
        for (let i = 0; i < 60 && !this.fresh; i++) {
          await cx.sleep(50);
          this.fresh = terminals().find(x => !before.has(x.address) && x.state === "live" && panes().some(p => p.terminal === x.address && spaces().find(s => s.id === a.space)?.tabs.some(k => k.id === p.tab)))?.address;
        }
        if (!this.fresh) throw new Error("The new one didn't start, so the old one still runs");
        if (alone) run("tab.close", { id: a.tab, confirmed: true });
        else run("pane.close", { pane: a.pane });
        if (a.pinned) run("terminal.pin", { terminal: this.fresh, pinned: true });
        closeOverlay(props().overlay);
      } catch (e) { this.restarting = this.sure = false; this.failed = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Under the items: why there are no agents, or what a restart does.
  addNote() {
    if (this.options.menu === "agent") {
      if (this.failed) return this.failed;
      if (!this.sure) return null;
      const a = agents().find(x => x.address === this.options.agent);
      return `${a?.status === "working" ? "It's working: that stops. " : ""}${this.session ? "The conversation goes on." : "It starts a new conversation."}`;
    }
    if (this.options.menu !== "add" || this.agents?.some(a => a.installed)) return null;
    return this.failed ? "Could not check installed agents" : this.agents ? "No agents installed" : "Checking installed agents…";
  }

  spaceItems() {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { space: id, action } });
    } });
    return [
      command("Rename", "square-pen", "space.rename"),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      { ...command("Close", "x", "space.close"), separated: true },
    ];
  }

  chooseColor(token) {
    const id = this.options.space;
    if (spaces().some(s => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props().overlay);
  }

  render(t) {
    const menu = this.options.menu === "space" ? this.spaceItems() : this.options.menu === "add" ? this.addItems() : this.options.menu === "agent" ? this.agentItems() : this.options.menu === "hidden" ? this.hiddenItems() : this.machines();
    const note = this.addNote();
    const selected = shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR;
    return v_flex().id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.moving) { this.moving = false; this.at = 0; }
          else if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = PALETTE.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(PALETTE[this.colorAt][0]);
          else menu[this.at]?.action(cx);
        } else if (this.options.menu === "add" && /^[1-9]$/.test(e.key) && !e.modifiers.control && !e.modifiers.platform && !e.modifiers.alt) {
          if (menu[Number(e.key)]?.agent) menu[Number(e.key)].action(cx);
        } else if (this.options.menu === "add" && e.key === "w" && this.git) {
          this.apart = !this.apart;
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(menu.flatMap((item, i) => {
        const color = item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(item.danger ? t.blocked : t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => {
            this.at = i;
            item.action(cx); // may open another list, which starts at its top
            cx.notify();
          })
          .child(!item.agent ? icon(item.icon, 14).text_color(t.muted) : !item.agent.icon ? icon("terminal", 14).text_color(t.muted)
            : item.agent.tint ? svg(item.agent.icon).size(14).flex_none().text_color(t.foreground) : image(item.agent.icon).size(14).flex_none())
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(item.more, el => el.child(icon("chevron-right", 11).text_color(t.dim)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)));
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(PALETTE.map(([token, name], j) =>
          h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(markFill(t, token))
              .when(token === selected, el => el.child(icon("check", 11).text_color(t.chrome))))))];
      }))
      .when(Boolean(note), el => el.child(div().px(8).py(6).text_size(11.5).text_color(t.dim).child(note)));
  }
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}

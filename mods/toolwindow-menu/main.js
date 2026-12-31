// Changed from `menu` in Herdr 0.1.21 (Apache License 2.0, see /NOTICE): adds Cut, Copy and
// Paste for terminals and the split items for tabs.
// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead, and a function runs as it is.
// A fourth part { off, icon, keys, line, steps } greys an item out, or gives its icon, the
// command whose key it shows, a line above it, and that its function is async.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, window, terminals, spaces, panes, exec, setShared } from "herdr";
import { copy, cut, paste, selectionOf, ownSelection, splitTab } from "./edit.js";

const own = name => `mods/toolwindow-menu/${name}.svg`;

// Done by the tab bar, as this menu closes: { id, place } splits and moves, { id, terminal? } unsplits,
// { hide, id, terminal } hides. Only the sidebar ends an agent or a running program; a shell at its
// prompt closes.
const move = what => () => { setShared("toolwindow-move", what); run("toolwindow-tabs.move"); };
const busy = p => Boolean(p.terminal) && !p.program?.shell;
const split = tab => panes().filter(p => p.tab === tab).length;

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().find((pane) => pane.pane === tg.pane);
      const none = !selectionOf(tg.terminal) && !ownSelection(tg.terminal);
      return [
        ...(term
          ? [
              ["Cut", cx => cut(tg.terminal, cx), {}, { steps: true, off: none, icon: own("cut") }],
              ["Copy", () => copy(tg.terminal), {}, { off: none, icon: own("copy"), keys: "terminal.copy" }],
              ["Paste", () => paste(tg.terminal), {}, { icon: own("paste"), keys: "terminal.paste" }],
            ]
          : []),
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }, { line: Boolean(term) }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ...(term && split(inTab.tab) > 1 ? [["Unsplit", move({ id: inTab.tab, terminal: tg.terminal }), {}, { icon: null }]] : []),
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [busy(inTab) ? [split(inTab.tab) > 1 ? "Hide pane" : "Hide tab", move({ hide: true, id: inTab.tab, terminal: tg.terminal }), {}, { keys: "toolwindow-tabs.hide-pane", icon: "mods/workspace-chrome/minus.svg", line: true }] : ["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab": {
      const off = !tg.movable, count = split(tg.id);
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Split Right", () => splitTab(tg.id, "right"), {}, { icon: "mods/pane/split-right.svg", line: true }],
        ["Split and Move Right", move({ id: tg.id, place: "right" }), {}, { off, icon: null }],
        ["Split Down", () => splitTab(tg.id, "down"), {}, { icon: "mods/pane/split-down.svg" }],
        ["Split and Move Down", move({ id: tg.id, place: "down" }), {}, { off, icon: null }],
        ...(count > 1 ? [[count > 2 ? "Unsplit All" : "Unsplit", move({ id: tg.id }), {}, { icon: null }]] : []),
        panes().some(p => p.tab === tg.id && busy(p)) ? ["Hide", move({ hide: true, id: tg.id, whole: true }), {}, { keys: "toolwindow-tabs.hide", icon: "mods/workspace-chrome/minus.svg", line: true }] : ["Close", "tab.close", { id: tg.id }],
        ...[["Hide Other Tabs", "others"], ["Hide All Tabs", "all"], ["Hide Idle Tabs", "idle"], ["Hide Tabs to the Right", "right"]]
          .map(([label, which]) => [label, move({ id: tg.id, which }), {}, { icon: null, off: !tg.many?.[which] }]),
      ];
    }
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command, args) {
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

function formatShortcut(keys, mac) {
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

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === (name.startsWith("terminal.") ? "terminal" : "global") && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  choose(i, cx) {
    const p = props(), it = items(p, this.git)[i];
    if (!it || it[3]?.off) return;
    const close = () => closeOverlay(props()?.overlay);
    // Cut takes a few steps, and a closed menu's timers stop: close it after.
    if (it[3]?.steps) { if (!this.busy) { this.busy = true; cx.notify(); cx.spawn(cx => it[1](cx).finally(close)); } return; }
    close();
    if (typeof it[1] === "function") it[1]();
    else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    // Greyed out items are stepped over.
    const step = by => { for (let i = 0; i < list.length; i++) { this.at = (this.at + by + list.length) % list.length; if (!list[this.at][3]?.off) return; } };
    if (list[this.at]?.[3]?.off) step(1);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") step(1);
        else if (e.key === "up") step(-1);
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) => {
          const { off = false, icon, keys: key, line = false } = it[3] ?? {}, named = typeof it[1] === "string" ? it[1] : "";
          return v_flex()
            .when(i > 0 && (line || named.endsWith(".close") || named === "app.help" || (named === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(off ? t.dim : t.foreground)
            .when(!off, (el) => el.when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(i, cx)))
            .child(icon === null ? div().size(14).flex_none() : svg(icon ?? menuIcon(named, it[2])).size(14).flex_none().text_color(off ? t.dim : t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(key ?? named, key ? undefined : it[2]))));
        }),
      );
  }
}

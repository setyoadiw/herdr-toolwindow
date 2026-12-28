// The diff viewer, like JetBrains': side by side, in a tab of the main area or in
// a large window over Herdr.
// spec: { files: [{ path, note, sides }], at, load(file) -> rows, target? }
// A target ({ cwd, on, root, from, to, names, file, files }) describes a diff well
// enough to show it again after a restart. kind "work" is the files on disk against
// HEAD, "shelf" a shelved change whose text comes with each file.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { props, run, notify, closeOverlay, theme, settings, checking, readTextFile, window as win } from "herdr";
import { exec } from "./console.js";
import { treeRows } from "./git.js";
import { makeLoader, workFiles, shelfFiles } from "./load.js";
export { workFiles, shelfFiles };
import { present, requestOf } from "./request.js";
import { Painter, mark, sideBySide, folded, oneColumn } from "./code.js";
import { icon, own } from "./ui.js";
import { store, save, title, openTab, bindTab, tabShown } from "./tabs.js";
import { canEdit, openEditor } from "./editor.js";

import { kept as recall, keep as remember } from "./kept.js";

function openDiff(panel, spec, cx) { present(panel, spec, { kind: "dialog", width: 0.86, height: 0.88, props: { view: "diff" } }, cx); }

// ---- diffs of the Git panel

const loader = makeLoader(exec, path => readTextFile(path));
// As the panels list them, folders first.
export const inOrder = files => treeRows(files, f => f.path, { compact: true }).filter(r => !r.dir).map(r => r.item);
const listFiles = async t => { const files = await loader.files(t); return files && inOrder(files); };
function specOf(target) {
  const files = target.files ?? [target.file];
  return { load: (f, memo) => loader.file(target, f, memo), target, sides: target.names, files, at: Math.max(0, files.findIndex(f => f.path === target.file.path)) };
}
// Does it show files on disk, which change?
const live = target => target.kind === "work" || (!target.kind && !target.to);

// `apart` opens another tab, which then keeps its diff; else the space's one is reused.
const openDiffTab = (target, apart = false) => openTab(target, "difftab", r => !apart && !r.apart && r.target.kind !== "edit", apart ? { apart } : {});

// Where diffs open: "tab" or "window".
const place = () => recall("diff-place", "tab");
const STUB = { key: 1, root: 1 };
export function showDiff(target, cx) { if (place() === "window") openDiff(STUB, specOf(target), cx); else openDiffTab(target); }
export const showDiffApart = target => openDiffTab(target, true);

// One file against HEAD, for the editor.
export async function showWorkDiff({ cwd, on, root, file }, cx) {
  const files = await listFiles({ kind: "work", root, on }).catch(() => null);
  if (!files) { notify({ title: "Show Diff", body: "This folder isn't in a Git project, so there is nothing to compare with.", level: "info" }); return; }
  const at = files.find(f => f.path === file.path);
  showDiff({ kind: "work", cwd, on, root, file: at ?? workFiles([{ path: file.path, status: "M" }])[0], files: at ? files : undefined }, cx);
}

// ---- the viewer

// Herdr gives a list about 50 ms to draw its rows and leaves out the rest. So a draw has
// a number of coloured pieces to share out and a time for working colours out. Lines
// that come too late are plain until the next draw.
const PIECES = 700, PAINT = 15;

// In columns: Chinese, Japanese, Korean and emoji take two.
const widthOf = text => /[\u1100-\uFFFF]/.test(text) ? text.length + text.replace(/[^\u1100-\uD7FF\uF900-\uFFFF]/g, "").length : text.length;

class Viewer {
  constructor(cx) {
    this.handle = cx.focus_handle();
    // A tab in the background, such as after a restart, leaves the keyboard alone.
    if (!(this instanceof DiffTab) || !store.tabs[props().key]?.tab || tabShown(props().key)) this.handle.focus();
    this.list = VirtualListScrollHandle.new(); this.across = ScrollHandle.new();
    this.view = { split: true, fold: false, ...recall("diff-view", {}) };
    // Work started inside another task can't always redraw this window itself.
    cx.timer.every(100, cx => {
      if (this.made) for (const p of [this.made.leftPaint, this.made.rightPaint]) if (p.advance(20)) this.stale = true;
      if (this.stale) { this.stale = false; cx.notify(); }
    });
  }

  show(at, cx) {
    const file = this.spec?.files[at];
    if (!file) return;
    this.at = at; this.made = null; this.change = 0; this.opened = new Set(); this.memo = {};
    // The last file may have been scrolled sideways.
    this.across = ScrollHandle.new();
    this.moved?.(file); this.spec.target?.tell?.(file.path);
    this.read(cx, true);
    cx.notify();
  }
  read(cx, first) {
    const { spec, at } = this, file = spec.files[at], pass = this.pass = {}, { memo } = this, current = () => this.pass === pass;
    this.reading = true;
    cx.spawn(async cx => {
      let rows;
      try { rows = await spec.load(file, memo); } catch (e) { rows = [{ kind: "", text: `Cannot show this diff: ${e?.message ?? e}` }]; }
      if (!current()) return;
      // A breath in between: Herdr stops work that takes too long in one go.
      if (rows) await cx.sleep(1);
      if (!current()) return;
      this.reading = false;
      if (!rows) return;
      this.lay(rows, file, first); cx.notify();
    });
  }
  lay(rows, file, first) {
    // The whole file is one part from its first line: that heading says nothing.
    if (rows.filter(r => r.kind === "@").length === 1 && /^@@ -[01](,\d+)? \+[01](,\d+)? @@/.test(rows[0].text)) rows = rows.slice(1);
    this.made = sideBySide(rows);
    this.made.leftPaint = new Painter(this.made.left, file.from ?? file.path); this.made.rightPaint = new Painter(this.made.right, file.path);
    this.arrange();
    if (first && this.made.changes.length) this.go(0); else this.change = Math.min(this.change, Math.max(0, this.made.changes.length - 1));
    this.stale = true;
  }
  // The other files, when only the one to show was known, as after a restart.
  fill(cx) {
    const { spec } = this, { target } = spec;
    if (!target || target.files) return;
    cx.spawn(async cx => {
      const files = await listFiles(target).catch(() => null), now = this.spec === spec && spec.files[this.at]?.path, at = files?.findIndex(f => f.path === now) ?? -1;
      if (!now || at < 0) return;
      target.files = files; spec.files = files; this.at = at;
      this.stale = true; cx.notify();
    });
  }
  // Files on disk change while agents work.
  watch(cx, shown) {
    cx.timer.every(3000, cx => { if (this.spec?.target && live(this.spec.target) && !this.reading && shown() && win()?.active !== false && win()?.visible !== false) this.read(cx, false); });
  }
  // The rows as shown, and where each difference starts among them.
  arrange() {
    const { made, view } = this;
    if (!made) return;
    let rows = view.fold ? folded(made.rows, this.opened) : made.rows;
    if (!view.split) rows = oneColumn(rows);
    made.shown = rows; made.starts = [];
    rows.forEach((r, i) => { if (r.change !== undefined) made.starts[r.change] ??= i; });
    made.last = made.rows.reduce((n, r) => Math.max(n, r.l?.no ?? 0, r.r?.no ?? 0), 0);
    made.longest = [...made.left, ...made.right].reduce((n, l) => Math.max(n, widthOf(l)), 0);
  }
  set(change, cx) { Object.assign(this.view, change); remember("diff-view", this.view); this.arrange(); if (this.made?.changes.length) this.go(this.change); cx.notify(); }
  go(n) {
    const at = this.made?.starts[n];
    if (at === undefined) return;
    this.change = n;
    this.list.scroll_to_item(at, "center");
  }
  step(by, cx) { if (this.made?.changes[this.change + by]) { this.go(this.change + by); cx.notify(); } }

  onKey(e, cx) {
    const m = e.modifiers;
    if (e.key === "f4") this.edit();
    else if (e.key === "f7") this.step(m.shift ? -1 : 1, cx);
    else if (!m.control && !m.alt && !m.shift && (e.key === "left" || e.key === "right")) this.show(this.at + (e.key === "right" ? 1 : -1), cx);
    else if (!m.control && !m.alt && !m.shift && (e.key === "up" || e.key === "down")) this.step(e.key === "down" ? 1 : -1, cx);
    else return;
    cx.stop_propagation();
  }

  // The file on disk, at the difference shown when that's what is compared.
  editable() { const { target, files } = this.spec; return Boolean(target) && canEdit(target.on) && files[this.at]?.status !== "D"; }
  edit() {
    if (!this.spec || !this.editable()) return;
    const { target, files } = this.spec, c = live(target) && this.made?.changes[this.change], row = c && this.made.rows.slice(c.at).find(r => r.r);
    const { path } = files[this.at], open = () => { openEditor({ cwd: target.cwd, on: target.on, root: target.root }, path, row ? row.r.no : undefined); if (this.overlay) closeOverlay(this.overlay); };
    if (live(target)) { open(); return; }
    // A file of a shelf or an old commit may not be on disk now. One too large to read is.
    readTextFile(`${target.root}/${path}`).catch(() => "").then(text => text === null ? notify({ title: "Edit Source", body: `${path} isn't in the project now, so there is nothing to edit.`, level: "info" }) : open());
  }

  toolbar(t) {
    const { spec, made, view } = this, many = spec.files.length, count = made?.changes.length ?? 0;
    const tool = (id, path, tip, on, go, lit = false) => div().id(id).p(5).flex_none().rounded(5).tooltip(tip).when(lit, e => e.bg(t.selected))
      .when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { go(cx); cx.notify(); }))
      .child(svg(path).size(14).text_color(!on ? t.border : lit ? t.foreground : t.muted));
    const line = () => div().w(1).h(18).mx(4).flex_none().bg(t.border);
    return h_flex().h(36).flex_none().px(8).gap(3).items_center().border_b(1).border_color(t.border)
      .child(tool("diff-up", own("up"), "Previous Difference (Shift+F7)", Boolean(made?.changes[this.change - 1]), cx => this.step(-1, cx)))
      .child(tool("diff-down", own("down"), "Next Difference (F7)", Boolean(made?.changes[this.change + 1]), cx => this.step(1, cx)))
      .child(line())
      .child(tool("diff-edit", icon("square-pen"), "Edit Source (F4)", this.editable(), () => this.edit()))
      .child(tool("diff-prev", icon("chevron-left"), "Previous File (←)", this.at > 0, cx => this.show(this.at - 1, cx)))
      .child(div().flex_none().text_color(t.dim).child(many === 1 ? "1 file" : `${this.at + 1} of ${many} files`))
      .child(tool("diff-next", icon("chevron-right"), "Next File (→)", this.at + 1 < many, cx => this.show(this.at + 1, cx)))
      .child(line())
      .child(tool("diff-fold", own("collapse"), "Collapse Unchanged Lines", true, cx => { this.opened = new Set(); this.set({ fold: !view.fold }, cx); }, view.fold))
      .child(div().flex_1())
      .child(div().flex_none().mr(6).text_color(t.muted).child(!made ? "" : count === 1 ? "1 difference" : `${count} differences`))
      .child(tool("diff-split", own("split"), "Side-by-Side Viewer", true, cx => this.set({ split: true }, cx), view.split))
      .child(tool("diff-unified", own("unified"), "Unified Viewer", true, cx => this.set({ split: false }, cx), !view.split))
      .children(this.swap ? [line(), tool("diff-swap", own(this.swap.icon), this.swap.tip, true, cx => this.swap.go(cx))] : [])
      .children(this.overlay ? [tool("diff-x", icon("x"), "Close (Esc)", true, () => closeOverlay(this.overlay))] : []);
  }

  render() {
    const t = theme(), { spec, made, view } = this;
    if (!spec) return div().p(12).size_full().bg(t.background).text_color(t.dim).child(this.message ?? "Loading…");
    const file = spec.files[this.at], sides = file.sides ?? spec.sides ?? (file.note?.includes(" ↔ ") ? file.note.split(" ↔ ") : ["", file.note ?? ""]);
    const plain = !made || !made.changes.length;
    const name = (text, path) => h_flex().flex_1().min_w(0).px(10).gap(8).items_center().child(div().flex_none().text_color(t.foreground).child(text)).child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(path));
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.8).track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_down("left", () => this.handle.focus())
      .child(this.toolbar(t))
      .child(h_flex().h(28).flex_none().border_b(1).border_color(t.border).child(name(sides[0], file.from ?? file.path)).children(plain || !view.split ? [] : [div().w(this.metrics().no * 2).flex_none()]).child(name(sides[1], file.from ? file.path : "")))
      .child(plain ? div().flex_1().p(12).text_color(t.dim).child(!made ? "Loading diff…" : made.rows[0]?.note ?? "No text changes") : view.split ? this.split(t) : this.unified(t));
  }

  metrics() {
    const size = Math.max(11, (settings().font_size ?? 14) - 1), unit = size * 0.62;
    const digits = Math.max(3, String(this.made.last).length);
    return { size, unit, height: Math.ceil(size * 1.6), no: unit * (digits + 2) };
  }
  tone(t, tone) { return { add: t.ansi2, del: t.muted, edit: t.ansi4 }[tone]; }
  text(line, paint, tone, t) {
    const colors = { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, property: t.ansi6, tag: t.ansi1 };
    const { left } = this, known = left.known.get(line), most = Math.max(6, Math.floor(left.pieces / Math.max(1, left.rows) * 1.5));
    let parts = mark(known ?? [[paint.lines[line.i], null]], line.mark);
    // A minified line has hundreds of pieces: the rest of it is plain, the edit still marked.
    if (parts.length > most) {
      const rest = [];
      for (const [text, , on] of parts.slice(most)) { const last = rest[rest.length - 1]; if (last && last[2] === on) last[0] += text; else rest.push([text, null, on]); }
      parts = [...parts.slice(0, most), ...rest];
    }
    left.rows--; left.pieces -= parts.length;
    return parts.map(([text, kind, on]) => div().flex_none().whitespace_nowrap().text_color(colors[kind] ?? t.foreground).when(Boolean(on), e => e.bg(this.tone(t, tone) + "55")).child(text));
  }
  // The rows a list asks for, drawn within its time.
  rows(range, sides, draw) {
    const rows = this.made.shown.slice(range.start, range.end), until = Date.now() + PAINT, known = new Map();
    // Colours first: drawing takes time too, and later lines would never get theirs.
    for (const r of rows) {
      const line = sides.map(s => r[s]).find(Boolean);
      if (!line) continue;
      const parts = (line === r.l ? this.made.leftPaint : this.made.rightPaint).line(line.i, until);
      if (parts) known.set(line, parts); else this.stale = true;
    }
    this.left = { rows: rows.length, pieces: PIECES, known };
    return rows.map((r, i) => draw(r, range.start + i));
  }
  ending(line, t) { return line.end ? [div().flex_none().pl(8).text_color(t.dim).child("⌁ no line break at the end")] : []; }
  // A click on a folded stretch opens it.
  press(key, cx) { const r = this.made?.shown[Number(key)]; if (r?.fold !== undefined) { this.opened.add(r.fold); this.arrange(); cx.notify(); } }
  // A folded stretch or a gap between parts of a file, across every column.
  between(r, height, id, label, t) {
    return h_flex().id(id).w_full().h(height).px(10).items_center().bg(t.raised).text_color(t.dim)
      .when(r.fold !== undefined, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .child(label ? div().truncate().child(r.fold !== undefined ? `⋯ ${r.count} unchanged lines` : r.note) : "");
  }
  // Small marks beside the scrollbar, where the differences are.
  marks(t) {
    const { shown, starts, changes } = this.made;
    return div().absolute().top(0).right(0).h_full().w(4).children(changes.slice(0, 400).map((c, i) => div().absolute().right(0).w(4).h(3).top(`${(starts[i] / shown.length) * 100}%`).bg(this.tone(t, c.tone))));
  }
  area(size) { return h_flex().flex_1().min_h(0).relative().items_stretch().font_family(settings().font_family ?? "JetBrains Mono").text_size(size); }

  split(t) {
    const { made } = this, rows = made.shown, { size, unit, height, no } = this.metrics(), wide = (made.longest + 4) * unit;
    const column = (id, sides, draw) => v_virtual_list(id, rows.length, height, i => String(i), range => this.rows(range, sides, draw)).on_item_click((key, cx) => this.press(key, cx)).track_scroll(this.list).size_full();
    const back = (e, r) => r.tone ? e.bg(this.tone(t, r.tone) + "33") : e;
    const side = (id, key, paint) => div().flex_1().min_w(0).h_full().relative()
      .child(div().id(`${id}-x`).size_full().overflow_x_scrollbar().track_scroll(this.across)
        .child(div().w_full().min_w(wide).h_full().child(column(id, [key], (r, i) => r.fold !== undefined || r.note !== undefined ? this.between(r, height, `${id}-b${i}`, key === "l", t)
          : !r[key] ? div().w_full().h(height).when(Boolean(r.tone), e => e.bg(t.muted + "12"))
          : back(h_flex().w_full().h(height).pl(unit), r).children(this.text(r[key], paint, r.tone, t)).children(this.ending(r[key], t))))));
    const number = (line, r, right) => h_flex().w(no).h(height).flex_none().px(unit).when(right, e => e.justify_end()).text_color(r.tone ? t.foreground : t.dim)
      .when(Boolean(line), e => back(e, r)).when(!line && Boolean(r.tone), e => e.bg(t.muted + "12")).child(line ? String(line.no) : "");
    return this.area(size)
      .child(side("diff-left", "l", made.leftPaint))
      .child(div().w(no * 2).flex_none().h_full().border_l(1).border_r(1).border_color(t.border)
        .child(column("diff-numbers", [], (r, i) => r.fold !== undefined || r.note !== undefined ? this.between(r, height, `n-b${i}`, false, t) : h_flex().w_full().h(height).child(number(r.l, r, true)).child(number(r.r, r, false)))))
      .child(side("diff-right", "r", made.rightPaint))
      .child(this.marks(t))
      .child(Scrollbar.vertical("diff-right").viewport_from_layout().absolute().inset_0());
  }

  unified(t) {
    const { made } = this, rows = made.shown, { size, unit, height, no } = this.metrics();
    const number = line => div().w(no).flex_none().px(unit).text_right().text_color(t.dim).child(line ? String(line.no) : "");
    return this.area(size)
      .child(div().id("diff-one-x").size_full().overflow_x_scrollbar().track_scroll(this.across)
        .child(div().w_full().min_w((made.longest + 4) * unit + no * 2).h_full().child(v_virtual_list("diff-one", rows.length, height, i => String(i), range => this.rows(range, ["r", "l"], (r, i) => {
          if (r.fold !== undefined || r.note !== undefined) return this.between(r, height, `o-b${i}`, true, t);
          return h_flex().w_full().h(height).when(Boolean(r.tone), e => e.bg(this.tone(t, r.tone) + "33")).child(number(r.l)).child(number(r.r)).children(this.text(r.r ?? r.l, r.r ? made.rightPaint : made.leftPaint, r.tone, t)).children(this.ending(r.r ?? r.l, t));
        })).on_item_click((key, cx) => this.press(key, cx)).track_scroll(this.list).size_full())))
      .child(this.marks(t))
      .child(Scrollbar.vertical("diff-one").viewport_from_layout().absolute().inset_0());
  }
}

export class DiffWindow extends Viewer {
  constructor(id, cx) {
    super(cx);
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.spec = this.request?.spec;
    if (!this.spec) return;
    if (this.spec.target) this.swap = { icon: "tab", tip: "Show Diffs in a Tab", go: () => {
      remember("diff-place", "tab"); openDiffTab({ ...this.spec.target, file: this.spec.files[this.at] }); closeOverlay(this.overlay);
    } };
    this.show(Math.max(0, this.spec.at ?? 0), cx); this.fill(cx);
    this.watch(cx, () => true);
  }
  close() { if (this.request) this.request.settled = true; }
}

export class DiffTab extends Viewer {
  constructor(cx) {
    super(cx);
    this.key = props().key;
    this.swap = { icon: "window", tip: "Show Diffs in a Popup Window", go: cx => {
      const r = this.record();
      if (!r) return;
      remember("diff-place", "window"); openDiff(STUB, specOf(r.target), cx);
      delete store.tabs[this.key]; save(); run("tab.close", { id: r.tab });
    } };
    if (checking()) return;
    this.follow(cx);
    cx.timer.every(100, cx => { if (this.seen !== store.version) this.follow(cx); else if (!this.record()?.tab) this.bind(cx); });
    this.watch(cx, () => this.shown());
  }
  record() { return store.tabs[this.key]; }
  shown() { return tabShown(this.key); }
  bind() { bindTab(this.key, "Repository Diff"); }
  follow(cx) {
    this.seen = store.version;
    this.bind(cx);
    const target = this.record()?.target;
    if (!target) { this.message = "This diff is no longer known. Open it again from the Git panel."; return; }
    if (target === this.target) return;
    this.target = target;
    this.spec = specOf(target);
    this.show(this.spec.at, cx);
    this.fill(cx);
  }
  // Another file of the same commit: the tab's name follows.
  moved(file) {
    const r = this.record();
    if (!r || r.target.file.path === file.path) return;
    r.target.file = file; save(); this.seen = store.version;
    if (r.tab) run("tab.rename", { id: r.tab, name: title(r.target) });
  }
}

// A file in a tab of the main area, to edit. It is saved with Ctrl+S (Cmd+S on a Mac) and, as in
// JetBrains, by itself: on leaving the tab or Herdr, after a pause, and on closing.
// Nothing is written over a change someone else made meanwhile, such as an agent's.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, h_resizable, resizable_panel, Editor, EditorState, TextView } from "gpui-base";
import { props, run, theme, settings, checking, notify, readTextFile, writeTextFile, spaces, window as win } from "herdr";
import { exec } from "./console.js";
import { Files } from "./files.js";
import { store, save as saveTabs, openTab, bindTab, tabShown } from "./tabs.js";
import { kept, keep } from "./kept.js";
import { decode, encode, indentOf, startOf, readable, linkOf } from "./text.js";
import { icon, own, fileIcon } from "./ui.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const IDLE = 15000;
// Herdr's editor colors the whole file again at every key: about this many
// milliseconds per 1000 characters. Files where that would be felt open without colors.
const COST = { js: 9.5, py: 11, python: 11, go: 5, java: 5, c: 8, h: 8, cpp: 17, cs: 11, sh: 5.5, bash: 5.5, sql: 6.5, php: 6, rb: 9, rs: 7, lua: 4.5, scala: 14, css: 8, markdown: 5, html: 2.5, yaml: 2.5, yml: 2.5, json: 1, xml: 1 };
const FELT = 120, BIG_PAGE = 50000;
// Files with a preview, and how they open: "editor", "both" or "preview".
const MARKDOWN = /\.(md|mdx|markdown)$/i, MODES = [["editor", "Editor"], ["both", "Editor and Preview"], ["preview", "Preview"]];
const lastMode = () => { const m = kept("edit-mode"); return MODES.some(([id]) => id === m) ? m : "both"; };
export const onMac = () => win()?.platform === "macos";
export const canEdit = on => !on && (onMac() || (win()?.platform === "windows" && !settings()?.wsl));

// place: { cwd, on, root }. line: where to put the cursor.
export function openEditor(place, path, line) {
  const full = `${place.root}/${path}`;
  openTab({ kind: "edit", ...place, file: { path }, line, asked: Date.now() }, "edittab", r => r.target.kind === "edit" && `${r.target.root}/${r.target.file.path}` === full, { apart: true });
}

// Text not saved yet, by file, so that a reload, a crash or a closed tab can't lose it.
// { path: { text, raw } }: raw is the file it was typed in.
const drafts = globalThis.gitDrafts ??= { ...kept("drafts", {}) };
const keepDrafts = () => keep("drafts", drafts);

// The open editors, so that Git and the file actions can have them saved first.
// A mod that reloads leaves its old copies without closing them: only the last one of a tab counts.
const editors = globalThis.gitEditors2 ??= new Map();
const live = () => { const there = new Set(spaces().flatMap(s => s.tabs.map(t => t.id))); return [...editors].filter(([key, e]) => !e.closed && e.code && there.has(store.tabs[key]?.tab)).map(([, e]) => e); };
export async function saveEditors(root) { for (const e of live()) if (e.path?.startsWith(`${root}/`)) await e.write().catch(() => {}); }
const paint = t => [t.background, t.foreground, t.dim, t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6].join();

export class EditTab {
  constructor(cx) {
    this.key = props().key;
    this.handle = cx.focus_handle();
    this.raw = undefined; // the file as last read or written; null when there is none
    this.dirty = false; this.changed = 0; this.theirs = undefined; this.error = null; this.note = null; this.mode = lastMode(); this.shown = "";
    if (checking()) return;
    editors.set(this.key, this);
    this.follow(cx);
    cx.timer.every(100, cx => {
      if (this.seen !== store.version || !store.tabs[this.key]?.tab) this.follow(cx);
      if (this.changed && Date.now() - this.changed >= 250) this.weigh();
      if (this.late && this.code && Date.now() - this.typed >= 1000) this.turn(this.code.value());
      if (this.stale) { this.stale = false; cx.notify(); }
      const here = tabShown(this.key), active = win()?.active !== false;
      if ((this.here && !here) || (this.active && !active)) this.save(cx);
      else if (this.dirty && Date.now() - this.typed >= IDLE) this.save(cx);
      if (here && !this.here && this.code) this.focus();
      // Back here: see at once what changed meanwhile, before the person types.
      if (this.path && here && (!this.here || (active && this.active === false))) this.look(cx);
      if (this.code && this.paint !== paint(theme())) this.rebuild();
      this.here = here; this.active = active;
    });
    cx.timer.every(1000, cx => { if (this.path && tabShown(this.key) && win()?.visible !== false) this.look(cx); });
  }

  follow(cx) {
    this.seen = store.version;
    bindTab(this.key, "Editor");
    const target = store.tabs[this.key]?.target;
    if (!target) { this.error = "This file is no longer known. Open it again."; return; }
    if (this.target && `${target.root}/${target.file.path}` !== this.path) this.moved(target);
    if (this.target?.asked === target.asked) return;
    const first = !this.target;
    this.target = target; this.path = `${target.root}/${target.file.path}`;
    if (first) this.look(cx); else { this.goTo(target.line); this.focus(); }
  }

  // The file was renamed in the Files panel.
  moved(target) {
    const old = this.path;
    this.target = { ...target, asked: this.target.asked }; this.path = `${target.root}/${target.file.path}`;
    if (drafts[old]) { drafts[this.path] = drafts[old]; delete drafts[old]; keepDrafts(); }
    if (this.code) { this.tune(this.text()); this.rebuild(); }
  }

  // Reads the file: at first, and again to notice what others change.
  look(cx) {
    if (this.reading || this.saving) return;
    this.reading = true;
    const path = this.path;
    cx.spawn(async cx => {
      let raw = null, error = null;
      if (!this.code) await this.guard(path);
      try { raw = await readTextFile(this.path); if (raw?.includes("\0")) error = "This is a binary file"; }
      catch { error = "This file can't be edited here: it is binary, larger than 1 MB, or can't be read"; }
      this.reading = false;
      if (this.saving || this.closed || this.path !== path) return;
      // Deleted meanwhile, but there's text of the person's that was never saved.
      if (raw === null && !error && !this.code && drafts[this.path]) { this.start(null); return; }
      if (raw === null && !error && !this.code) error = "This file isn't in your project any more";
      if (error) { if (!this.code && this.error !== error) { this.error = error; this.stale = true; } return; }
      if (raw === this.raw) { if (this.theirs !== undefined && !this.idle) { this.theirs = undefined; this.stale = true; } return; }
      if (!this.code) { this.start(raw); return; }
      if (this.idle && raw !== null) { this.idle = false; this.take(raw); return; } // it's back
      if (this.idle) return;
      if (raw !== null && decode(raw) === this.text()) { this.settle(raw); return; }
      this.weigh();
      if (this.dirty) { if (this.theirs !== raw) { this.theirs = raw; this.stale = true; } return; }
      if (raw === null) { this.gone(); return; }
      this.take(raw);
    });
  }
  // raw: null when the file is gone but text typed in it was never saved.
  start(raw) {
    const text = decode(raw ?? ""), draft = this.others() ? null : drafts[this.path];
    this.raw = raw; this.error = null;
    this.tune(raw === null ? draft.text : text);
    const code = this.make(text);
    // Rather no editing than changing characters the editor can't hold.
    if (code.value() !== text || text.includes("\r\n")) { code.release(); this.error = "This file has characters that would change here, so it can't be edited safely"; this.stale = true; return; }
    if (draft && (raw === null || draft.text !== text)) {
      code.set_value(draft.text);
      this.dirty = true; this.typed = Date.now();
      if (draft.raw === raw) this.note = "Unsaved text from last time was put back";
      else { this.theirs = raw; this.raw = draft.raw; }
    }
    this.code = code;
    if (!this.dirty) this.forget();
    this.listen(code);
    this.shown = code.value(); this.goTo(this.target.line);
    if (tabShown(this.key)) this.focus();
    this.stale = true;
  }
  // How the file is shown: its language, and whether coloring it is fast enough.
  tune(text) {
    const name = this.path.split("/").pop(), ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt", { size, tabs } = indentOf(text);
    this.language = MARKDOWN.test(name) ? "markdown" : LANG[ext] ?? ext;
    this.heavy = (COST[this.language] ?? 0) * text.length / 1000 > FELT; this.colors = !this.heavy;
    this.make = value => {
      const t = theme(); this.paint = paint(t);
      return EditorState.new({ language: this.colors ? this.language : "txt", soft_wrap: MARKDOWN.test(name), value, font_family: settings().font_family, font_size: settings().font_size, tab_size: size, hard_tabs: tabs,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, heading: t.ansi5, strong: t.ansi3, code: t.ansi2, quote: t.muted, list: t.ansi1, link: t.ansi4 } });
    };
  }
  goTo(line) {
    if (!line || !this.code) return;
    if (this.mode === "preview") this.mode = "both"; // a line can only be shown in the text
    const at = startOf(this.code.value(), line);
    this.code.set_selected_range({ start: at, end: at });
    // Once: a restart shouldn't jump there again.
    const r = store.tabs[this.key]; if (r) { r.target.line = undefined; saveTabs(); this.seen = store.version; }
  }

  listen(code) {
    // The keyboard goes elsewhere, perhaps to the Commit button: save, as JetBrains does.
    code.on("blur", (_e, cx) => { if (this.code === code) this.save(cx); });
    code.on("change", () => { if (this.code !== code) return; this.idle = false; this.changed = this.typed = Date.now(); if (!this.dirty) { this.dirty = true; this.stale = true; } });
  }
  // A new editor with the same text and cursor: the language can't change in an open one.
  setColors(on, cx) { this.colors = on; this.rebuild(); this.focus(); cx.notify(); }
  rebuild() {
    this.weigh();
    const old = this.code, at = old.selected_range(), had = tabShown(this.key);
    this.code = null; const code = this.make(old.value()); code.set_selected_range(at); this.code = code; this.listen(code);
    old.release(); if (had) this.focus(); this.stale = true;
  }
  text() { return this.code.value().replace(/\r\n/g, "\n"); }
  // Someone else made the file just what it is here: nothing to choose.
  settle(raw) { this.raw = raw; this.dirty = false; this.changed = 0; this.theirs = undefined; this.failed = this.note = null; this.forget(); this.stale = true; }

  // The keyboard goes to the text, or to the tab itself while only the preview shows.
  focus() { if (this.preview() === "preview") { this.code?.blur(); this.handle.focus(); } else this.code?.focus(); }
  preview() { return MARKDOWN.test(this.path ?? "") ? this.mode : "editor"; }
  setMode(mode, cx) { this.mode = mode; if (this.code) this.turn(this.code.value()); keep("edit-mode", mode); this.focus(); cx.notify(); }
  follows(url, cx) {
    const to = linkOf(this.target.file.path, url);
    if (to?.web) cx.open_url(to.web);
    else if (to) cx.spawn(async () => {
      const { cwd, on, root } = this.target;
      // A folder or a picture can't be edited: say so instead of opening an empty tab.
      const text = await readTextFile(`${root}/${to.file}`).catch(() => undefined);
      if (typeof text === "string" && !text.includes("\0")) openEditor({ cwd, on, root }, to.file);
      else notify({ title: to.file, body: text === null ? "This link leads to a file that isn't there." : "This link leads to something that can't be opened here.", level: "info" });
    });
  }

  // Is the text different from the file? Asked a moment after typing, not at every key.
  // `now`: the editor may not have told of the last key yet.
  weigh(now) {
    if (!this.code || this.idle || (!now && !this.changed && !this.dirty)) return;
    this.changed = 0;
    const text = this.text(), dirty = this.raw === null || text !== decode(this.raw);
    if (text.length < BIG_PAGE) this.turn(text); else this.late = text !== this.shown;
    if (dirty !== this.dirty) { this.dirty = dirty; this.stale = true; }
    if (dirty) { if (drafts[this.path]?.text !== text || drafts[this.path].raw !== this.raw) { this.draft(text); this.note = null; } }
    else { this.forget(); this.theirs = undefined; this.failed = null; }
  }
  // The preview follows the text; a long one only after a longer pause.
  turn(text) { this.late = false; if (text !== this.shown) { this.shown = text; if (this.preview() !== "editor") this.stale = true; } }
  draft(text) { drafts[this.path] = { text, raw: this.raw }; keepDrafts(); }
  // The same file can be open in another space, with text of its own.
  others() { return live().some(e => e !== this && e.path === this.path && e.dirty && !e.idle); }
  forget() { if (drafts[this.path] && !this.others()) { delete drafts[this.path]; keepDrafts(); } }

  // Shows the file as it is on disk, with the cursor where it was.
  take(raw) {
    const text = decode(raw), { start, end } = this.code.selected_range(), was = this.code.value();
    this.failed = null;
    let head = 0; const most = Math.min(was.length, text.length);
    while (head < most && was[head] === text[head]) head++;
    const move = at => Math.max(0, Math.min(text.length, at <= head ? at : at + text.length - was.length));
    this.raw = raw; this.shown = text; this.code.set_value(text); this.code.set_selected_range({ start: move(start), end: move(end) });
    this.changed = 0; this.dirty = false; this.theirs = undefined; this.note = null; this.forget(); this.stale = true;
  }
  // Deleted while nothing was typed: there's nothing of the person's to keep.
  gone() { this.idle = true; this.raw = null; this.theirs = null; this.dirty = true; this.typed = Date.now(); this.stale = true; }

  // On a Mac, Herdr replaces a read-only file without a word: leave those alone.
  async guard(path) {
    if (!onMac()) return;
    const r = await exec("sh", ["-c", '[ ! -e "$1" ] || [ -w "$1" ]', "sh", path]).catch(() => null);
    if (r && this.path === path) this.locked = r.code !== 0;
  }

  // Writes only if the file is still what was read. Conflicts wait for an answer.
  async write() {
    while (this.saving) await this.saving;
    if (this.closed) return;
    this.weigh(true);
    if (!this.code || !this.dirty || this.theirs !== undefined) return;
    await (this.saving = this.put().finally(() => { this.saving = null; this.stale = true; }));
  }
  async put() {
    const text = this.text(), raw = this.raw, path = this.path, next = this.next = raw === null ? text : encode(text, raw);
    if (raw !== null) await this.guard(path);
    if (this.closed || !this.code) return;
    if (this.locked) { this.failed = "Not saved: this file is read-only"; this.typed = Date.now(); return; }
    try { await writeTextFile(path, next, raw); } catch (e) {
      const now = await readTextFile(path).catch(() => undefined);
      if (this.closed || !this.code) return;
      if (typeof now === "string" && decode(now) === this.text()) this.settle(now);
      else if (now !== undefined && now !== raw) this.theirs = now;
      else { this.failed = `Not saved: ${String(e?.message ?? e).replace(/^`[^`]*`:\s*/, "").replace(/\s*\(os error \d+\)/, "")}`; this.typed = Date.now(); }
      return;
    }
    if (this.closed || !this.code) return;
    this.raw = next; this.note = null; this.failed = null;
    if (this.text() === text) { this.dirty = false; this.changed = 0; this.forget(); } else this.changed = Date.now();
  }
  save(cx) { if (this.code) cx.spawn(async () => { await this.write(); }); }
  mine(cx) { if (this.theirs === undefined) return; this.idle = false; this.raw = this.theirs; this.theirs = undefined; this.dirty = true; this.draft(this.text()); this.save(cx); this.focus(); cx.notify(); }
  other(cx) {
    if (this.theirs === undefined) return;
    if (this.theirs === null) { this.forget(); this.dirty = false; this.changed = 0; run("tab.close", { id: store.tabs[this.key].tab }); return; }
    this.take(this.theirs); this.focus(); cx.notify();
  }

  // There's a quarter of a second for this, and saving that already runs may be
  // stopped, so its outcome isn't waited for: either it was first, or this is.
  async close() {
    const { path, code } = this;
    this.weigh(true);
    this.closed = true; if (editors.get(this.key) === this) editors.delete(this.key);
    if (code && this.dirty && !this.idle) {
      const text = this.text(), raw = this.raw, put = from => writeTextFile(path, from === null ? text : encode(text, from), from);
      let done = false;
      if (this.theirs === undefined && !this.locked) done = await put(raw).then(() => true, () => this.next !== undefined && this.next !== raw ? put(this.next).then(() => true, () => false) : false);
      if (done) this.forget(); else notify({ title: path.split("/").pop(), body: "Not saved. Your text is kept and comes back when you open the file again.", level: "warning" });
    }
    this.code = null; code?.release();
  }

  onKey(e, cx) {
    const m = e.modifiers;
    if (!((onMac() ? m.platform || m.control : m.control) && !m.alt && !m.shift && e.key === "s")) return;
    this.save(cx); cx.stop_propagation(); cx.notify();
  }

  body(t) {
    const mode = this.preview(), text = () => Editor.new(this.code).font_family(settings().font_family).text_size(settings().font_size).size_full();
    const page = () => div().size_full().min_w(0).px(20).pt(12).text_size(14).child(TextView.markdown(`edit-page-${this.key}`, readable(this.shown)).selectable(true).scrollable(true).size_full().on_link_click((url, cx) => this.follows(url, cx)));
    if (mode === "editor") return text();
    if (mode === "preview") return page();
    return h_resizable(`edit-both-${this.key}`).size_full().child(resizable_panel().size_range(160).child(text())).child(resizable_panel().size_range(160).child(page().border_l(1).border_color(t.border)));
  }

  render() {
    const t = theme(), file = this.target?.file.path ?? "", cut = file.lastIndexOf("/") + 1;
    const tool = (id, path, tip, on, go) => div().id(id).p(5).flex_none().rounded(5).tooltip(tip).when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => go(cx))).child(svg(path).size(14).text_color(on ? t.muted : t.border));
    const button = (id, label, go) => div().id(id).h(24).px(9).flex().flex_none().items_center().rounded(6).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => go(cx)).child(label);
    const state = this.theirs !== undefined ? "" : this.failed ?? this.note ?? (this.dirty ? "Edited" : this.code ? "Saved" : "");
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.8).track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      // Not every button takes the keyboard, and then the text gets no "blur": any click elsewhere saves.
      .on_mouse_down_out((_e, cx) => { if (this.dirty || this.changed) this.save(cx); })
      .child(h_flex().h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(fileIcon(file.slice(cut))).child(div().flex_none().font_medium().child(file.slice(cut))).child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(file.slice(0, Math.max(0, cut - 1))))
        .child(div().flex_none().max_w(360).truncate().mr(4).text_color(this.failed ? t.ansi1 : t.dim).child(state))
        .children(!this.heavy || !this.code ? [] : [tool("edit-colors", own("colors"), this.colors ? "Turn Colors Off: typing in this large file is slow with them" : "Turn Colors On: this file is large, so typing will be slow", true, cx => this.setColors(!this.colors, cx)).when(this.colors, e => e.bg(t.selected))])
        .child(tool("edit-save", own("get"), `Save (${onMac() ? "Cmd" : "Ctrl"}+S)`, Boolean(this.code) && this.dirty, cx => this.save(cx)))
        .child(tool("edit-diff", own("compare"), "Show Diff", Boolean(this.code) && Boolean(this.showDiff), cx => { cx.spawn(async cx => { await this.write(); this.showDiff(store.tabs[this.key]?.target ?? this.target, cx); }); }))
        .child(tool("edit-idea", own("push"), "Open in IntelliJ IDEA", Boolean(this.path) && canEdit(this.target?.on), cx => cx.spawn(async () => {
          await this.write();
          try { await new Files({ exec, windows: !onMac(), mac: onMac() }, null).idea(this.path); } catch (e) { this.failed = String(e?.message ?? e); this.stale = true; }
        })))
        .children(!MARKDOWN.test(file) ? [] : [div().w(1).h(18).mx(2).flex_none().bg(t.border), ...MODES.map(([id, tip]) => div().id(`edit-view-${id}`).p(5).flex_none().rounded(5).tooltip(tip).cursor_pointer()
          .when(this.mode === id, e => e.bg(t.selected)).when(this.mode !== id, e => e.hover(s => s.bg(t.hover))).on_click((_e, cx) => this.setMode(id, cx)).child(svg(own(`view-${id}`)).size(14).text_color(this.mode === id ? t.foreground : t.muted)))]))
      .children(this.theirs === undefined ? [] : [h_flex().flex_none().px(12).py(6).gap(8).items_center().bg(t.ansi3 + "26").border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).child(this.theirs === null ? "This file was deleted while it was open here." : "This file was changed by someone else while you were editing. Nothing is saved until you choose."))
        .child(button("edit-theirs", this.theirs === null ? "Close It" : "Use Theirs", cx => this.other(cx))).child(button("edit-mine", this.theirs === null ? "Put It Back" : "Keep Mine", cx => this.mine(cx)))])
      .child(this.code ? div().flex_1().min_h(0).child(this.body(t)) : div().flex_1().p(14).text_color(t.dim).child(this.error ?? "Loading file…"));
  }
}

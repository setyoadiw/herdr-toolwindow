// JetBrains' Project tool window for Herdr's Files panel: the whole repository as
// a tree with git's colors, a read-only preview, and file actions (files.js).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { readTextFile, watchFolder, theme, settings, window as win, run, layout, checking, notify, spaces } from "herdr";
import { exec, repo } from "./console.js";
import { icon, own, fileIcon, folderIcon, menuView, findNode } from "./ui.js";
import { location } from "./commit.js";
import { openDialog } from "./dialog.js";
import { showDiff as openDiff, workFiles } from "./diff.js";
import { canEdit, onMac, openEditor, saveEditors } from "./editor.js";
import { moveTabs, store } from "./tabs.js";
import { Files, PER_FOLDER, parseMarks } from "./files.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs"];
const ROW = 24, MANY = 400;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const remember = (key, value) => localStorage.setItem(`project.${key}`, JSON.stringify(value));
const recall = (key, usual) => { try { return JSON.parse(localStorage.getItem(`project.${key}`)) ?? usual; } catch { return usual; } };
const parent = path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const base = path => path.slice(path.lastIndexOf("/") + 1);
const join = (dir, name) => dir ? `${dir}/${name}` : name;

export class ProjectPanel {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.size = { width: 368, height: 700 };
    this.view = { ignored: true, clickDir: true, clickFile: false, changed: false, ...recall("view", {}) };
    this.scroll = VirtualListScrollHandle.new();
    this.saved = new Map(); // what was open, per project
    this.reset(null);
    if (checking()) return;
    this.refresh(cx);
    // Work started inside another task can't always redraw this panel itself.
    cx.timer.every(100, cx => { if (this.stale) { this.stale = false; cx.notify(); } });
    cx.timer.every(250, cx => {
      if (win()?.active === false || win()?.visible === false || !this.showing()) return;
      if (JSON.stringify(location()) !== this.key || (this.dirty && Date.now() >= this.calm) || Date.now() >= this.due) this.refresh(cx);
    });
  }

  // Listing folders isn't free: only while the panel can be seen.
  showing() {
    const root = layout()?.root ?? layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    return !panel || (!panel.hidden && (!body || body.active === "files"));
  }

  close() { this.watching?.cancel(); this.watching = null; this.closedNow = true; this.code?.release(); }

  reset(key) {
    if (this.root) this.saved.set(this.id(), { folders: this.folders, closed: this.closed, selected: this.selected, last: this.last, file: this.file });
    this.key = key; this.root = null; this.repo = false; this.entries = new Map(); this.marks = { files: new Map(), ignored: new Set() }; this.markText = null;
    this.folders = new Set(); this.closed = new Set(); this.selected = null; this.last = null;
    this.error = null; this.note = null; this.menu = null; this.loading = false; this.dirty = false; this.due = 0; this.calm = 0; this.typed = "";
    this.watching?.cancel(); this.watching = null;
    this.open(null);
  }

  id() { return JSON.stringify([this.root, this.on ?? null]); }
  redraw(cx) { this.stale = true; cx.notify(); }
  say(note, cx) {
    this.note = note; this.stale = true;
    if (note?.ok) cx.timer.after(8000, cx => { if (this.note === note) { this.note = null; this.redraw(cx); } });
  }

  full(path) { return path ? `${this.root.replace(/\/$/, "")}/${path}` : this.root; }
  local() { return canEdit(this.on); }
  native(path) { return this.local() && !onMac() ? path.replace(/\//g, "\\") : path; }

  // ---- loading

  refresh(cx) {
    const at = location(), key = JSON.stringify(at);
    if (key !== this.key) this.reset(key);
    if (this.loading || !at.cwd) return;
    this.loading = true; this.dirty = false;
    const started = Date.now(), pass = this.pass = {}, current = () => this.pass === pass && this.key === key && !this.closedNow;
    cx.spawn(async cx => {
      try {
        if (!this.root) {
          const top = await repo.root(at.cwd, at.on, ms => cx.sleep(ms)).catch(() => null);
          if (!current()) return;
          this.repo = Boolean(top?.root); this.on = at.on;
          this.root = this.repo ? top.root : at.cwd.replace(/\\/g, "/");
          this.disk = new Files({ exec, windows: win()?.platform === "windows" && !at.on && !settings()?.wsl, mac: onMac() && !at.on }, at.on);
          const { file, ...was } = this.saved.get(this.id()) ?? {};
          Object.assign(this, was);
          if (file) this.open(file, cx);
          if (this.repo && !at.on) this.watch(cx, key);
        }
        const status = this.repo ? exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"], { cwd: this.root, on: this.on }) : null;
        status?.catch(() => {});
        await this.load(["", ...this.folders], current);
        if (!current()) return;
        this.error = null; this.redraw(cx);
        if (this.file) this.peek(cx);
        const r = await status;
        if (!current()) return;
        if (r?.code === 0 && r.stdout !== this.markText) { this.markText = r.stdout; this.marks = parseMarks(r.stdout); }
      } catch (e) { if (current()) this.error = String(e?.message ?? e); }
      finally {
        if (this.pass === pass) {
          const took = Date.now() - started;
          this.loading = false; this.calm = Date.now() + Math.max(700, 4 * took); this.due = Date.now() + Math.max(15000, 10 * took); this.redraw(cx);
        }
      }
    });
  }

  async load(paths, current) {
    const found = await this.disk.list(paths.map(p => this.full(p)));
    if (!current()) return;
    if (!found.get(this.full(""))  && paths.includes("")) throw new Error("Cannot read this folder");
    for (const path of paths) {
      const got = found.get(this.full(path));
      if (got) this.entries.set(path, got);
      else { this.entries.set(path, { entries: [], more: false, denied: true }); if (!this.exists(path)) { this.folders.delete(path); this.entries.delete(path); } }
    }
  }
  exists(path) { return !path || Boolean(this.entries.get(parent(path))?.entries.some(e => e.name === base(path))); }

  watch(cx, key) {
    const root = this.root;
    cx.spawn(async cx => {
      try {
        while (this.key === key && !this.closedNow) {
          const pending = this.watching = watchFolder(root), paths = await pending;
          if (this.key !== key || this.closedNow) return;
          if (paths.length) { await cx.sleep(150); this.dirty = true; }
        }
      } catch { /* the timer still refreshes */ }
    });
  }

  // Opens folders, loading the ones not seen yet.
  async unfold(paths) {
    const key = this.key;
    for (const p of paths) this.folders.add(p);
    const need = paths.filter(p => !this.entries.has(p));
    if (need.length) await this.load(need, () => this.key === key && !this.closedNow);
  }
  later(work, cx) {
    const key = this.key;
    cx.spawn(async cx => {
      try { await work(cx); } catch (e) {
        const text = String(e?.message ?? e);
        if (this.key === key) this.note = { ok: false, text }; else notify({ title: "Files", body: text, level: "error" });
      }
      this.redraw(cx);
    });
    cx.notify();
  }

  // ---- rows: { path, name, dir, depth, open, mark, ignored }

  ignored(path) { for (let p = path; p; p = parent(p)) if (this.marks.ignored.has(p)) return true; return false; }

  rows() {
    if (!this.root) return [];
    const open = !this.closed.has(""), out = [{ path: "", name: base(this.root.replace(/\/$/, "")) || this.root, dir: true, depth: 0, open }];
    if (!open) return out;
    const { files, ignored } = this.marks;
    if (this.view.changed) {
      const kids = new Map(); // folder -> its entries, made from the changed files alone
      const add = (path, dir) => { const up = parent(path); if (!kids.has(up)) kids.set(up, new Map()); if (kids.get(up).has(path)) return; kids.get(up).set(path, dir); if (up) add(up, true); };
      for (const path of files.keys()) add(path, false);
      const walk = (at, depth) => {
        for (const [path, dir] of [...(kids.get(at) ?? [])].sort((a, b) => Number(b[1]) - Number(a[1]) || (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : 1))) {
          const open = dir && !this.closed.has(path);
          out.push({ path, name: base(path), dir, depth, open, mark: files.get(path) });
          if (open) walk(path, depth + 1);
        }
      };
      walk("", 1);
      return out;
    }
    const walk = (at, depth, faded) => {
      const here = this.entries.get(at);
      for (const e of here?.entries ?? []) {
        const path = join(at, e.name), off = faded || ignored.has(path);
        if (off && !this.view.ignored) continue;
        const open = e.dir && this.folders.has(path);
        out.push({ path, name: e.name, dir: e.dir, depth, open, mark: files.get(path), ignored: off });
        if (open) walk(path, depth + 1, off);
      }
      if (here?.more) out.push({ path: `${at}\0more`, name: `… only the first ${PER_FOLDER} are shown`, depth, info: true });
      if (here?.denied) out.push({ path: `${at}\0denied`, name: `${onMac() ? "macOS" : "Windows"} does not let you open this folder`, depth, info: true });
    };
    walk("", 1, false);
    return out;
  }

  // ---- actions

  toggle(row, cx) {
    if (!row.path || this.view.changed) { this.closed.has(row.path) ? this.closed.delete(row.path) : this.closed.add(row.path); cx.notify(); return; }
    if (this.folders.has(row.path)) { this.folders.delete(row.path); cx.notify(); }
    else this.later(() => this.unfold([row.path]), cx);
  }

  // Every folder but the ignored ones (node_modules and such).
  expandAll(cx) {
    this.closed.clear();
    if (this.view.changed) { cx.notify(); return; }
    this.later(async cx => {
      const key = this.key;
      for (let at = [""], total = 0; at.length && this.key === key;) {
        const next = at.flatMap(dir => (this.entries.get(dir)?.entries ?? []).filter(e => e.dir).map(e => join(dir, e.name))).filter(p => !this.ignored(p));
        const part = next.slice(0, MANY - total);
        if (part.length) await this.unfold(part);
        total += part.length; this.redraw(cx);
        if (part.length < next.length) { if (this.key === key) this.say({ ok: true, text: `Stopped after ${MANY} folders` }, cx); return; }
        at = part;
      }
    }, cx);
  }
  collapseAll(cx) {
    this.folders.clear(); this.closed.clear();
    if (this.view.changed) for (const path of this.marks.files.keys()) for (let p = parent(path); p; p = parent(p)) this.closed.add(p);
    cx.notify();
  }

  // The file "Select Opened File" goes to: the one in the shown tab, however it was opened,
  // else the last one seen, else the newest one still open in this space.
  opened() {
    if (!this.root) return null;
    const slashes = path => path.replace(/\\/g, "/").replace(/\/$/, ""), top = `${slashes(this.root)}/`;
    const file = r => {
      const { root, on, file } = r?.target ?? {};
      if (!root || !file?.path || (on ?? null) !== (this.on ?? null)) return null;
      const full = `${slashes(root)}/${file.path}`;
      return full.startsWith(top) ? full.slice(top.length) : null;
    };
    const tabs = spaces().find(s => s.active)?.tabs ?? [], records = Object.values(store.tabs), shown = tabs.find(t => t.active)?.id;
    const now = shown && file(records.find(r => r.tab === shown));
    if (now) this.last = now;
    return this.last ?? records.filter(r => tabs.some(t => t.id === r.tab)).map(file).filter(Boolean).pop() ?? null;
  }
  reveal(path, cx) {
    this.later(async () => {
      const up = []; for (let p = parent(path); p; p = parent(p)) { up.unshift(p); this.closed.delete(p); }
      this.closed.delete("");
      if (!this.view.changed) { const key = this.key; await this.unfold(up); if (this.key !== key) return; }
      this.pick(path);
    }, cx);
  }
  pick(path) {
    this.selected = path;
    const at = this.rows().findIndex(r => r.path === path);
    if (at >= 0) this.scroll.scroll_to_item(at, "center");
  }

  open(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.text = undefined;
    if (!path) return;
    this.last = path;
    this.peek(cx); cx.notify();
  }

  // Reads the previewed file, and again whenever files change: an agent may be editing it.
  peek(cx) {
    const { file, key } = this;
    cx.spawn(async cx => {
      let text = null, error = null;
      try {
        text = await readTextFile(this.full(file), { on: this.on });
        if (text === null) error = "This file is no longer there";
        else if (text.includes("\0")) error = "Binary file, no text preview";
      } catch { error = "No preview: the file is binary, too large, or can't be read"; }
      if (this.file !== file || this.key !== key || this.closedNow) return;
      if (error) text = null;
      if (text === this.text && error === this.fileError) return;
      this.text = text; this.fileError = error;
      const value = text === null ? "" : text.length > 400000 ? text.slice(0, 400000) + "\n… (file cut short)" : text;
      if (error) { this.code?.release(); this.code = null; }
      else if (this.code) this.code.set_value(value);
      else {
        const t = theme(), ext = base(file).includes(".") ? file.split(".").pop().toLowerCase() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      }
      this.redraw(cx);
    });
  }

  diff(first, cx) {
    const files = workFiles([...this.marks.files].map(([path, m]) => ({ path, fresh: m === "?", conflict: m === "U", status: m === "?" ? "A" : m })));
    if (files.length) openDiff({ kind: "work", cwd: location().cwd, on: this.on ?? null, root: this.root, file: files.find(f => f.path === first) ?? files[0], files }, cx);
  }

  // Runs a change on disk, then shows its result.
  // work gets still(): false once the terminal has moved to another project.
  change(work, cx) {
    const key = this.key;
    this.note = null;
    this.later(async cx => { try { await saveEditors(this.root); await work(cx, () => this.key === key && !this.closedNow); } finally { this.pass = null; this.loading = false; this.refresh(cx); } }, cx);
  }
  problem(name, dir, from) {
    if (from !== undefined && /[\\/]/.test(name)) return "A name can't contain a slash";
    const parts = name.split(/[\\/]/);
    if (onMac()) { if (parts.some(p => !p || p === "." || p === ".." || /[\x00-\x1f]/.test(p))) return "macOS doesn't allow this name"; }
    else {
    if (parts.some(p => !p || p === "." || p === ".." || /[<>:"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p))) return "Windows doesn't allow this name";
    if (parts.some(p => /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) return "Windows keeps this name for itself";
    }
    const taken = this.entries.get(dir)?.entries.find(e => e.name.toLowerCase() === name.toLowerCase());
    return taken && taken.name !== from ? `${taken.name} already exists` : null;
  }
  create(dir, folder, cx) {
    openDialog(this, { title: folder ? "New Directory" : "New File", icon: folder ? icon("folder") : own("text"), text: `In ${dir || this.rows()[0]?.name}`, label: "Name:", button: "Create", problem: name => this.problem(name, dir),
      go: (name, _c, cx) => this.change(async (cx, still) => {
        const path = join(dir, name.replace(/\\/g, "/"));
        await this.disk.create(this.full(path), folder);
        if (!still()) return;
        this.entries.delete(dir); // it changed: list it again
        const up = []; for (let p = parent(path); p; p = parent(p)) up.unshift(p);
        await this.load(["", ...(dir ? [dir] : [])], still); if (!still()) return;
        await this.unfold(up); if (!still()) return;
        this.pick(path); if (!folder) this.last = path;
        this.redraw(cx);
      }, cx) }, cx);
  }
  rename(row, cx) {
    openDialog(this, { title: `Rename ${row.name}`, icon: row.dir ? icon("folder") : own("text"), label: "New name:", value: row.name, button: "Rename", problem: name => this.problem(name, parent(row.path), row.name),
      go: (name, _c, cx) => { if (name !== row.name) this.change(async (_cx, still) => {
        const to = join(parent(row.path), name), root = this.root;
        await this.disk.rename(this.full(row.path), this.full(to));
        moveTabs(root, row.path, to);
        if (!still()) return;
        const move = p => p === row.path ? to : p.startsWith(row.path + "/") ? to + p.slice(row.path.length) : p;
        this.folders = new Set([...this.folders].map(move)); this.selected = to; if (this.last) this.last = move(this.last);
        for (const p of [...this.entries.keys()]) if (p === row.path || p.startsWith(row.path + "/")) this.entries.delete(p);
      }, cx); } }, cx);
  }
  remove(row, cx) {
    openDialog(this, { title: `Delete ${row.name}?`, icon: icon("x"), text: `${row.dir ? "The folder and everything in it" : "The file"} goes to the ${onMac() ? "Trash" : "Recycle Bin"}.`, list: [row.path], button: "Delete",
      go: (_n, _c, cx) => this.change(async (_cx, still) => {
        await this.disk.recycle(this.full(row.path));
        if (!still()) return;
        for (const p of [...this.folders]) if (p === row.path || p.startsWith(row.path + "/")) { this.folders.delete(p); this.entries.delete(p); }
        this.selected = null; if (this.last === row.path || this.last?.startsWith(row.path + "/")) this.last = null;
      }, cx) }, cx);
  }

  copy(text, cx) { cx.write_to_clipboard(text); this.say({ ok: true, text: "Copied" }, cx); cx.notify(); }

  // Where a new file goes: the selected folder, or the selected file's.
  spot() { const row = this.rows().find(r => r.path === this.selected); return !row || row.info ? "" : row.dir ? row.path : parent(row.path); }
  newMenu(dir) { return [["New File…", cx => this.create(dir, false, cx), this.local()], ["New Directory…", cx => this.create(dir, true, cx), this.local()]]; }
  rowMenu(row) {
    const here = this.local(), full = this.full(row.path), native = this.native(full), gone = row.mark === "D";
    return [
      ...this.newMenu(row.dir ? row.path : parent(row.path)), null,
      ...(row.dir ? [] : [["Edit Source", () => this.edit(row.path), here && !gone], ["Open Preview", cx => this.open(row.path, cx), !gone]]),
      ...(row.mark ? [["Show Diff", cx => this.diff(row.path, cx)]] : []),
      ["Open in IntelliJ IDEA", cx => this.later(() => this.disk.idea(full), cx), here && !gone],
      ...(onMac() ? [["Open in Android Studio", cx => this.later(() => this.disk.studio(full), cx), here && !gone]] : []),
      [onMac() ? "Show in Finder" : "Show in Explorer", cx => this.later(() => this.disk.explorer(full), cx), here && !gone],
      ["Open in Terminal", () => run("tab.new", { folder: row.dir ? native : this.native(this.full(parent(row.path))) }), !this.on], null,
      ["Copy Path", cx => this.copy(native, cx)], ["Copy Relative Path", cx => this.copy(row.path || ".", cx)],
      ...(row.path ? [null, ["Rename…", cx => this.rename(row, cx), here && !gone], ["Delete…", cx => this.remove(row, cx), here && !gone]] : []),
    ];
  }

  onKey(e, cx) {
    if (e.key === "escape") { if (this.menu) this.menu = null; else if (this.file) this.open(null); else return; cx.stop_propagation(); cx.notify(); return; }
    if (this.file) return;
    const rows = this.rows().filter(r => !r.info), at = rows.findIndex(r => r.path === this.selected), row = rows[at], m = e.modifiers;
    if (m.control || m.alt || m.platform) return;
    if (e.key === "up" || e.key === "down") { const next = rows[at + (e.key === "down" ? 1 : -1)]; if (next) this.go(next.path); }
    else if (e.key === "right" && row?.dir) { if (!row.open) this.toggle(row, cx); else if (rows[at + 1]) this.go(rows[at + 1].path); }
    else if (e.key === "left" && row) { if (row.dir && row.open) this.toggle(row, cx); else if (row.path) this.go(parent(row.path)); }
    else if (e.key === "enter" && row) { if (row.dir) this.toggle(row, cx); else this.show(row, cx); }
    else if (e.key === "f4" && row && !row.dir) this.show(row, cx);
    else if ((e.key === "delete" || (onMac() && e.key === "backspace")) && row?.path && this.local() && row.mark !== "D") this.remove(row, cx);
    else if (e.key_char && e.key_char.length === 1 && e.key_char > " ") {
      // Typing jumps to the next name with those letters, as in the IDE.
      const now = Date.now();
      this.typed = (now - (this.typedAt ?? 0) < 1200 ? this.typed : "") + e.key_char.toLowerCase(); this.typedAt = now;
      const from = Math.max(0, at), hit = [...rows.slice(from), ...rows.slice(0, from)].find(r => r.name.toLowerCase().includes(this.typed));
      if (hit) this.go(hit.path);
    } else return;
    cx.stop_propagation(); cx.notify();
  }
  go(path) { this.selected = path; const at = this.rows().findIndex(r => r.path === path); if (at >= 0) this.scroll.scroll_to_item(at); }
  // Opens a file as a double-click does: to edit, or as a preview where that can't be.
  show(row, cx) { if (row.mark === "D") this.diff(row.path, cx); else if (canEdit(this.on)) this.edit(row.path); else this.open(row.path, cx); }
  edit(path) { this.last = path; openEditor({ cwd: location().cwd, on: this.on ?? null, root: this.root }, path); }

  // ---- drawing

  set(change, cx) { Object.assign(this.view, change); remember("view", this.view); cx.notify(); }
  menuOn(element, items) { return element.on_mouse_down("left", () => { this.pending = items(); }); }
  tool(id, path, tip, go, t, on = true) {
    return div().id(id).p(5).flex_none().rounded(5).tooltip(tip).when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .when(on && Boolean(go), e => e.on_click((_e, cx) => go(cx))).child(svg(path).size(15).text_color(on ? t.muted : t.input));
  }

  header(t) {
    const bar = h_flex().h(38).flex_none().pl(8).pr(8).gap(2).items_center().border_b(1).border_color(t.border), hide = this.tool("hide", icon("minus"), "Hide", () => run("layout.hide", { id: "panel" }), t);
    if (this.file) return bar
      .child(this.tool("back", icon("chevron-left"), "Back to Project", cx => { this.open(null); cx.notify(); }, t))
      .child(div().flex_none().max_w(this.size.width * 0.5).truncate().font_medium().child(base(this.file))).child(div().flex_1().min_w(0).pl(6).truncate().text_size(12).text_color(t.dim).child(parent(this.file)))
      .when(this.local(), e => e.child(this.tool("idea", own("push"), "Open in IntelliJ IDEA", cx => { const path = this.full(this.file); this.later(() => this.disk.idea(path), cx); }, t))).child(hide);
    const v = this.view, flip = (label, name) => [label, cx => this.set({ [name]: !v[name] }, cx), true, v[name]];
    return bar
      .child(this.menuOn(h_flex().id("scope").h(26).px(7).gap(4).items_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover)), () => [["Project", cx => this.set({ changed: false }, cx), true, !v.changed], ["Changed Files", cx => this.set({ changed: true }, cx), this.repo, v.changed]])
        .child(div().font_medium().child(v.changed ? "Changes" : "Project")).child(svg(icon("chevron-down")).size(12).text_color(t.muted)))
      .child(div().flex_1())
      .child(this.menuOn(this.tool("new", icon("plus"), this.local() ? "New File or Directory" : "Files can be added on this computer only", null, t, this.local() && Boolean(this.root)), () => this.local() && this.root ? this.newMenu(this.spot()) : null))
      .child(div().w(1).h(18).mx(4).bg(t.border))
      .child(this.tool("locate", own("locate"), "Select Opened File", cx => this.reveal(this.opened(), cx), t, Boolean(this.opened())))
      .child(this.tool("expand", own("expand"), "Expand All", cx => this.expandAll(cx), t))
      .child(this.tool("collapse", own("collapse"), "Collapse All", cx => this.collapseAll(cx), t))
      .child(this.menuOn(this.tool("more", own("more"), "Options", null, t), () => [
        ["Refresh", cx => { this.markText = null; this.refresh(cx); }], null,
        flip("Show Ignored Files", "ignored"), flip("Open Folders with Single Click", "clickDir"), flip("Open Files with Single Click", "clickFile")]))
      .child(hide);
  }

  // A virtual list's rows can't take handlers: the list reports which row, and the
  // press before it (this.press) tells how often and where.
  clicked(id, cx) {
    const r = this.rows().find(r => r.path === (id === "/" ? "" : id)), { x = 0, count = 1 } = this.press ?? {};
    this.handle.focus();
    if (!r || r.info) return;
    this.selected = r.path;
    const left = 6 + r.depth * 17, single = r.dir ? this.view.clickDir : this.view.clickFile;
    if (r.dir && x >= left - 3 && x <= left + 17) this.toggle(r, cx); // the arrow
    else if (single ? count === 1 : count === 2) r.dir ? this.toggle(r, cx) : this.show(r, cx);
    cx.notify();
  }

  row(r, t) {
    const chosen = this.selected === r.path, line = h_flex().w_full().h(ROW).flex_none().pr(8).pl(6 + r.depth * 17).gap(6).items_center().rounded(5);
    if (r.info) return line.pl(26 + r.depth * 17).text_color(t.dim).child(div().min_w(0).truncate().child(r.name));
    const tone = r.mark ? { A: t.ansi2, "?": t.ansi1, U: t.ansi1, D: t.dim, M: t.ansi4 }[r.mark] : r.ignored ? t.ansi3 : t.foreground;
    return line.cursor_pointer().when(chosen, e => e.bg(t.accent + "3c")).when(!chosen, e => e.hover(s => s.bg(t.hover)))
      .child(div().size(14).flex_none().flex().items_center().justify_center().when(r.dir, e => e.child(svg(icon(r.open ? "chevron-down" : "chevron-right")).size(12).text_color(t.muted))))
      .child(r.dir ? folderIcon(!r.path) : fileIcon(r.name))
      .child(div().min_w(0).when(!r.path, e => e.flex_none().max_w(this.size.width * 0.6).font_semibold()).truncate().text_color(tone).when(r.mark === "D", e => e.line_through()).child(r.name))
      .when(!r.path, e => e.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.native(this.root))));
  }

  render(cx) {
    const t = theme();
    if (!checking() && this.showing() && JSON.stringify(location()) !== this.key) this.refresh(cx);
    const rows = this.file ? [] : this.rows(), font = settings();
    const empty = this.error ?? (!this.entries.size ? "Loading files…" : this.view.changed && rows.length === 1 && rows[0].open ? "No changed files" : null);
    const place = (e, cx) => {
      const items = this.pending, z = settings().zoom || 1;
      this.pending = null;
      if (!items) return;
      this.menu = e.local_position ? { items, x: e.local_position.x / z, y: e.local_position.y / z } : null;
      cx.notify();
    };
    return v_flex().id("project-panel").size_full().min_h(0).relative().overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.8)
      .track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .on_size_change((s, cx) => { const z = settings().zoom || 1; this.size = { width: s.width / z, height: s.height / z }; cx.notify(); })
      .on_mouse_down("left", place).on_mouse_down("right", place)
      .child(this.header(t))
      .child(this.file
        ? this.code ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0) : div().flex_1().p(12).text_color(t.dim).child(this.fileError ?? "Loading file…")
        : v_flex().flex_1().min_h(0).pt(4).px(6)
          .child(div().flex_1().min_h(0).relative()
            .child(div().absolute().inset_0()
              .on_mouse_down("left", e => { this.press = { x: (e.local_position?.x ?? 0) / (settings().zoom || 1), count: e.click_count ?? 1 }; })
              .child(v_virtual_list("project-rows", rows.length, ROW, i => rows[i].path || "/", range => rows.slice(range.start, range.end).map(r => this.row(r, t)))
                .on_item_click((id, cx) => this.clicked(id, cx))
                .on_item_secondary_click((id, _e, cx) => {
                  const r = rows.find(r => r.path === (id === "/" ? "" : id));
                  this.handle.focus();
                  if (r && !r.info) { this.selected = r.path; this.pending = this.rowMenu(r); }
                  cx.notify();
                }).track_scroll(this.scroll).size_full()))
            .child(Scrollbar.vertical("project-rows").absolute().inset_0())
            .when(Boolean(empty), e => e.child(div().absolute().top(rows.length * ROW + 4).left(10).right(10).text_color(this.error ? t.ansi1 : t.dim).child(empty ?? "")))))
      .when(Boolean(this.note), e => e.child(h_flex().flex_none().px(10).py(5).gap(6).items_start().border_t(1).border_color(t.border).text_size(12)
        .child(div().id("project-note").flex_1().min_w(0).max_h(96).overflow_y_scroll().text_color(this.note?.ok ? t.muted : t.ansi1).child(this.note?.text ?? ""))
        .child(this.tool("note-x", icon("x"), "Close", cx => { this.note = null; cx.notify(); }, t))))
      .children(this.menu ? [menuView(this.menu, this.size, cx => { this.menu = null; cx.notify(); }, t)] : []);
  }
}

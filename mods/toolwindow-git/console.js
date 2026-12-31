// The Git panel's Console tab: the git commands the panels ran and what git said.
// Other files take `exec` from here, which is Herdr's own plus a note of the run.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { exec as herdrExec, readTextFile, settings, theme } from "herdr";
import { add, isQuiet, commandText, outputText, entryRows, entryText } from "./history.js";
import { makeState } from "./state.js";
import { icon, own } from "./ui.js";

// Shared by every panel, and kept when the mod reloads. Never written to disk.
const store = globalThis.gitConsole ??= { entries: [], version: 0, next: 1 };
const place = (root, on) => JSON.stringify([root ?? null, on ?? null]);

export async function exec(program, args, options = {}) {
  if (program !== "git") return herdrExec(program, args, options);
  const quiet = isQuiet(args), entry = { id: store.next++, at: Date.now(), root: options.cwd ?? null, place: place(options.cwd, options.on), command: commandText(args), quiet, running: true, code: null, out: "", err: "", ms: 0 };
  add(store.entries, entry); store.version++;
  try {
    const r = await herdrExec(program, args, options);
    entry.code = r.code; entry.err = outputText(r.stderr ?? "");
    // A look-up's answer is what the panel already shows; its size is enough.
    entry.out = quiet ? "" : outputText(r.stdout ?? "");
    return r;
  } catch (e) { entry.err = outputText(String(e?.message ?? e)); throw e; }
  finally { entry.running = false; entry.ms = Date.now() - entry.at; store.version++; if (!quiet) store.changes = (store.changes ?? 0) + 1; }
}

// The one check of a repository that all panels use. The sidebar reads it from the store.
export const repo = store.repo = makeState({ exec, read: (path, on) => readTextFile(path, { on }), changes: () => store.changes ?? 0, now: () => Date.now() });

const LINE = 19, PAD = 12, SIZE = 12.5;
export class Console {
  constructor() {
    this.scroll = VirtualListScrollHandle.new();
    this.all = false; this.follow = true; this.made = null;
  }
  version() { return store.version; }
  entries(panel) { const here = place(panel.root, panel.on); return store.entries.filter(e => e.place === here && (this.all || !e.quiet)); }
  clear(panel) { const here = place(panel.root, panel.on); store.entries = store.entries.filter(e => e.running || e.place !== here); store.version++; }

  lay(panel, width) {
    const cols = Math.max(20, Math.floor((width - 34 - PAD * 2 - 10) / (SIZE * 0.62))), key = [store.version, cols, this.all, panel.key].join("|");
    if (this.made === key) return;
    this.made = key;
    this.rows = this.entries(panel).flatMap(e => entryRows(e, cols).map((r, i) => ({ ...r, id: `${e.id}:${i}` })));
    if (this.follow && this.rows.length) this.scroll.scroll_to_bottom();
  }
  menu(panel, id) {
    const e = store.entries.find(e => e.id === Number(id.split(":")[0]));
    if (!e) return null;
    const said = [e.out, e.err].filter(Boolean).join("\n"), copy = text => cx => cx.write_to_clipboard(text);
    return [["Copy Command", copy(e.command), true, undefined, { icon: own("copy") }], ["Copy Output", copy(said), Boolean(said)], ["Copy All", cx => this.copyAll(panel, cx)], null,
      ["Clear All", cx => { this.clear(panel); cx.notify(); }, true, undefined, { icon: own("trash") }]];
  }
  copyAll(panel, cx) { cx.write_to_clipboard(this.entries(panel).map(entryText).join("\n\n")); }

  buttons(panel) {
    const any = this.entries(panel).length > 0;
    return [
      ["end", icon("chevron-down"), "Scroll to the End", cx => { this.follow = !this.follow; this.made = null; cx.notify(); }, true, this.follow],
      ["quiet", own("eye"), this.all ? "Hide Background Commands" : "Show Background Commands", cx => { this.all = !this.all; cx.notify(); }, true, this.all],
      ["copy", own("copy"), "Copy All", cx => this.copyAll(panel, cx), any], null,
      ["clear", own("trash"), "Clear All", cx => { this.clear(panel); cx.notify(); }, any],
    ];
  }

  render(panel, t, width) {
    this.lay(panel, width);
    const tones = { command: t.ansi4, out: t.foreground, error: t.ansi1, end: t.dim }, font = settings().font_family;
    return h_flex().flex_1().min_h(0).items_stretch().child(panel.buttonStrip("console-strip", this.buttons(panel), t))
      .child(div().flex_1().min_w(0).min_h(0).h_full().relative()
        .child(v_virtual_list("git-console", this.rows.length, LINE, i => this.rows[i].id, range => this.rows.slice(range.start, range.end).map(r =>
          div().h(LINE).w_full().px(PAD).flex().items_center().overflow_hidden().whitespace_nowrap().font_family(font).text_size(SIZE).text_color(tones[r.kind]).child(r.text || " ")))
          .on_item_click(() => panel.handle.focus())
          .on_item_secondary_click((id, _e, cx) => { panel.pending = this.menu(panel, id); panel.handle.focus(); cx.notify(); })
          .track_scroll(this.scroll).size_full())
        .child(Scrollbar.vertical("git-console").absolute().inset_0())
        .when(!this.rows.length, e => e.child(v_flex().absolute().top(12).left(14).text_color(t.dim).child("Git commands you run from these panels, and what Git answers, show up here."))));
  }
}

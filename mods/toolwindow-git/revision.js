// "Show Repository at Revision": every file as it was at a commit, read-only.
// spec: { title, paths, load(path) -> text, single } (single: just the one file)
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, v_virtual_list } from "gpui-base";
import { props, closeOverlay, settings, theme } from "herdr";
import { present, requestOf } from "./request.js";
import { treeRows } from "./git.js";
import { icon, fileIcon, folderIcon } from "./ui.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
export function openRevision(panel, spec, cx) { present(panel, spec, { kind: "dialog", width: 0.8, height: 0.84, props: { view: "revision" } }, cx); }

export class RevisionWindow {
  constructor(id, cx) {
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.spec = this.request?.spec;
    if (!this.spec) return;
    this.handle = cx.focus_handle(); this.handle.focus();
    this.closed = new Set();
    for (const p of this.spec.paths) for (let at = p.indexOf("/"); at > 0; at = p.indexOf("/", at + 1)) this.closed.add(`/${p.slice(0, at)}`);
    this.lay();
    if (this.spec.single) this.pick(`f:${this.spec.paths[0]}`, cx);
  }
  close() { if (this.request) this.request.settled = true; this.code?.release(); }
  lay() { this.rows = treeRows(this.spec.paths, p => p, { closed: this.closed }).map(r => ({ ...r, id: r.dir ? r.id : `f:${r.item}` })); }

  pick(id, cx) {
    this.handle.focus();
    if (!id.startsWith("f:")) { this.closed.has(id) ? this.closed.delete(id) : this.closed.add(id); this.lay(); cx.notify(); return; }
    const path = this.file = id.slice(2);
    this.code?.release(); this.code = null; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const text = await this.spec.load(path), t = theme(), ext = path.split(".").pop().toLowerCase();
        if (this.file !== path) return;
        if (text.includes("\0")) this.error = "Binary file, no text preview";
        else this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file cut short)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch (e) { if (this.file === path) this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  render() {
    const t = theme(), spec = this.spec, font = settings();
    if (!spec) return div().p(12).bg(t.popover).text_color(t.dim).child("Closed");
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.8).track_focus(this.handle)
      .child(h_flex().h(38).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().max_w(520).truncate().font_semibold().child(spec.title)).child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.file ?? `${spec.paths.length} files`))
        .child(div().id("rev-x").p(5).rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child(svg(icon("x")).size(13).text_color(t.muted))))
      .child(h_flex().flex_1().min_h(0).items_stretch()
        .children(spec.single ? [] : [div().w(300).flex_none().h_full().relative().border_r(1).border_color(t.border)
          .child(div().absolute().inset_0().p(6).child(v_virtual_list("revision-rows", this.rows.length, 24, i => this.rows[i].id, range => this.rows.slice(range.start, range.end).map(r =>
            h_flex().w_full().h(24).pl(4 + r.depth * 16).pr(6).gap(6).items_center().rounded(5).when(r.id === `f:${this.file}`, e => e.bg(t.accent + "3c")).hover(s => s.bg(t.hover))
              .child(div().size(12).flex_none().children(r.dir ? [svg(icon(r.open ? "chevron-down" : "chevron-right")).size(12).text_color(t.muted)] : []))
              .child(r.dir ? folderIcon() : fileIcon(r.name)).child(div().min_w(0).truncate().child(r.name)))).on_item_click((id, cx) => this.pick(id, cx)).size_full()))
          .child(Scrollbar.vertical("revision-rows").absolute().inset_0())])
        .child(this.code ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_w(0).h_full() : div().flex_1().p(14).text_color(t.dim).child(this.error ?? (this.file ? "Loading file…" : "Choose a file to see it as it was"))));
  }
}

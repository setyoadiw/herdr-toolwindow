// "Interactively Rebase from Here": pick what happens to each commit, then start.
// spec: { entries (oldest first), branch, note, go(entries, cx) }
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { present, requestOf } from "./request.js";
import { problem } from "./rewrite.js";
import { icon } from "./ui.js";

const ACTIONS = [["pick", "Pick", "p"], ["reword", "Reword", "r"], ["squash", "Squash", "s"], ["fixup", "Fixup", "f"], ["drop", "Drop", "d"]];
export function openRebase(panel, spec, cx) { present(panel, spec, { kind: "dialog", width: 760, height: 540, props: { view: "rebase" } }, cx); }

export class RebaseWindow {
  constructor(id, cx) {
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.spec = this.request?.spec;
    if (!this.spec) return;
    this.entries = this.spec.entries.map(e => ({ ...e }));
    this.before = JSON.stringify(this.entries);
    this.at = 0;
    this.message = TextareaState.new({ rows: 5 });
    this.message.on("change", (_e, cx) => { const e = this.entries[this.at]; if (e && this.editable(e)) e.message = this.message.value(); cx.notify(); });
    this.handle = cx.focus_handle(); this.handle.focus();
    this.select(0);
  }
  close() { if (this.request) this.request.settled = true; }
  editable(e) { return e.action === "reword" || e.action === "squash"; }
  select(at) { this.at = Math.max(0, Math.min(at, this.entries.length - 1)); this.message.set_value(this.entries[this.at].message); }
  set(action) { this.entries[this.at].action = action; if (action === "reword") { this.message.set_value(this.entries[this.at].message); this.message.focus(); } }
  move(by) {
    const to = this.at + by;
    if (!this.entries[to]) return;
    [this.entries[this.at], this.entries[to]] = [this.entries[to], this.entries[this.at]];
    this.at = to;
  }
  bad() { return problem(this.entries) ?? (this.entries.some(e => e.action === "reword" && !e.message.trim()) ? "A reworded commit needs a message" : JSON.stringify(this.entries) === this.before && !this.spec.ready ? "Nothing changed yet" : null); }
  start() {
    if (this.bad()) return;
    const entries = this.entries;
    this.request.go = cx => this.spec.go(entries, cx);
    this.request.settled = true; closeOverlay(this.overlay);
  }

  onKey(e, cx) {
    if (!this.handle.is_focused()) return;
    const hit = ACTIONS.find(a => a[2] === e.key), m = e.modifiers;
    if (e.key === "up" || e.key === "down") { const by = e.key === "down" ? 1 : -1; if (m.alt || m.shift) this.move(by); else this.select(this.at + by); }
    else if (hit && !m.control && !m.alt) this.set(hit[0]);
    else return;
    cx.stop_propagation(); cx.notify();
  }

  render() {
    const t = theme(), spec = this.spec;
    if (!spec) return div().p(12).bg(t.popover).text_color(t.dim).child("Closed");
    const chosen = this.entries[this.at], bad = this.bad(), tones = { pick: t.muted, reword: t.ansi4, squash: t.ansi5, fixup: t.ansi5, drop: t.ansi1 };
    const button = (id, label, on, primary, go) => div().id(id).h(28).px(14).flex().flex_none().items_center().rounded(6).border_1().border_color(primary && on ? t.solid : t.input).bg(primary && on ? t.solid : t.popover)
      .text_color(!on ? t.dim : primary ? t.solid_foreground : t.foreground).when(on, e => e.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => { go(cx); cx.notify(); })).child(label);
    const small = (id, label, active, on, go) => div().id(id).h(24).px(9).flex().flex_none().items_center().rounded(5).text_size(12).when(active, e => e.bg(t.accent + "3c")).text_color(on ? t.foreground : t.dim)
      .when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { go(); cx.notify(); })).child(label);
    return v_flex().size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(12.8).track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .child(h_flex().h(40).flex_none().px(14).items_center().border_b(1).border_color(t.border).child(div().flex_1().min_w(0).truncate().font_semibold().child(`Rebasing ${this.entries.length} commits on ${spec.branch}`))
        .child(div().id("rebase-x").p(4).rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child(svg(icon("x")).size(12).text_color(t.muted))))
      .child(h_flex().h(36).flex_none().px(10).gap(3).items_center().border_b(1).border_color(t.border)
        .children(ACTIONS.map(([id, label]) => small(`ra-${id}`, label, chosen.action === id, true, () => this.set(id))))
        .child(div().flex_1()).child(small("ra-up", "Move Up", false, this.at > 0, () => this.move(-1))).child(small("ra-down", "Move Down", false, this.at < this.entries.length - 1, () => this.move(1))))
      .child(div().flex_1().min_h(0).relative().bg(t.background)
        .child(v_flex().id("rebase-rows").absolute().inset_0().overflow_y_scroll().p(6).children(this.entries.map((e, i) =>
          h_flex().id(`re-${e.hash}`).h(26).flex_none().px(8).gap(10).items_center().rounded(5).cursor_pointer().when(i === this.at, el => el.bg(t.accent + "3c")).when(i !== this.at, el => el.hover(s => s.bg(t.hover)))
            .on_click((_e, cx) => { this.select(i); this.handle.focus(); cx.notify(); })
            .child(div().w(52).flex_none().text_color(tones[e.action]).child(e.action)).child(div().w(66).flex_none().text_color(t.dim).child(e.hash.slice(0, 8)))
            .child(div().flex_1().min_w(0).truncate().when(e.action === "fixup" || e.action === "squash", el => el.pl(16)).when(e.action === "drop", el => el.line_through().text_color(t.dim)).child((e.action === "reword" ? e.message.trim().split("\n")[0] : e.subject) || "(no message)")))))
        .child(Scrollbar.vertical("rebase-rows").absolute().inset_0()))
      .child(v_flex().flex_none().px(14).pt(10).pb(12).gap(8).border_t(1).border_color(t.border)
        .child(div().h(96).p(8).rounded(6).border_1().border_color(this.editable(chosen) ? t.accent : t.border).bg(t.background).overflow_hidden()
          .child(this.editable(chosen) ? Textarea.new(this.message).size_full().text_size(12.8).text_color(t.foreground) : div().id("rebase-text").size_full().overflow_y_scroll().text_color(t.dim).child(chosen.message.trim() || "(no message)")))
        .child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).text_size(12).text_color(bad ? t.dim : t.ansi3).child(bad ?? spec.note ?? ""))
          .child(button("rebase-go", "Start Rebasing", !bad, true, () => this.start())).child(button("rebase-no", "Cancel", true, false, () => closeOverlay(this.overlay)))));
  }
}

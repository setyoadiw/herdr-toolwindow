// A one-field dialog like JetBrains' Create Branch: a name, checkboxes, two buttons.
// Without `label` it only asks: `text`, and `list` (lines) under it.
// spec: { title, icon, label, value, placeholder, button, checks: [{ id, label, on }],
//         problem(name, checks), warning(name, checks), go(name, checks, cx) }
// With `area` the name is a message of several lines (Ctrl+Enter confirms).
// choices: [{ id, label, text }] picks one, first `choice`; go gets it as checks.choice.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { present, requestOf } from "./request.js";

const icon = name => `mods/workspace-chrome/${name}.svg`;

export function openDialog(panel, spec, cx) {
  present(panel, spec, { kind: "dialog", width: spec.area ? 560 : 440, props: { view: "dialog" } }, cx);
}

export class Dialog {
  constructor(id, cx) {
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.spec = this.request?.spec;
    if (!this.spec) return;
    const value = this.spec.value ?? "";
    this.checks = Object.fromEntries((this.spec.checks ?? []).map(c => [c.id, c.on]));
    if (this.spec.choices) this.checks.choice = this.spec.choice ?? this.spec.choices[0].id;
    this.tried = false;
    this.input = this.spec.area ? TextareaState.new({ rows: 8 }) : InputState.new({ value, placeholder: this.spec.placeholder ?? "" });
    if (this.spec.area) this.input.set_value(value);
    this.input.on("change", (_e, cx) => { this.tried = true; cx.notify(); });
    if (!this.spec.area) this.input.on("submit", (_e, cx) => this.submit(cx));
    this.handle = cx.focus_handle();
    const take = () => { if (!this.spec.label) { this.handle.focus(); return; } this.input.focus(); if (!this.spec.area) this.input.set_selected_range({ start: 0, end: value.length }); };
    take();
    // A popup closing at the same moment hands the keyboard elsewhere: take it back.
    cx.timer.after(150, () => { if (this.input.value() === value) take(); });
  }

  close() { if (this.request) this.request.settled = true; }
  name() { return this.input.value().trim(); }

  submit(cx) {
    const name = this.name(), checks = { ...this.checks };
    this.tried = true;
    if ((this.spec.label && !name) || this.spec.problem?.(name, checks)) { cx.notify(); return; }
    this.request.go = cx => this.spec.go(name, checks, cx);
    this.request.settled = true;
    closeOverlay(this.overlay);
  }

  check(c, t) {
    const on = this.checks[c.id];
    return h_flex().id(`check-${c.id}`).gap(7).items_center().cursor_pointer().on_click((_e, cx) => { this.checks[c.id] = !on; this.tried = true; cx.notify(); })
      .child(div().size(15).flex_none().flex().items_center().justify_center().rounded(3).border_1().border_color(on ? t.accent : t.input).when(on, e => e.bg(t.accent).child(svg(icon("check")).size(11).text_color(t.accent_foreground))))
      .child(c.label);
  }

  button(id, label, primary, enabled, go, t) {
    return div().id(id).h(28).px(16).flex().items_center().rounded(6).border_1().border_color(primary && enabled ? t.solid : t.input)
      .bg(primary && enabled ? t.solid : t.popover).text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground)
      .when(enabled, e => e.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => go(cx))).child(label);
  }

  render() {
    const t = theme(), spec = this.spec;
    if (!spec) return div().p(12).bg(t.popover).text_color(t.dim).child("Open this from the Git panel");
    const name = this.name(), problem = name ? spec.problem?.(name, this.checks) : null, warning = (name || !spec.label) && !problem ? spec.warning?.(name, this.checks) : null;
    const message = this.tried || !spec.label ? problem ?? warning : null;
    return v_flex().w_full().track_focus(this.handle).on_key_down((e, cx) => { if (e.key === "enter" && (!spec.label || (spec.area && (e.modifiers.control || e.modifiers.platform)))) { this.submit(cx); cx.stop_propagation(); } }).p(14).gap(12).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .child(h_flex().items_center().gap(8)
        .child(svg(spec.icon ?? icon("git-branch")).size(14).flex_none().text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(spec.title))
        .child(div().id("dialog-x").p(4).rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child(svg(icon("x")).size(12).text_color(t.muted))))
      .when(Boolean(spec.text), e => e.child(div().text_color(t.muted).child(spec.text ?? "")))
      .when(Boolean(spec.list?.length), e => e.child(v_flex().px(10).py(7).gap(3).rounded(6).bg(t.background).border_1().border_color(t.border).text_size(12)
        .children([...(spec.list ?? []).slice(0, 8), ...(spec.list?.length > 8 ? [`… and ${spec.list.length - 8} more`] : [])].map(l => div().truncate().child(l)))))
      .when(Boolean(spec.area), e => e.child(div().h(170).p(8).rounded(6).border_1().border_color(t.accent).bg(t.background).overflow_hidden().child(spec.area ? Textarea.new(this.input).size_full().text_size(12.8).text_color(t.foreground) : div())))
      .children((spec.choices ?? []).map(c => {
        const on = this.checks.choice === c.id;
        return h_flex().id(`choice-${c.id}`).gap(9).items_start().cursor_pointer().on_click((_e, cx) => { this.checks.choice = c.id; this.tried = true; cx.notify(); })
          .child(div().mt(2).size(14).flex_none().flex().items_center().justify_center().rounded(7).border_1().border_color(on ? t.accent : t.input).when(on, e => e.child(div().size(7).rounded(4).bg(t.accent))))
          .child(v_flex().flex_1().min_w(0).child(div().font_medium().child(c.label)).child(div().text_size(12).text_color(t.dim).child(c.text)));
      }))
      .when(Boolean(spec.label && !spec.area), e => e.child(h_flex().items_center().gap(10)
        .child(div().flex_none().child(spec.label ?? ""))
        .child(div().flex_1().min_w(0).h(30).px(8).rounded(6).border_1().border_color(this.tried && problem ? t.ansi1 : t.accent).bg(t.background).child(Input.new(this.input).h_full().text_size(12.8).text_color(t.foreground)))))
      .when(Boolean(spec.checks?.length), e => e.child(h_flex().gap(20).children((spec.checks ?? []).map(c => this.check(c, t)))))
      .when(Boolean(message), e => e.child(div().text_size(12).text_color(problem ? t.ansi1 : t.ansi3).child(message ?? "")))
      .child(h_flex().justify_end().gap(8)
        .child(this.button("dialog-ok", spec.button, true, Boolean(name || !spec.label) && !problem, cx => this.submit(cx), t))
        .child(this.button("dialog-no", "Cancel", false, true, () => closeOverlay(this.overlay), t)));
  }
}

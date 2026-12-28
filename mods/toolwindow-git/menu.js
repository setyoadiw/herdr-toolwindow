// A right-click menu in its own popup, so it can be taller than the panel.
// Items as in ui.js's menuView, with a fifth part: { icon, key }.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { props, closeOverlay, settings, theme } from "herdr";
import { present, requestOf } from "./request.js";

const LINE = 25, GAP = 11, PAD = 6;
export function openMenu(panel, items, at, cx) {
  const z = settings().zoom || 1, view = globalThis.window.viewport_size(), width = items.some(i => i?.[4]?.key) ? 330 : 280;
  const full = items.reduce((n, i) => n + (i ? LINE : GAP), PAD * 2 + 2), height = Math.min(full, Math.floor(view.height / z) - 16);
  const x = Math.max(8, Math.min(at.x, view.width - width * z - 8)), y = Math.max(8, Math.min(at.y, view.height - height * z - 8));
  present(panel, { items, height }, { kind: "popup", frame: "none", width, height, at: { x, y }, props: { view: "menu" } }, cx);
}

export class Menu {
  constructor(id, cx) {
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.items = this.request?.spec.items ?? [];
    this.at = -1;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
  }
  close() { if (this.request) this.request.settled = true; }
  pick(go) { this.request.go = go; this.request.settled = true; closeOverlay(this.overlay); }

  onKey(e, cx) {
    const usable = i => this.items[i] && this.items[i][2] !== false;
    if (e.key === "up" || e.key === "down") {
      const step = e.key === "down" ? 1 : -1, n = this.items.length;
      let i = this.at < 0 && step < 0 ? 0 : this.at;
      for (let tries = 0; tries < n; tries++) { i = (i + step + n) % n; if (usable(i)) { this.at = i; this.scroll.scroll_to_item(i); break; } }
    } else if (e.key === "enter" && usable(this.at)) this.pick(this.items[this.at][1]);
    else if (e.key === "escape") closeOverlay(this.overlay);
    else return;
    cx.stop_propagation(); cx.notify();
  }

  render() {
    const t = theme(), icons = this.items.some(i => i?.[4]?.icon || i?.[3] !== undefined);
    if (!this.request) return div();
    return v_flex().id("git-menu").w_full().h(this.request.spec.height).rounded(8).overflow_hidden().bg(t.popover).border_1().border_color(t.border).text_color(t.foreground).text_size(12.8)
      .track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .child(v_flex().id("git-menu-rows").size_full().overflow_y_scroll().track_scroll(this.scroll).p(PAD).children(this.items.map((item, i) => {
        if (!item) return div().h(GAP).flex_none().px(8).flex().items_center().child(div().w_full().h(1).bg(t.border));
        const [label, go, on = true, checked, { icon = checked ? "mods/workspace-chrome/check.svg" : null, key } = {}] = item;
        return h_flex().id(`gm-${i}`).h(LINE).flex_none().px(8).gap(8).items_center().rounded(5).when(this.at === i, e => e.bg(t.selected)).when(!on, e => e.text_color(t.dim).opacity(0.65))
          .when(on, e => e.cursor_pointer().hover(s => s.bg(t.accent + "3c")).on_click(() => this.pick(go)))
          .when(icons, e => e.child(div().size(15).flex_none().children(icon ? [svg(icon).size(15).text_color(on ? t.muted : t.dim)] : [])))
          .child(div().flex_1().min_w(0).truncate().child(label))
          .when(Boolean(key), e => e.child(div().flex_none().text_color(t.dim).child(key ?? "")));
      })));
  }
}

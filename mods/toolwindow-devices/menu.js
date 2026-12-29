// The ⋮ and right-click menu, in its own popup. It only answers: work started in a
// popup would stop when that closes, so the panel does it. Items: [label, go, enabled], null for a line.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props, settings, theme } from "herdr";

const LINE = 26, GAP = 9, PAD = 6, WIDTH = 230;
// On globalThis: once another mod was added or removed, Herdr runs new popups from a new
// copy of this file, and that one has to find what the panel's copy put here.
const asked = globalThis.toolwindowDeviceMenus ??= { open: new Map(), last: 0 }, { open } = asked;
export function openMenu(items, at, cx) {
  const z = settings().zoom || 1, view = globalThis.window.viewport_size(), height = items.reduce((n, i) => n + (i ? LINE : GAP), PAD * 2 + 2), id = String(++asked.last), request = { items, height, go: null, over: false };
  open.set(id, request);
  openOverlay({ mod: "toolwindow-devices", kind: "popup", frame: "none", width: WIDTH, height, at: { x: Math.max(8, Math.min(at.x, view.width - WIDTH * z - 8)), y: Math.max(8, Math.min(at.y, view.height - height * z - 8)) }, props: { view: "menu", request: id } });
  cx.spawn(async cx => { while (!request.over) await cx.sleep(40); open.delete(id); if (request.go) { request.go(cx); cx.notify(); } });
}

export class Menu {
  constructor(id, cx) { this.request = open.get(id); this.at = -1; this.handle = cx.focus_handle(); this.handle.focus(); }
  close() { if (this.request) this.request.over = true; }
  pick(i) { const item = this.request.items[i]; if (!item || item[2] === false) return; this.request.go = item[1]; this.request.over = true; closeOverlay(props().overlay); }
  key(e, cx) {
    const { items } = this.request;
    if (e.key === "escape") closeOverlay(props().overlay);
    else if (e.key === "enter") this.pick(this.at);
    else if (e.key === "up" || e.key === "down") { for (let n = 0, i = this.at; n < items.length; n++) { i = (i + (e.key === "down" ? 1 : items.length - 1) + (this.at < 0 && e.key === "up" && !n ? 1 : 0)) % items.length; if (items[i] && items[i][2] !== false) { this.at = i; break; } } } else return;
    cx.stop_propagation(); cx.notify();
  }
  render() {
    const t = theme();
    if (!this.request) return div();
    return v_flex().id("dev-menu").w_full().h(this.request.height).p(PAD).rounded(8).bg(t.popover).border_1().border_color(t.border).text_color(t.foreground).text_size(12.8).track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .children(this.request.items.map((item, i) => !item ? div().h(GAP).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border))
        : h_flex().id(`dm-${i}`).h(LINE).flex_none().px(8).items_center().rounded(5).when(this.at === i, e => e.bg(t.selected)).when(item[2] === false, e => e.text_color(t.dim).opacity(0.6)).when(item[2] !== false, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.pick(i))).child(item[0])));
  }
}

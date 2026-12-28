// The branch popup (JetBrains' branch widget): search, actions, and branch
// trees, with a branch's own actions in a second card beside it. It only picks:
// the panel that opened it does the work.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, ScrollHandle } from "gpui-base";
import { run, props, closeOverlay, settings, theme } from "herdr";
import { treeRows } from "./git.js";
import { present, requestOf } from "./request.js";

const icon = name => `mods/workspace-chrome/${name}.svg`, own = name => `mods/toolwindow-git/${name}.svg`;
const MAIN_W = 380, FLY_W = 270, GAP = 4, HEAD_H = 45, LIST_MAX = 404;
const heightOf = rows => rows.reduce((n, r) => n + (r.line ? 9 : 27), 0);

export function openPopup(panel, at, cx) {
  // One overlay holds both cards (so the keyboard stays put), and draws its own
  // frames. The actions go left when the window ends too soon on the right.
  const z = settings().zoom || 1, extra = (FLY_W + GAP) * z;
  const left = Boolean(at) && at.x + MAIN_W * z + extra > globalThis.window.viewport_size().width && at.x >= extra;
  present(panel, null, { kind: "popup", frame: "none", width: MAIN_W + GAP + FLY_W, height: HEAD_H + LIST_MAX + 3, ...(at ? { at: left ? { x: at.x - extra, y: at.y } : at } : {}), props: { view: "popup", left } }, cx);
}

export class Popup {
  constructor(id, cx) {
    this.overlay = props().overlay;
    this.request = requestOf(id);
    this.panel = this.request?.panel;
    this.left = Boolean(props().left);
    this.recent = []; this.fly = null; this.at = 0;
    this.closed = new Set(["remote", "tag"]);
    this.scroll = ScrollHandle.new();
    this.search = InputState.new({ placeholder: "Search for branches and actions" });
    this.search.on("change", (_e, cx) => { this.at = 0; this.fly = null; cx.notify(); });
    this.search.on("submit", (_e, cx) => this.enter(cx));
    this.search.focus();
    if (this.panel) cx.spawn(async cx => {
      try { this.recent = await this.panel.recentBranches(); cx.notify(); } catch { /* no reflog yet */ }
    });
  }

  close() { if (this.request) this.request.settled = true; }
  pick(go) { this.request.go = go; this.request.settled = true; closeOverlay(this.overlay); }

  // Every line in order: what's drawn, and what the arrow keys walk.
  rows() {
    const p = this.panel, query = this.search.value().trim().toLowerCase(), rows = [];
    const matches = text => !query || text.toLowerCase().includes(query);
    const act = (id, label, glyph, go, on = true) => { if (matches(label)) rows.push({ id, label, glyph, off: !on || Boolean(p.busy), go: () => this.pick(go) }); };
    const line = id => { if (rows.length && !rows[rows.length - 1].line) rows.push({ line: true, id }); };
    const head = p.current(), op = p.operation;
    if (op) { act("abort", `Abort ${op}…`, icon("x"), cx => p.confirm(`Abort the ${op}? Conflict fixes made so far are lost.`, "Abort", cx => p.act(`Abort ${op}`, [[op, "--abort"]], cx), cx)); line("l0"); }
    act("update", "Update Project (pull)", own("update"), cx => p.pull(cx), Boolean(head?.upstream));
    act("commit", "Commit…", own("commit"), cx => p.goCommit(cx));
    act("push", "Push…", own("push"), cx => p.push(cx), Boolean(head));
    const log = p.dockLabel();
    if (log) act("log", log, icon("git-branch"), () => run("layout.toggle", { id: "git-dock" }));
    line("l1");
    act("branch", "New Branch…", icon("plus"), cx => p.newBranch("HEAD", head?.name ?? "HEAD", cx), p.hasHead);
    act("worktree", "New Worktree…", icon("git-branch"), () => p.newWorktree(), p.hasHead);
    act("revision", "Checkout Tag or Revision…", null, cx => p.checkoutRevision(cx), p.hasHead);
    line("l2");
    const closed = query ? new Set() : this.closed;
    const group = (id, title, all) => {
      const list = all.filter(b => matches(b.name)), isOpen = !closed.has(id);
      if (!list.length) return;
      rows.push({ id: `g-${id}`, label: title, depth: 0, open: isOpen, go: cx => this.toggle(id, cx) });
      if (isOpen) for (const r of treeRows(list, b => b.name, { closed, prefix: id, depth: 1, first: b => p.isStar(b) }).slice(0, 300))
        rows.push(r.dir ? { id: `d-${r.id}`, label: r.name, depth: r.depth, open: r.open, folder: true, go: cx => this.toggle(r.id, cx) }
          : { id: `b-${id}-${r.item.ref}`, label: r.name, depth: r.depth, branch: r.item, go: cx => this.openFly(`b-${id}-${r.item.ref}`, r.item, cx) });
    };
    if (!query) group("recent", "Recent", this.recent.map(n => p.branches.local.find(b => b.name === n)).filter(Boolean));
    group("local", "Local", p.branches.local);
    group("remote", "Remote", p.branches.remote);
    group("tag", "Tags", p.branches.tag);
    if (rows[rows.length - 1]?.line) rows.pop();
    return rows;
  }

  // A branch's actions, in the second card. Choosing the same branch again closes it.
  openFly(row, branch, cx) { this.fly = this.fly?.row === row ? null : { row, branch, at: 0 }; cx.notify(); }
  flyRows() {
    return this.panel.branchMenu(this.fly.branch).map((item, i) => item
      ? { id: `p${i}`, label: item[0], off: item[2] === false || Boolean(this.panel.busy), go: () => this.pick(item[1]) } : { line: true, id: `pl${i}` });
  }

  // The highlighted line: never a divider or a greyed-out action.
  index(rows, at = this.at) {
    let i = Math.min(at, rows.length - 1);
    while (rows[i] && (rows[i].line || rows[i].off)) i++;
    return i;
  }

  toggle(id, cx) { this.closed.has(id) ? this.closed.delete(id) : this.closed.add(id); cx.notify(); }

  enter(cx) {
    if (this.fly) { const rows = this.flyRows(), row = rows[this.index(rows, this.fly.at)]; if (row && !row.off) row.go(cx); return; }
    const rows = this.rows(), row = rows[this.index(rows)];
    // Enter on a search goes to the first real result, past group headings.
    const target = this.search.value().trim() && this.at === 0 ? rows.find(r => !r.line && !r.off && r.open === undefined) : row;
    if (target?.branch) this.at = rows.indexOf(target);
    if (target && !target.line && !target.off) target.go(cx);
  }

  onKey(e, cx) {
    const typing = Boolean(this.search.value()), rows = this.fly ? this.flyRows() : this.rows();
    const at = this.index(rows, this.fly ? this.fly.at : this.at);
    if (e.key === "up" || e.key === "down") {
      const step = e.key === "down" ? 1 : -1;
      let next = at + step;
      while (rows[next] && (rows[next].line || rows[next].off)) next += step;
      if (rows[next]) { if (this.fly) this.fly.at = next; else { this.at = next; this.scroll.scroll_to_item(next); } }
    } else if (this.fly && (e.key === "escape" || e.key === "left")) this.fly = null;
    else if (e.key === "escape") closeOverlay(this.overlay);
    // While searching, left and right move the text cursor.
    else if (e.key === "right" && !this.fly && !typing && (rows[at]?.branch || rows[at]?.open === false)) rows[at].go(cx);
    else if (e.key === "left" && !typing && rows[at]?.open) rows[at].go(cx);
    else return;
    cx.stop_propagation(); cx.notify();
  }

  row(r, on, t, chosen) {
    if (r.line) return div().h(9).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border));
    const b = r.branch, star = b && this.panel.isStar(b);
    const glyph = b ? (star ? own("star") : b.head || b.kind === "tag" ? own("tag") : icon("git-branch")) : r.folder ? icon("folder") : r.glyph;
    const tree = r.depth !== undefined;
    return h_flex().id(r.id).h(27).flex_none().pr(8).pl(8 + (r.depth ?? 0) * 16).gap(7).items_center().rounded(6)
      .when(on, e => e.bg(t.selected))
      .when(!r.off, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { chosen?.(); r.go(cx); }))
      .when(Boolean(r.off), e => e.text_color(t.dim))
      .children(tree ? [div().size(12).flex_none().children(r.open === undefined ? [] : [svg(icon(r.open ? "chevron-down" : "chevron-right")).size(12).text_color(t.muted)])] : [])
      .children(glyph ? [svg(glyph).size(14).flex_none().text_color(star || b?.head ? t.ansi3 : t.muted)] : tree || !chosen ? [] : [div().w(14).flex_none()])
      .child(div().flex_1().min_w(0).truncate().when(Boolean(r.strong || b?.head), e => e.font_semibold()).child(r.label))
      .when(Boolean(b?.upstream), e => e.child(div().flex_none().max_w(130).truncate().text_size(11.5).text_color(t.dim).child(b?.upstream ?? "")))
      .when(Boolean(b), e => e.child(svg(icon("chevron-right")).size(12).flex_none().text_color(t.dim)));
  }

  render() {
    const t = theme(), p = this.panel;
    if (!p) return div().p(12).bg(t.popover).text_color(t.dim).child("Open this from the Git panel");
    const rows = this.rows(), at = this.index(rows), listH = Math.min(LIST_MAX, 12 + (rows.length ? heightOf(rows) : 36));
    const mainH = HEAD_H + listH + 2, fly = this.fly && rows.some(r => r.id === this.fly.row) ? this.flyRows() : null;
    const flyH = fly ? heightOf(fly) + 14 : 0, height = Math.max(mainH, flyH);
    const card = () => v_flex().absolute().rounded(9).overflow_hidden().bg(t.popover).border_1().border_color(t.border)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    // Herdr sizes a popup by its content, so everything states its height.
    const main = card().top(0).left(this.left ? FLY_W + GAP : 0).w(MAIN_W).h(mainH)
      .child(h_flex().h(HEAD_H).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(h_flex().flex_1().h(28).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.input)
          .child(svg(icon("search")).size(13).flex_none().text_color(t.dim))
          .child(Input.new(this.search).h_full().flex_1().text_size(12.5).text_color(t.foreground)))
        .child(div().id("fetch").p(6).rounded(6).tooltip("Fetch all remotes").cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.pick(cx => p.fetch(cx)))
          .child(svg(own("update")).size(14).text_color(t.muted))))
      .child(div().h(listH).flex_none().relative()
        .child(v_flex().id("git-popup-rows").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6)
          .children(rows.map((r, i) => this.row(r, fly ? r.id === this.fly.row : i === at, t, () => { this.at = i; if (!r.branch) this.fly = null; })))
          .when(!rows.length, e => e.child(div().p(8).text_color(t.dim).child("Nothing found"))))
        .child(Scrollbar.vertical("git-popup-rows").absolute().inset_0()));
    const side = () => {
      const y = HEAD_H + 6 + heightOf(rows.slice(0, rows.findIndex(r => r.id === this.fly.row))) - this.scroll.offset().y;
      const on = this.index(fly, this.fly.at);
      return card().top(Math.max(0, Math.min(y, height - flyH))).left(this.left ? 0 : MAIN_W + GAP).w(FLY_W).h(flyH).p(6)
        .children(fly.map((r, i) => this.row(r, i === on, t)));
    };
    // The empty part beside the cards counts as outside: a press there closes.
    return div().id("git-popup").relative().w(MAIN_W + GAP + FLY_W).h(height).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => this.onKey(e, cx)).on_mouse_down("left", () => closeOverlay(this.overlay))
      .child(main).children(fly ? [side()] : []);
  }
}

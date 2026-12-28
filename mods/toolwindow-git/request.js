// Overlays that ask something for a panel: the branch popup and the name dialog.
// They only answer; the panel does the work, because a task started in an
// overlay stops when it closes.
import { openOverlay } from "herdr";

const open = new Map(); // id -> { panel, spec, settled, go }
let last = 0;

export const requestOf = id => open.get(id);

export function present(panel, spec, overlay, cx) {
  const { key, root } = panel, id = String(++last), request = { panel, spec, settled: false, go: null };
  open.set(id, request);
  openOverlay({ mod: "toolwindow-git", ...overlay, props: { ...overlay.props, request: id } });
  cx.spawn(async cx => {
    // Wait on this panel's own clock. Waking from the overlay's promise would run
    // the work as the overlay's, and its closing would cut git off halfway.
    while (!request.settled) await cx.sleep(40);
    open.delete(id);
    if (!request.go) return;
    // The terminal may have moved to another project meanwhile: never act there.
    if (panel.key !== key) {
      for (let i = 0; i < 60 && !panel.root && !panel.error; i++) await cx.sleep(50);
      if (!root || panel.root !== root) { panel.note = { ok: false, text: "The terminal moved to another project, so nothing was done." }; panel.stale = true; cx.notify(); return; }
    }
    request.go(cx);
    panel.stale = true;
    cx.notify();
  });
}

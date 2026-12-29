// Android devices like JetBrains' Device Manager and Running Devices: the virtual
// devices of this computer and phones attached to it, and the screen of a running one.
// adb.js asks adb, sdk.js finds, starts and stops, grpc.js gets an emulator's live screen.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, appHome, props, run, notify, theme, settings, layout, checking, closeOverlay, openOverlay, nextCommand, window as win } from "herdr";
import net from "net";
import * as fs from "fs/promises";
import { Adb, FACTS, parseFacts, fromPicture, keyCode, typeText } from "./adb.js";
import { Touch, Shell, Console, upright } from "./touch.js";
import { findSdk, listAvds, runningEmulators, startAvd, androidOf, apiOf } from "./sdk.js";
import { stream } from "./grpc.js";
import { Menu, openMenu } from "./menu.js";
import { loadFrame, edges } from "./frame.js";

const own = name => `mods/toolwindow-devices/${name}.svg`;
const SPINNER = "mods/workspace-chrome/spinner.svg";
// Each picture gets a file of its own, away from `mods`: Herdr loads whatever is saved
// there once more, and meanwhile an older picture shows, which flickers. Loading takes
// Herdr a moment, and it doesn't say when it's done.
const FOLDER = "data/toolwindow-devices", LOADED = 600;
const message = e => String(e?.message ?? e).split("\n")[0].slice(0, 200);

// Whether the layout shows this mod now: a hidden panel needs no pictures.
function inLayout(node) {
  if (!node || node.hidden) return false;
  if (node.content?.mod === "toolwindow-devices") return true;
  const all = node.children ?? [];
  return (node.type === "stack" ? all.filter((c, i) => c.id === node.active || i === node.active) : all).some(inLayout);
}

export default class Devices extends View {
  close() { this.menu ? this.menu.close() : this.viewing?.stop(); }
  init(_p, cx) {
    const p = props();
    if (p?.view === "menu") { this.menu = new Menu(p.request, cx); return; }
    this.mark = p?.overlay ? "o" : "s"; this.layers = []; // { file, at }: the newest pictures, oldest first
    this.sdk = undefined; this.avds = []; this.devices = []; this.emulators = []; this.facts = new Map();
    this.frames = new Map(); this.jobs = new Map(); this.closed = new Set(); this.selected = null; this.down = true; this.typed = "";
    this.split = Number(localStorage.getItem("split")) || null; this.high = {}; // the list's height, once dragged
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.io = { home: home().replace(/\\/g, "/"), platform: win()?.platform ?? "windows", exec, readFile: p => fs.readFile(p, "utf8"), readdir: p => fs.readdir(p), exists: p => fs.exists(p) };
    this.adb = new Adb({ connect: (h, p) => net.connect(h, p), start: () => exec(this.sdk.adb, ["start-server"], { timeout: 30000 }) });
    this.ready = fs.mkdir(`${appHome()}/${FOLDER}`, { recursive: true }).then(() => this.sweep()).catch(() => {});
    cx.spawn(async cx => {
      this.sdk = await findSdk(this.io).catch(() => null); this.stale = true;
      if (!this.sdk) return;
      this.avds = await listAvds(this.io); this.stale = true;
      // One open question to adb that is answered whenever a device comes or goes.
      for (;;) {
        const asked = Date.now();
        try { await this.adb.track(list => { this.devices = list; this.error = null; this.look = true; this.stale = true; }, () => false); } catch (e) {
          // Herdr gives up reading after 30 seconds in which no device came or went: ask again.
          if (/timed out/i.test(message(e)) && Date.now() - asked > 5000) continue;
          this.error = message(e);
        }
        this.devices = []; this.stale = true;
        await cx.sleep(5000);
      }
    });
    cx.spawn(async cx => { for (;;) { const c = await nextCommand(); if (c === "focus") { this.handle.focus(); cx.notify(); } else if (c === "wipe") this.wipe(cx); } });
    cx.timer.every(250, cx => { this.tick(cx); if (this.stale) { this.stale = false; cx.notify(); } });
  }

  // ---- what there is

  tick(cx) {
    const shown = win()?.visible !== false && (Boolean(props()?.overlay) || inLayout(layout())), now = Date.now();
    if (shown && !this.wasShown && this.sdk) cx.spawn(async () => { this.avds = await listAvds(this.io); this.look = true; this.stale = true; });
    this.wasShown = shown;
    for (const [id, job] of this.jobs) if (job.error ? now - job.since > 15000 : now - job.since > 120000) { this.jobs.delete(id); this.stale = true; }
    if (this.sdk && !this.asking && (shown || this.look) && (this.look || ((this.jobs.size || this.devices.some(d => d.state === "device" && !this.facts.get(d.serial)?.booted) || this.devices.some(d => d.state !== "device" && d.port)) && now - (this.asked ?? 0) > 1500))) {
      this.look = false; this.asking = true; this.asked = now;
      cx.spawn(async () => { try { await this.ask(); } finally { this.asking = false; } });
    }
    this.follow(cx, shown);
  }
  async ask() {
    const before = JSON.stringify([this.emulators, [...this.facts]]);
    this.emulators = await runningEmulators(this.io);
    const known = new Set(this.devices.filter(d => d.state === "device").map(d => d.serial));
    for (const s of [...this.facts.keys()]) if (!known.has(s)) this.facts.delete(s);
    // A hidden screen is hidden until its device goes: the next one there shows.
    for (const s of [...this.closed]) if (!this.devices.some(d => d.serial === s)) this.closed.delete(s);
    await Promise.all([...known].filter(s => !this.facts.get(s)?.booted).map(async s => { try { this.facts.set(s, parseFacts(await this.adb.shell(s, FACTS))); } catch {} }));
    for (const [id, job] of this.jobs) {
      const row = this.rows().find(r => r.avd?.id === id);
      if (job.kind === "start" && row?.dev && !job.error) { this.jobs.delete(id); if (!this.userPicked || this.userPicked < job.since) this.selected = row.dev.serial; this.stale = true; }
      if (job.kind === "stop" && !row?.dev) { this.jobs.delete(id); this.stale = true; }
    }
    if (JSON.stringify([this.emulators, [...this.facts]]) !== before) this.stale = true;
  }
  emulatorOf(d) { return d?.port ? this.emulators.findLast(e => e.port === d.port) ?? null : null; }
  // Virtual devices first, running or not, then what else adb knows.
  starting() { return [...this.jobs.values()].some(j => j.kind === "start" && !j.error); }
  rows() {
    const left = new Set(this.devices), rows = this.avds.map(avd => {
      // Only the emulator itself: the same one reached over the network can't be stopped from here.
      const dev = this.devices.find(d => d.port && (this.emulatorOf(d)?.id ?? this.facts.get(d.serial)?.avd) === avd.id) ?? null;
      left.delete(dev);
      return this.row(avd.id, avd, dev);
    });
    // One that was just started is seen before it tells which one it is: its own row says enough.
    for (const d of left) if (!(d.port && d.state !== "device" && !this.emulatorOf(d) && this.starting())) rows.push(this.row(d.serial, null, d));
    return this.down ? rows : rows.reverse();
  }
  row(key, avd, dev) {
    const facts = dev && this.facts.get(dev.serial), job = this.jobs.get(avd?.id ?? key), api = facts?.sdk ? facts.sdk + (Number(facts.sdk) >= 36 ? `.${Number(facts.minor) || 0}` : "") : apiOf(avd?.api);
    const what = [androidOf(facts?.sdk ?? avd?.api, facts?.release), facts?.abi ?? avd?.abi].filter(Boolean).join(" | ");
    const state = job?.error ? "failed" : job?.kind === "stop" ? "stopping" : !dev ? job ? "starting" : "stopped" : dev.state === "device" ? facts && !facts.booted ? "booting" : "running" : dev.port ? "booting" : dev.state;
    const says = { failed: job?.error, stopping: "Stopping", starting: "Starting", booting: "Booting", unauthorized: "Not allowed yet: unlock the phone and allow USB debugging", authorizing: "Waiting for permission", offline: "Offline: reconnect it", connecting: "Connecting", "no permissions": "This computer may not use it (USB permissions)" }[state];
    return { key, avd, dev, facts, state, api, name: avd?.name ?? (facts?.model || dev.model || dev.serial), virtual: Boolean(avd || dev?.port), sub: says ?? (what || (["running", "stopped"].includes(state) ? dev?.serial ?? "" : state)), odd: !["running", "stopped"].includes(state), wait: ["starting", "booting", "stopping", "authorizing", "connecting"].includes(state) };
  }
  // Devices with a screen to show.
  screens() { return this.rows().filter(r => r.dev && !this.closed.has(r.dev.serial) && (r.dev.state === "device" || this.emulatorOf(r.dev)?.grpc)); }
  current() { const all = this.screens(); return all.find(r => r.dev.serial === this.selected) ?? all[0] ?? null; }

  // ---- the screen

  follow(cx, shown) {
    const row = shown ? this.current() : null, serial = row?.dev.serial ?? null;
    if ((this.viewing?.serial ?? null) === serial) return;
    // Back from behind another window: the last picture stays until the next one is there.
    const was = this.viewing?.serial ?? this.last; this.viewing?.stop(); this.viewing = null; this.trouble = null; this.stale = true;
    if (!serial && !shown && was) {
      const last = this.last = was, at = this.left = {};
      cx.timer.after(60000, cx => { if (this.left === at && !this.viewing && this.last === last) { this.last = null; this.clear(cx); } });
      return;
    }
    this.left = this.last = null;
    if (serial !== was) this.clear(cx);
    if (!serial) return;
    const port = Number(/^emulator-(\d+)$/.exec(serial)?.[1]) || null;
    const v = this.viewing = { serial, over: false, socket: null, frames: 0, stop() { this.over = true; this.touch?.close(); this.again(); }, again() { try { this.socket?.close(); } catch {} } };
    v.touch = new Touch(this.hands(serial, port), e => { this.trouble = message(e); this.stale = true; });
    cx.spawn(async cx => {
      let refused = 0, waited = 0, framed = false;
      while (!v.over) {
        const emulator = this.emulatorOf({ port });
        // What it says about itself comes a moment later: the live way is worth that.
        if (port && !emulator && waited < 12) { waited++; await cx.sleep(150); continue; }
        if (!framed) { framed = true; await this.frame(this.current()?.avd); if (v.over) return; }
        try {
          if (emulator?.grpc && refused < 3) {
            const [width, height] = v.asked = this.pixels();
            await stream({ connect: async (h, p) => v.socket = await net.connect(h, p), port: emulator.grpc, token: emulator.token, width, height, stopped: () => v.over || v.asked === null, on: async p => { refused = 0; await this.put(v, p, cx); await cx.sleep(win()?.active === false ? 150 : 15); } });
          } else await this.put(v, await this.adb.picture(serial), cx), await cx.sleep(win()?.active === false ? 3000 : 100);
        } catch (e) {
          if (v.over) return;
          if (v.asked === null) continue; // another size was wanted
          refused++; this.trouble = message(e); this.stale = true;
          await cx.sleep(1500);
        }
      }
    });
  }
  // The phone to draw around a virtual device's screen: null when there's none for it.
  async frame(avd) {
    if (!avd?.skin || this.frames.has(avd.skin)) return;
    await this.ready;
    const dir = /^(\/|[A-Za-z]:)/.test(avd.skin) ? avd.skin : `${this.sdk.root}/${avd.skin}`;
    this.frames.set(avd.skin, await loadFrame(fs, dir, avd.size, appHome(), FOLDER)); this.stale = true;
  }
  // How far the phone reaches past its screen, as parts of the screen's size.
  around(turn, wide) { const f = this.frames.get(this.current()?.avd?.skin); if (f) return { ...edges(f, turn), file: f.files[turn] }; const x = wide > 1 ? 0.045 / wide : 0.045, y = wide > 1 ? 0.045 : 0.045 * wide; return { left: x, right: x, top: y, bottom: y }; }
  // The size the picture is drawn at, in real pixels: more would only be slower. Herdr tells
  // sizes in points, and a Mac's screen has two pixels for each.
  pixels() { const { width = 480, height = 1000 } = this.room ?? {}, mac = this.io?.platform === "macos", dots = mac ? 2 : 1, k = Math.min(dots, (mac ? 1600 : 1100) / Math.max(width, height)); const p = this.picture ?? { width: this.current()?.avd?.size[0] ?? 9, height: this.current()?.avd?.size[1] ?? 20 }, a = this.around(p.rotation ?? 0, p.width / p.height); return [Math.max(200, Math.round((width - 20) * k / (1 + a.left + a.right))), Math.max(200, Math.round((height - 20) * k / (1 + a.top + a.bottom)))]; }
  resized(cx) {
    const at = this.sized = {};
    cx.timer.after(500, () => {
      const v = this.viewing, now = this.pixels();
      if (this.sized !== at || !v?.asked || now.every((n, i) => Math.abs(n - v.asked[i]) < n * 0.12)) return;
      v.asked = null; v.again();
    });
  }
  hands(serial, port) {
    const shell = new Shell(() => this.adb.open_shell(serial));
    if (!port) return shell;
    const hands = new Console(() => net.connect("127.0.0.1", port), null, shell, p => upright(p, this.picture?.rotation ?? 0, this.size()));
    const send = hands.send.bind(hands);
    hands.send = async (...a) => { if (!hands.talk.socket) hands.token = (await fs.readFile(`${this.io.home}/.emulator_console_auth_token`, "utf8").catch(() => "")).trim(); return send(...a); };
    return hands;
  }
  // What was on a phone's screen doesn't stay on disk.
  async drop(files) { for (const f of files) await fs.unlink(`${appHome()}/${f}`).catch(() => {}); }
  clear(cx) { const old = this.layers; this.layers = []; this.picture = null; this.stale = true; if (old.length) cx.timer.after(500, cx => { cx.spawn(async () => { await this.drop(old.map(l => l.file)); }); }); }
  // Left over from before a reload or a restart.
  async sweep() {
    const all = await fs.readdir(`${appHome()}/${FOLDER}`).catch(() => []), ours = new RegExp(`^${this.mark}[\\d-].*\\.png$`);
    await this.drop(all.filter(n => ours.test(n)).map(n => `${FOLDER}/${n}`).filter(f => !this.layers.some(l => l.file === f)));
  }
  async put(v, { png, width, height, rotation = 0 }, cx) {
    await this.ready;
    if (v.over) return;
    const file = `${FOLDER}/${this.mark}-${Date.now().toString(36)}-${++v.frames}.png`;
    await fs.writeFile(`${appHome()}/${file}`, png);
    if (v.over) { await this.drop([file]); return; }
    // The pictures before stay below, down to one that has surely loaded: nothing blinks.
    const now = Date.now(), old = this.layers.splice(0, Math.max(0, this.layers.findLastIndex(l => now - l.at > LOADED)));
    this.layers.push({ file, at: now });
    this.picture = { width, height, rotation }; this.trouble = null;
    cx.notify();
    if (old.length) cx.timer.after(500, cx => { cx.spawn(async () => { await this.drop(old.map(l => l.file)); }); });
  }

  // ---- doing things

  send(command) { this.viewing?.touch.run(command); }
  key(code) { this.send(`input keyevent ${code}`); }
  // The device's size when it's held upright.
  size() { const f = this.current(); return f?.facts?.size ?? f?.avd?.size ?? [this.picture.width, this.picture.height]; }
  spot(e) { const b = e.bounds?.size ?? e.bounds, p = e.local_position; return p && b?.width ? { x: p.x / b.width, y: p.y / b.height } : null; }
  point(spot) { return fromPicture(spot, this.picture, this.size()); }
  press(e) { this.rest(); const s = this.picture && this.spot(e); this.finger = Boolean(s); if (s) this.viewing?.touch.down(...this.point(s)); }
  drag(e) {
    if (!this.finger || !this.picture) return;
    if (e.pressed_button !== "left") { this.lift(e); return; }
    const s = this.spot(e); if (s) this.viewing?.touch.move(...this.point(s));
  }
  lift(e) {
    if (!this.finger) return;
    this.finger = false;
    const t = this.viewing?.touch, s = this.picture && this.spot(e);
    if (t?.at) t.up(...(s ? this.point(s) : t.at));
  }
  // The wheel is a finger that drags the page along and lets go when the wheel rests.
  wheel(e, cx) {
    const s = this.picture && this.spot(e), t = this.viewing?.touch;
    if (!s || !t || this.finger) return;
    const by = e.delta_lines ? e.delta_lines.y * 0.05 : e.delta.y / 700;
    if (!by) return;
    let r = this.roll;
    // At the edge the finger is lifted and put down again further back.
    if (r && (r.y + by < 0.12 || r.y + by > 0.88)) { this.rest(); r = null; }
    if (!r) { r = this.roll = { x: Math.max(0.05, Math.min(0.95, s.x)), y: by > 0 ? Math.min(0.5, Math.max(0.2, s.y)) : Math.max(0.5, Math.min(0.8, s.y)) }; t.down(...this.point(r)); }
    // In small steps: one jump would count as a fling.
    const from = r.y; r.y = Math.max(0.1, Math.min(0.9, r.y + by)); r.last = Date.now();
    r.steps = [...(r.steps ?? []), ...[1, 2, 3, 4].map(i => from + (r.y - from) * i / 4)];
    if (r.going) return;
    r.going = true;
    cx.spawn(async cx => {
      while (this.roll === r) {
        const y = r.steps.shift();
        if (y !== undefined) t.move(...this.point({ x: r.x, y })); else if (Date.now() - r.last > 140) { this.rest(); return; }
        await cx.sleep(12);
      }
    });
  }
  rest() { if (!this.roll) return; this.roll = null; const t = this.viewing?.touch; if (t?.at) t.up(...t.at); }
  type(e, cx) {
    const m = e.modifiers;
    if (!this.viewing || m.control || m.alt || m.platform) return;
    const flush = () => { const s = this.typed; this.typed = ""; if (s) this.send(typeText(s)); }, code = keyCode(e.key);
    if (code !== null && e.key !== "space") { flush(); this.key(code); } else {
      const c = e.key_char ?? (e.key === "space" ? " " : "");
      if (!/^[\x20-\x7e]$/.test(c)) return;
      this.typed += c;
      if (this.typed.length === 1) cx.timer.after(150, flush);
    }
    cx.stop_propagation();
  }

  start(avd, options, cx) {
    this.jobs.set(avd.id, { kind: "start", since: Date.now() }); this.closed.clear(); this.stale = true;
    cx.spawn(async () => { try { await startAvd(this.io, this.sdk, avd.id, options); } catch (e) { this.jobs.set(avd.id, { kind: "start", since: Date.now(), error: message(e) }); this.stale = true; } });
  }
  // Asks first. The answer comes back as this mod's "wipe" command, to every copy: only the one that asked acts.
  askWipe(avd) {
    this.wiping = { avd, since: Date.now() };
    openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 190, props: { title: `Wipe ${avd.name}?`, detail: "Erases every app, account, file and setting on this virtual device, then starts it like new. This can't be undone.", command: { name: "toolwindow-devices.wipe" } } });
  }
  wipe(cx) {
    const asked = this.wiping; this.wiping = null;
    if (!asked || Date.now() - asked.since > 300000) return;
    const row = this.rows().find(r => r.avd?.id === asked.avd.id);
    if (row && !row.dev && !row.wait) this.start(row.avd, { wipe: true }, cx);
    else notify({ title: "Not wiped", body: `${asked.avd.name} is ${row ? "running: stop it first" : "gone"}.`, level: "error" });
  }
  stop(row, cx) {
    const id = row.avd?.id ?? row.key;
    this.jobs.set(id, { kind: "stop", since: Date.now() }); this.stale = true;
    cx.spawn(async () => { const r = await exec(this.sdk.adb, ["-s", row.dev.serial, "emu", "kill"]).catch(e => ({ code: 1, stderr: message(e), stdout: "" })); if (r.code !== 0) { this.jobs.set(id, { kind: "stop", since: Date.now(), error: `Couldn't stop it: ${(r.stderr || r.stdout).trim()}` }); this.stale = true; } });
  }
  rotate(cx) { const { serial } = this.viewing; cx.spawn(async () => { const r = await exec(this.sdk.adb, ["-s", serial, "emu", "rotate"]).catch(e => ({ code: 1, stderr: message(e) })); if (r.code !== 0) { this.trouble = r.stderr.trim(); this.stale = true; } }); }
  screenshot(serial, cx) {
    if (this.saving) return;
    this.saving = true; this.stale = true;
    cx.spawn(async () => {
      try {
        const { png } = await this.adb.picture(serial), d = new Date(), two = n => String(n).padStart(2, "0"), dir = `${appHome()}/data/devices`;
        const name = `Screenshot_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.png`;
        await fs.mkdir(dir, { recursive: true }); await fs.writeFile(`${dir}/${name}`, png);
        // Herdr only lets mods write in its own folder.
        const r = this.io.platform === "windows"
          ? await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; $d=[Environment]::GetFolderPath('MyPictures'); Move-Item -LiteralPath '${`${dir}/${name}`.replace(/'/g, "''")}' -Destination $d; Join-Path $d '${name}'`])
          : await exec("sh", ["-c", 'mkdir -p "$HOME/Pictures" && mv -- "$1" "$HOME/Pictures/" && echo "$HOME/Pictures/$2"', "sh", `${dir}/${name}`, name]);
        notify({ title: "Screenshot saved", body: r.code === 0 ? r.stdout.trim() : `${dir}/${name}`, level: "info" });
      } catch (e) { notify({ title: "No screenshot", body: message(e), level: "error" }); } finally { this.saving = false; this.stale = true; }
    });
  }
  pick(row) { if (!row.dev) return; this.closed.delete(row.dev.serial); this.selected = row.dev.serial; this.userPicked = Date.now(); this.stale = true; }

  rowMenu(row, e, cx) {
    const { avd, dev } = row, up = Boolean(dev), ready = dev?.state === "device", canStart = !up && !row.wait;
    openMenu([
      ...(avd ? [["Start", cx => this.start(avd, {}, cx), canStart], ["Start in Its Own Window", cx => this.start(avd, { own: true }, cx), canStart], ["Cold Boot", cx => this.start(avd, { cold: true }, cx), canStart], ["Wipe Data…", () => this.askWipe(avd), canStart]] : []),
      ...(row.virtual ? [["Stop", cx => this.stop(row, cx), up], null] : []),
      ["Show Screen", () => this.pick(row), ready || Boolean(this.emulatorOf(dev)?.grpc)],
      ["Take Screenshot", cx => this.screenshot(dev.serial, cx), ready],
      ["Open Shell in a New Tab", () => run("terminal.open", { argv: [this.sdk.adb, "-s", dev.serial, "shell"], place: "tab" }), ready],
      ...(dev?.wifi ? [["Disconnect", cx => cx.spawn(async () => { await exec(this.sdk.adb, ["disconnect", dev.serial]); }), true]] : []),
      ...(avd && this.io.platform === "macos" ? [null, ["Show in Finder", cx => cx.spawn(async () => { await exec("open", ["-R", avd.path]).catch(() => {}); })]] : []),
      ...(avd && this.io.platform === "windows" ? [null, ["Show on Disk", cx => cx.spawn(async () => { await exec("explorer.exe", [avd.path.replace(/\//g, "\\")]).catch(() => {}); })]] : []),
    ], e.position ?? globalThis.window.mouse_position(), cx); // a click doesn't say where it was
  }

  // ---- drawing

  tool(id, icon, tip, on, go, t) {
    return div().id(id).p(5).flex_none().rounded(5).tooltip(tip).accessibility_label(tip).when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((ev, cx) => { go(cx, ev); cx.notify(); }))
      .child(svg(own(icon)).size(15).text_color(on ? t.muted : t.border));
  }
  manager(t) {
    const rows = this.rows(), now = this.current()?.dev.serial, API = 44, TYPE = 58, ACT = 54;
    const line = r => h_flex().id(`dev-${r.key}`).w_full().min_h(43).flex_none().pl(6).items_center().when(Boolean(r.dev) && r.dev.serial === now, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.pick(r); cx.notify(); }).on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.rowMenu(r, e, cx); })
      .child(div().w(18).flex_none().children(r.wait ? [svg(SPINNER).size(12).text_color(t.muted).spin(900)] : []))
      .child(div().relative().w(24).flex_none().child(svg(own(r.virtual ? "virtual" : "phone")).size(16).text_color(t.ansi5)).children(r.dev?.state === "device" ? [div().absolute().right(5).bottom(0).size(5).rounded(3).bg(t.ansi2)] : []))
      .child(v_flex().id(`name-${r.key}`).tooltip(r.sub ? `${r.name}: ${r.sub}` : r.name).flex_1().min_w(0).py(5).child(div().truncate().child(r.name)).children(r.sub ? [div().text_size(11).when(r.state === "failed" || r.state === "unauthorized", e => e.whitespace_normal()).when(r.state !== "failed" && r.state !== "unauthorized", e => e.truncate()).text_color(r.state === "failed" ? t.ansi1 : r.state === "unauthorized" ? t.ansi3 : t.dim).child(r.sub)] : []))
      .child(div().w(API).flex_none().pl(6).child(r.api)).child(div().w(TYPE).flex_none().child(r.virtual ? "Virtual" : r.dev?.wifi ? "Wi-Fi" : "Physical"))
      .child(h_flex().w(ACT).flex_none().gap(4).justify_end().pr(6).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .children(!r.virtual ? [] : r.dev || r.state === "stopping" ? [this.tool(`stop-${r.key}`, "stop", "Stop", Boolean(r.dev) && r.state !== "stopping", cx => { cx.stop_propagation(); this.stop(r, cx); }, t)] : [this.tool(`start-${r.key}`, "play", "Start", !r.wait, cx => { cx.stop_propagation(); this.start(r.avd, {}, cx); }, t)])
        .child(this.tool(`more-${r.key}`, "more", "More", true, (cx, e) => { cx.stop_propagation(); this.rowMenu(r, e, cx); }, t)));
    const empty = this.sdk === undefined ? "Looking for the Android SDK…" : this.sdk === null ? "No Android SDK was found. Install it with Android Studio, or set ANDROID_HOME and restart Herdr." : this.error ? `adb doesn't answer: ${this.error}` : "No devices. Make a virtual one in Android Studio's Device Manager, or attach a phone with USB debugging on.";
    const h = this.listHeight();
    return v_flex().id("dev-manager").flex_none().min_h(0).when(h === null, e => e.max_h("42%")).when(h !== null, e => e.h(h)).on_size_change(s => { this.high.list = s.height / (settings().zoom || 1); })
      .child(h_flex().h(36).flex_none().px(12).items_center().font_medium().child(div().flex_1().child("Device Manager")).child(this.tool("dev-refresh", "refresh", "Refresh", Boolean(this.sdk), cx => cx.spawn(async () => { this.avds = await listAvds(this.io); this.facts.clear(); this.look = true; this.stale = true; }), t)))
      .child(h_flex().h(26).flex_none().pl(6).items_center().border_t(1).border_b(1).border_color(t.border).text_color(t.muted)
        .child(h_flex().id("dev-sort").flex_1().gap(5).pl(20).items_center().cursor_pointer().on_click((_e, cx) => { this.down = !this.down; cx.notify(); }).child(svg(own(this.down ? "up" : "down")).size(11).text_color(t.muted)).child("Name"))
        .child(div().w(API).flex_none().pl(6).child("API")).child(div().w(TYPE + ACT).flex_none().child("Type")))
      .child(rows.length ? v_flex().id("dev-rows").min_h(0).overflow_y_scroll().children(rows.map(line)).children(this.error ? [div().p(10).text_color(t.ansi1).child(empty)] : []) : div().p(12).text_color(t.dim).whitespace_normal().child(empty));
  }

  // Room for one device above, and for the buttons and a small screen below.
  listHeight() { return this.split === null ? null : Math.round(Math.max(106, Math.min(this.split, (this.high.all ?? Infinity) - 260))); }
  gripMove(y) { this.split = this.grip.from + (y - this.grip.y) / (settings().zoom || 1); this.split = this.listHeight(); }
  gripEnd() { this.grip = null; if (this.split === null) localStorage.removeItem("split"); else localStorage.setItem("split", String(this.split)); }
  // Over the line between the list and the screen. Double-click goes back to the usual height.
  divider(t) {
    return v_flex().id("dev-grip").absolute().top(-4).left(0).w_full().h(7).justify_center().cursor_row_resize().hover(s => s.bg(t.accent + "55"))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count === 2) { this.split = null; this.gripEnd(); } else this.grip = { y: e.position.y, from: this.high.list ?? 106 };
        cx.notify();
      }).children(this.grip ? [div().w_full().h(2).bg(t.accent)] : []);
  }

  running(t) {
    const all = this.screens(), row = this.current(), on = Boolean(row), ready = row?.dev.state === "device", bar = () => div().w(1).h(18).mx(3).flex_none().bg(t.border);
    const tab = r => { const lit = r === row || r.dev.serial === row?.dev.serial; return h_flex().id(`scr-${r.dev.serial}`).h(26).px(8).gap(6).flex_none().items_center().rounded(5).border(1).border_color(lit ? t.accent : "#00000000").when(lit, e => e.bg(t.accent + "33")).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click((_e, cx) => { this.pick(r); cx.notify(); }).child(svg(own(r.virtual ? "virtual" : "phone")).size(14).text_color(t.ansi5)).child(div().max_w(170).truncate().child(`${r.name}${r.api ? ` API ${r.api}` : ""}`))
      .child(div().id(`scrx-${r.dev.serial}`).rounded(4).tooltip("Hide this screen").hover(s => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.closed.add(r.dev.serial); cx.notify(); }).child(svg("mods/workspace-chrome/x.svg").size(12).text_color(t.dim))); };
    const press = (id, icon, tip, code) => this.tool(id, icon, tip, ready, () => this.key(code), t);
    return v_flex().relative().flex_1().min_h(0).border_t(1).border_color(t.border)
      .child(h_flex().h(38).flex_none().px(6).gap(4).items_center().child(h_flex().id("scr-tabs").flex_1().min_w(0).gap(4).overflow_x_scroll().children(all.length ? all.map(tab) : [div().px(6).font_medium().child("Running Devices")])).child(this.tool("dev-hide", "hide", "Hide", true, () => run("layout.hide", { id: "panel" }), t)))
      .children(!on ? [] : [h_flex().flex_none().px(6).py(4).gap(2).items_center().flex_wrap().border_t(1).border_b(1).border_color(t.border)
        .child(press("k-power", "power", "Power", 26)).child(press("k-up", "louder", "Volume Up", 24)).child(press("k-down", "quieter", "Volume Down", 25))
        .children(row.dev.port ? [bar(), this.tool("k-rotate", "rotate", "Rotate", ready, cx => this.rotate(cx), t)] : [])
        .child(bar()).child(press("k-back", "back", "Back", 4)).child(press("k-home", "home", "Home", 3)).child(press("k-over", "overview", "Overview", 187))
        .child(bar()).child(this.tool("k-shot", "camera", "Take Screenshot (saved in Pictures)", ready && !this.saving, cx => this.screenshot(row.dev.serial, cx), t)).child(this.tool("k-more", "more", "More", true, (cx, e) => this.rowMenu(row, e, cx), t))])
      .child(this.screen(row, t)).child(this.divider(t));
  }
  screen(row, t) {
    const p = this.picture, z = settings().zoom || 1, room = this.room ? { w: this.room.width / z - 16, h: this.room.height / z - 16 } : null;
    const a = p ? this.around(p.rotation, p.width / p.height) : { left: 0, right: 0, top: 0, bottom: 0 };
    const k = p && room ? Math.min(room.w / p.width / (1 + a.left + a.right), room.h / p.height / (1 + a.top + a.bottom)) : 0, w = Math.floor((p?.width ?? 0) * k), h = Math.floor((p?.height ?? 0) * k), round = Math.max(6, Math.min(w, h) * (a.file ? 0.08 : 0.09));
    const rim = a.left * w, edge = e => e.absolute().top(-a.top * h).left(-a.left * w).w(w * (1 + a.left + a.right)).h(h * (1 + a.top + a.bottom));
    const says = !row ? this.sdk ? this.rows().some(r => r.dev?.state === "unauthorized") ? "Unlock the phone and allow USB debugging to see its screen." : this.starting() ? "Starting…" : this.rows().some(r => r.dev) ? "Click a running device above to show its screen." : "No device is running. Start one above, or attach a phone." : "" : this.trouble && !p ? `No picture: ${this.trouble}` : !p ? "Connecting…" : null;
    const layer = f => image(f).absolute().top(0).left(0).size_full().rounded(round);
    return div().id("scr-room").flex_1().min_h(0).w_full().relative().flex().items_center().justify_center().on_size_change((size, cx) => { this.room = size; this.resized(cx); cx.notify(); })
      .child(div().id("scr").relative().flex_none().w(Math.max(1, w)).h(Math.max(1, h)).mt((a.top - a.bottom) * h).ml((a.left - a.right) * w).when(w > 0, e => e.rounded(round))
        .track_focus(this.handle).on_key_down((e, cx) => this.type(e, cx))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.handle.focus(); this.press(e); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (this.picture) this.key(4); })
        .on_window_mouse_move(e => this.drag(e)).on_window_mouse_up("left", e => this.lift(e)).on_scroll_wheel((e, cx) => { cx.stop_propagation(); this.wheel(e, cx); })
        .children(row ? [...(a.file ? [] : [edge(div()).rounded(round + rim).bg("#000000").border(2).border_color("#6f7278")]), div().absolute().top(0).left(0).size_full().rounded(round).overflow_hidden().children(this.layers.map(l => layer(l.file))), ...(a.file ? [edge(image(a.file))] : [])] : []))
      .children(says ? [div().absolute().top(0).left(0).size_full().bg(t.background).p(16).text_color(t.dim).whitespace_normal().child(says)] : [])
      .children(p && this.trouble ? [div().absolute().bottom(4).left(8).right(8).p(6).rounded(5).bg(t.popover).text_size(11).text_color(t.ansi1).truncate().child(this.trouble)] : []);
  }

  render() {
    if (this.menu) return this.menu.render();
    const t = theme();
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.8).id("devices")
      .on_size_change((s, cx) => { this.high.all = s.height / (settings().zoom || 1); if (this.split !== null) cx.notify(); })
      .when(Boolean(this.grip), e => e.cursor_row_resize()
        .on_window_mouse_move((e, cx) => {
          if (!this.grip) return;
          if (e.pressed_button === "left") this.gripMove(e.position.y); else this.gripEnd(); // released outside the window
          cx.notify();
        })
        .on_window_mouse_up("left", (_e, cx) => { if (this.grip) { this.gripEnd(); cx.notify(); } }))
      .child(this.manager(t)).child(this.running(t));
  }
}

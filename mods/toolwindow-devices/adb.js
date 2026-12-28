// Talks to adb's own server (port 5037), so nothing has to be started for each question.
// `io` is { connect, start }, so this runs without Herdr too.
const PORT = 5037;
const hex = n => n.toString(16).padStart(4, "0");
const text = b => { try { return new TextDecoder().decode(b); } catch { let s = ""; for (const c of b) s += String.fromCharCode(c); return s; } };

function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

class Line {
  constructor(socket) { this.socket = socket; this.rest = new Uint8Array(0); }
  async exactly(n) {
    const parts = [this.rest]; let size = this.rest.length;
    while (size < n) { const b = await this.socket.read(65536); if (!b) throw new Error("adb closed the connection"); parts.push(b); size += b.length; }
    const all = join(parts);
    this.rest = all.slice(n);
    return all.slice(0, n);
  }
  async block() { return text(await this.exactly(parseInt(text(await this.exactly(4)), 16))); }
  async ask(service) {
    await this.socket.write(hex(service.length) + service);
    if (text(await this.exactly(4)) !== "OKAY") throw new Error((await this.block()).trim());
  }
  async all() {
    const parts = [this.rest];
    for (;;) { const b = await this.socket.read(65536); if (!b) return join(parts); parts.push(b); }
  }
  close() { this.socket.close(); }
}

export class Adb {
  constructor(io) { this.io = io; }
  async open(start = false) {
    try { return new Line(await this.io.connect("127.0.0.1", PORT)); } catch (e) {
      if (!start) throw e;
      await this.io.start();
      return new Line(await this.io.connect("127.0.0.1", PORT));
    }
  }
  // Calls on(devices) now and whenever a device comes, goes or changes.
  async track(on, stopped) {
    const line = await this.open(true);
    try {
      await line.ask("host:track-devices-l");
      for (;;) { const list = parseDevices(await line.block()); if (stopped()) return; on(list); }
    } finally { line.close(); }
  }
  async run(serial, service) {
    const line = await this.open();
    try { await line.ask(`host:transport:${serial}`); await line.ask(service); return await line.all(); } finally { line.close(); }
  }
  // A shell that stays open, for Shell in touch.js.
  async open_shell(serial) {
    const line = await this.open();
    try { await line.ask(`host:transport:${serial}`); await line.ask("exec:sh"); } catch (e) { line.close(); throw e; }
    return line.socket;
  }
  async shell(serial, command) { return text(await this.run(serial, `shell:${command}`)); }
  async picture(serial) {
    const b = await this.run(serial, "exec:screencap -p");
    // Some phones print a warning first.
    let at = 0; while (at < 4096 && at < b.length && !(b[at] === 137 && b[at + 1] === 80 && b[at + 2] === 78 && b[at + 3] === 71)) at++;
    if (b[at] !== 137) throw new Error(text(b.slice(0, 200)).trim() || "The device sent no picture");
    const png = at ? b.slice(at) : b, n = i => png[i] * 16777216 + png[i + 1] * 65536 + png[i + 2] * 256 + png[i + 3];
    return { png, width: n(16), height: n(20) };
  }
}

// "serial  state  product:… model:… transport_id:…"
export function parseDevices(out) {
  return out.split("\n").map(l => /^(\S+|.+?)\s+(device|offline|unauthorized|authorizing|connecting|recovery|sideload|bootloader|rescue|host|no permissions[^[]*(?:\[[^\]]*\])?)(?:\s+(.*))?$/.exec(l.trim())).filter(Boolean).map(([, serial, state, more = ""]) => {
    const facts = Object.fromEntries([...more.matchAll(/(\w+):(\S+)/g)].map(m => [m[1], m[2]])), emulator = /^emulator-(\d+)$/.exec(serial);
    return { serial, state: state.startsWith("no permissions") ? "no permissions" : state, model: facts.model?.replace(/_/g, " ") ?? null, port: emulator ? Number(emulator[1]) : null, wifi: !emulator && /:\d+$|\._tcp/.test(serial) };
  });
}

const PROPS = ["ro.build.version.sdk", "ro.build.version.release", "ro.product.cpu.abi", "sys.boot_completed", "ro.product.manufacturer", "ro.product.model", "ro.boot.qemu.avd_name", "ro.build.version.sdk_minor"];
export const FACTS = `${PROPS.map(p => `getprop ${p}`).join(";")};wm size`;
export function parseFacts(out) {
  const [sdk, release, abi, booted, maker, model, avd, minor, ...rest] = out.replace(/\r/g, "").split("\n").map(s => s.trim()), size = rest.join("\n"), m = /Override size: (\d+)x(\d+)/.exec(size) ?? /Physical size: (\d+)x(\d+)/.exec(size);
  return { sdk, release, abi, minor, booted: booted === "1", model: [maker && !model?.toLowerCase().startsWith(maker.toLowerCase()) ? maker[0].toUpperCase() + maker.slice(1) : "", model].filter(Boolean).join(" "), avd: avd || null, size: m ? [Number(m[1]), Number(m[2])] : null };
}

// ---- what to send for a touch

export const fromPicture = (point, shown, size) => {
  const k = Math.max(...size) / Math.max(shown.width, shown.height), w = shown.width * k, h = shown.height * k, clamp = (v, most) => Math.round(Math.max(0, Math.min(most - 1, v)));
  return [clamp(point.x * w, w), clamp(point.y * h, h)];
};
const KEYS = { enter: 66, backspace: 67, delete: 112, tab: 61, escape: 4, up: 19, down: 20, left: 21, right: 22, home: 122, end: 123, pageup: 92, pagedown: 93, space: 62 };
// Typed text goes in one go; only plain ASCII can be typed this way.
export const keyCode = key => KEYS[key] ?? null;
export const typeText = s => `input text '${s.replace(/%/g, "\\%").replace(/ /g, "%s").replace(/'/g, "'\\''")}'`;

// The phone drawn around a screen. A virtual device has one in the Android SDK, the same
// that Android Studio draws; it's read from there, never shipped. Others get a plain one.

// The SDK's `layout` files: names with { } blocks or values.
export function parse(text) {
  const words = text.match(/[{}]|[^\s{}]+/g) ?? [];
  let i = 0;
  const block = () => { const out = {}; while (i < words.length && words[i] !== "}") { const name = words[i++]; if (words[i] === "{") { i++; out[name] = block(); i++; } else out[name] = words[i++]; } return out; };
  return block();
}

// { back, mask, width, height, screen: { x, y, w, h } }, all as the device is held at first.
export function describe(text) {
  const all = parse(text), screen = all.parts?.device?.display, layout = Object.values(all.layouts ?? {})[0], parts = Object.values(layout ?? {}).filter(p => p?.name);
  const at = parts.find(p => p.name === "device"), art = all.parts?.[parts.find(p => p.name !== "device")?.name], n = v => Number(v) || 0;
  const f = { back: art?.background?.image, mask: art?.foreground?.mask ?? null, width: n(layout?.width), height: n(layout?.height), screen: { x: n(at?.x), y: n(at?.y), w: n(screen?.width), h: n(screen?.height) } };
  const fits = f.screen.x + f.screen.w <= f.width && f.screen.y + f.screen.h <= f.height, plain = p => !p || /^[\w.-]+$/.test(p);
  return f.back && f.screen.w && f.screen.h && fits && !n(at?.rotation) && plain(f.back) && plain(f.mask) ? f : null;
}

// How far the phone reaches past its screen, as parts of the screen's width and height as it's
// turned now (see upright in touch.js).
export function edges(f, turn) {
  const { x, y, w, h } = f.screen, left = x / w, right = (f.width - x - w) / w, top = y / h, bottom = (f.height - y - h) / h;
  const [l, t, r, b] = turn === 1 ? [top, right, bottom, left] : turn === 2 ? [right, bottom, left, top] : turn === 3 ? [bottom, left, top, right] : [left, top, right, bottom];
  return { left: l, top: t, right: r, bottom: b };
}

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function base64(b) {
  const out = [];
  for (let i = 0; i < b.length; i += 3) { const n = b[i] << 16 | (b[i + 1] ?? 0) << 8 | (b[i + 2] ?? 0); out.push(ABC[n >> 18] + ABC[n >> 12 & 63] + (i + 1 < b.length ? ABC[n >> 6 & 63] : "=") + (i + 2 < b.length ? ABC[n & 63] : "=")); }
  return out.join("");
}

// One picture of the whole phone, turned, with a hole where the screen shows.
export function drawing(f, turn, back, mask) {
  const { width: w, height: h, screen: s } = f, side = turn % 2 === 1, W = side ? h : w, H = side ? w : h;
  const turned = ["", `translate(0 ${w}) rotate(-90)`, `translate(${w} ${h}) rotate(180)`, `translate(${h} 0) rotate(90)`][turn] ?? "";
  const part = (file, data, x, y, a, b) => `<image x="${x}" y="${y}" width="${a}" height="${b}" xlink:href="data:image/${/\.png$/i.test(file) ? "png" : "webp"};base64,${data}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W / 2}" height="${H / 2}" viewBox="0 0 ${W} ${H}"><g transform="${turned}">${part(f.back, back, 0, 0, w, h)}${mask ? part(f.mask, mask, s.x, s.y, s.w, s.h) : ""}</g></svg>`;
}

// Writes the four drawings into `folder` (from Herdr's home) and tells about them, or null.
export async function loadFrame(fs, skin, size, home, folder) {
  for (const dir of [skin, `${skin}/default`]) try {
    const f = describe(await fs.readFile(`${dir}/layout`, "utf8"));
    // Made for another screen: it wouldn't fit around this one.
    if (!f || Math.abs(f.screen.w / f.screen.h - size[0] / size[1]) > 0.01) continue;
    const [back, mask] = await Promise.all([f.back, f.mask].map(async p => p && base64(await fs.readFile(`${dir}/${p}`))));
    const name = dir.split("/").slice(-2).join("-").replace(/[^\w.-]/g, "_"), files = [0, 1, 2, 3].map(t => `${folder}/frame-${name}-${t}.svg`);
    await Promise.all(files.map((p, t) => fs.writeFile(`${home}/${p}`, drawing(f, t, back, mask))));
    return { ...f, files };
  } catch {}
  return null;
}

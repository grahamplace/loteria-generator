#!/usr/bin/env node
// Swaps a flat background for a Lotería-style paper colour. Local only, no AI:
// the artwork is cut out and recomposited, never redrawn. See ../SKILL.md.
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { parseArgs } from 'node:util';
import sharp from 'sharp';

const COLORS = { blue: '#2c8cd4', yellow: '#fbe04f', pink: '#e79ab2' };
const OUT_W = 1024;
const OUT_H = 1536;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    bg: { type: 'string', default: 'blue' },
    key: { type: 'string' },
    tolerance: { type: 'string', default: '38' },
    seal: { type: 'string', default: '0' },
    outline: { type: 'string', default: '0' },
    'min-hole': { type: 'string', default: '0.0004' },
    'min-blob': { type: 'string', default: '0.005' },
    'keep-holes': { type: 'boolean', default: false },
    quad: { type: 'string' },
    crop: { type: 'string' },
    erase: { type: 'string', multiple: true, default: [] },
    'by-hue': { type: 'boolean', default: false },
    anchor: { type: 'string', default: 'centre' },
    margin: { type: 'string', default: '0.06' },
  },
});
const [input, output] = positionals;
if (!input || !output) {
  console.error('Usage: swap-background.mjs <input> <output.png> [options] (see SKILL.md)');
  process.exit(1);
}
const num = (name) => {
  const n = Number(o[name]);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a number >= 0`);
  return n;
};
const hex = (value) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(COLORS[value] ?? value);
  if (!m)
    throw new Error(`Bad colour "${value}": use ${Object.keys(COLORS).join(', ')} or #rrggbb`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
};

/** "x,y,w,h" as fractions (0-1) of the picture. */
const box = (value) => {
  const b = value.split(',').map(Number);
  if (b.length !== 4 || b.some((n) => !(n >= 0 && n <= 1)))
    throw new Error(`Bad box "${value}": use x,y,w,h from 0 to 1`);
  return b;
};
if (!['centre', 'bottom'].includes(o.anchor)) throw new Error('--anchor must be centre or bottom');

const raw = (img) =>
  img
    .flatten({ background: '#fff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

/** Corners (TL,TR,BR,BL) of a tilted card, mapped to an upright rectangle. */
async function straighten(path, quad) {
  const { data, info } = await raw(sharp(path).rotate());
  const p = quad
    .trim()
    .split(/\s+/)
    .map((s) => s.split(',').map(Number));
  if (p.length !== 4 || p.flat().length !== 8 || p.flat().some((n) => !Number.isFinite(n))) {
    throw new Error('--quad needs four corners: "x,y x,y x,y x,y" (TL TR BR BL)');
  }
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.round((len(p[0], p[1]) + len(p[3], p[2])) / 2) * 2;
  const h = Math.round((len(p[0], p[3]) + len(p[1], p[2])) / 2) * 2;
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1),
        v = y / (h - 1);
      const at = (i) =>
        (1 - v) * ((1 - u) * p[0][i] + u * p[1][i]) + v * ((1 - u) * p[3][i] + u * p[2][i]);
      const sx = Math.min(Math.max(at(0), 0), info.width - 1.001);
      const sy = Math.min(Math.max(at(1), 0), info.height - 1.001);
      const x0 = Math.floor(sx),
        y0 = Math.floor(sy),
        fx = sx - x0,
        fy = sy - y0;
      for (let c = 0; c < 3; c++) {
        const s = (xx, yy) => data[(yy * info.width + xx) * 3 + c];
        out[(y * w + x) * 3 + c] =
          (1 - fy) * ((1 - fx) * s(x0, y0) + fx * s(x0 + 1, y0)) +
          fy * ((1 - fx) * s(x0, y0 + 1) + fx * s(x0 + 1, y0 + 1));
      }
    }
  }
  return sharp(out, { raw: { width: w, height: h, channels: 3 } });
}

/** Cuts the art off its flat background; returns a trimmed transparent PNG. */
async function cutOut() {
  const src = o.quad ? await straighten(input, o.quad) : sharp(input).rotate();
  let base = await raw(src);
  if (o.crop) {
    const [x, y, w, h] = box(o.crop);
    const { width, height } = base.info;
    const left = Math.round(x * width),
      top = Math.round(y * height);
    base = await raw(
      sharp(base.data, { raw: base.info }).extract({
        left,
        top,
        width: Math.min(width - left, Math.round(w * width)),
        height: Math.min(height - top, Math.round(h * height)),
      })
    );
  }
  const srcW = base.info.width / (o.quad ? 2 : 1);
  if (srcW < 500)
    console.warn(
      `warning: source art is only ${Math.round(srcW)}px wide; expect soft edges in print`
    );
  const { data: px, info } = await raw(
    sharp(base.data, { raw: base.info })
      .resize({ width: 1400, kernel: 'lanczos3' })
      .sharpen({ sigma: 1.5 })
  );
  const W = info.width,
    H = info.height,
    N = W * H;

  const borderIdx = [];
  for (let x = 0; x < W; x++) borderIdx.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) borderIdx.push(y * W, y * W + W - 1);
  const median = (a) => a.sort((m, n) => m - n)[a.length >> 1];
  const key = o.key
    ? hex(o.key)
    : [0, 1, 2].map((c) => median(borderIdx.map((i) => px[i * 3 + c])));

  const hueSat = (r, g, b) => {
    const hi = Math.max(r, g, b),
      d = hi - Math.min(r, g, b);
    if (!d) return [0, 0];
    const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, d / hi];
  };
  // How far each pixel is from the old background: by colour, or by hue only
  // (degrees) when the background is one colour with light and dark patches.
  const dist = new Uint8Array(N);
  const keyHue = hueSat(...key)[0];
  for (let i = 0; i < N; i++) {
    const p = [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
    if (o['by-hue']) {
      const [h, s] = hueSat(...p);
      const d = Math.abs(h - keyHue);
      dist[i] = s < 0.12 ? 255 : Math.min(d, 360 - d);
    } else {
      dist[i] = Math.max(...p.map((v, c) => Math.abs(v - key[c])));
    }
  }
  for (const [x, y, w, h] of o.erase.map(box)) {
    for (let yy = Math.floor(y * H); yy < Math.min(H, (y + h) * H); yy++) {
      for (let xx = Math.floor(x * W); xx < Math.min(W, (x + w) * W); xx++) dist[yy * W + xx] = 0;
    }
  }

  /** Grows a mask by r px with a round brush. */
  function grow(mask, r) {
    if (!r) return mask;
    const near = new Uint16Array(N).fill(65535); // vertical distance to the mask
    for (let x = 0; x < W; x++) {
      for (let y = 0, d = 65535; y < H; y++) {
        d = mask[y * W + x] ? 0 : Math.min(65535, d + 1);
        near[y * W + x] = d;
      }
      for (let y = H - 1, d = 65535; y >= 0; y--) {
        d = mask[y * W + x] ? 0 : Math.min(65535, d + 1);
        if (d < near[y * W + x]) near[y * W + x] = d;
      }
    }
    const reach = Array.from({ length: 2 * r + 1 }, (_, k) => Math.sqrt(r * r - (k - r) ** 2));
    const to = new Uint8Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let dx = Math.max(-r, -x); dx <= Math.min(r, W - 1 - x); dx++) {
          if (near[y * W + x + dx] <= reach[dx + r]) {
            to[y * W + x] = 1;
            break;
          }
        }
      }
    }
    return to;
  }
  /** Connected regions of a mask, as lists of pixel indexes. */
  function regions(mask) {
    const seen = new Uint8Array(N);
    const found = [];
    for (let s = 0; s < N; s++) {
      if (!mask[s] || seen[s]) continue;
      const list = [s];
      seen[s] = 1;
      for (let q = 0; q < list.length; q++) {
        const i = list[q],
          x = i % W;
        for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
          if (j >= 0 && j < N && mask[j] && !seen[j]) {
            seen[j] = 1;
            list.push(j);
          }
        }
      }
      found.push(list);
    }
    return found;
  }

  const tol = num('tolerance');
  const seal = Math.round(num('seal'));
  const isKey = dist.map((d) => (d < tol ? 1 : 0));
  const walls = grow(
    isKey.map((v) => 1 - v),
    seal
  );
  const onEdge = new Uint8Array(N);
  // Art anchored to the bottom runs off that edge, so it is not background there.
  for (const i of borderIdx) if (o.anchor !== 'bottom' || i < (H - 1) * W) onEdge[i] = 1;
  let outside = new Uint8Array(N);
  for (const r of regions(walls.map((v) => 1 - v))) {
    if (r.some((i) => onEdge[i])) for (const i of r) outside[i] = 1;
  }
  outside = grow(outside, seal).map((v, i) => v & isKey[i]);
  if (!o['keep-holes']) {
    const holes = regions(isKey.map((v, i) => v & (1 - outside[i])));
    for (const r of holes) if (r.length >= num('min-hole') * N) for (const i of r) outside[i] = 1;
  }
  let dropped = 0;
  for (const r of regions(outside.map((v) => 1 - v))) {
    if (r.length < num('min-blob') * N) {
      dropped++;
      for (const i of r) outside[i] = 1;
    }
  }
  const outline = Math.round(num('outline'));
  if (o['by-hue']) outside = grow(outside, 2); // trim the old background's glow
  if (outline) {
    const grown = grow(
      outside.map((v) => 1 - v),
      outline
    );
    outside = grown.map((v) => 1 - v);
  }

  // Edge pixels are a mix of art and old background: work out how much of each,
  // and remove the old background's share so no halo is left.
  const hardEdge = outline > 0 || o['by-hue'];
  const rgba = Buffer.alloc(N * 4);
  const nearEdge = grow(outside, 3);
  let minX = W,
    minY = H,
    maxX = 0,
    maxY = 0,
    kept = 0;
  for (let i = 0; i < N; i++) {
    if (outside[i]) continue;
    kept++;
    const x = i % W,
      y = (i / W) | 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    const a = nearEdge[i] && !hardEdge ? Math.min(1, dist[i] / (tol * 3)) : 1;
    for (let c = 0; c < 3; c++) {
      rgba[i * 4 + c] = Math.min(255, Math.max(0, (px[i * 3 + c] - (1 - a) * key[c]) / a));
    }
    rgba[i * 4 + 3] = Math.round(a * 255);
  }
  if (!kept) throw new Error('Nothing left after removing the background; lower --tolerance');

  console.log(
    JSON.stringify({ key, keptPercent: Math.round((kept / N) * 100), droppedScraps: dropped })
  );
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
    .png()
    .toBuffer();
}

// Art that already has a transparent background needs no cutting.
const transparent = !(await sharp(input).stats()).isOpaque;
const cutout = transparent
  ? await sharp(input).rotate().trim({ background: '#00000000', threshold: 1 }).png().toBuffer()
  : await cutOut();

const m = num('margin');
const art = await sharp(cutout)
  .resize({
    width: Math.round(OUT_W * (1 - 2 * m)),
    height: Math.round(OUT_H * (1 - 2 * m)),
    fit: 'inside',
  })
  .png()
  .toBuffer();

const [r, g, b] = hex(o.bg);
const noise = await sharp({
  create: {
    width: OUT_W,
    height: OUT_H,
    channels: 3,
    background: '#808080',
    noise: { type: 'gaussian', mean: 128, sigma: 22 },
  },
})
  .greyscale()
  .blur(0.7)
  .png()
  .toBuffer();
await sharp({ create: { width: OUT_W, height: OUT_H, channels: 3, background: { r, g, b } } })
  .composite([
    { input: art, gravity: o.anchor === 'bottom' ? 'south' : 'centre' },
    { input: noise, blend: 'soft-light' },
  ])
  .png()
  .toFile(output);
console.log(JSON.stringify({ output, alreadyTransparent: transparent }));

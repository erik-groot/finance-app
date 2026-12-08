// Draws the app icon set into web/public/icons/ with pure Node (zlib + a tiny PNG encoder).
// Design ("Grafiet-lijn", Grafiet & Papier): a rounded square in the graphite of the hero slab (soft
// vertical gradient, lighter at the top) with a cream rising chart line, a cream wash beneath it
// that fades out, and an end dot. Anti-aliased by supersampling.
//
// Usage: node scripts/make-icons.ts            (writes all icons)
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ICONS_DIR = resolve(import.meta.dirname, '..', 'web', 'public', 'icons');

type Variant = 'any' | 'maskable' | 'apple' | 'favicon';

interface IconSpec { file: string; size: number; variant: Variant }

export const ICON_SPECS: IconSpec[] = [
  { file: 'icon-192.png', size: 192, variant: 'any' },
  { file: 'icon-512.png', size: 512, variant: 'any' },
  { file: 'icon-maskable-512.png', size: 512, variant: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, variant: 'apple' },
  { file: 'favicon-32.png', size: 32, variant: 'favicon' },
];
export const ICON_FILES = [...ICON_SPECS.map((s) => s.file), 'favicon.svg'];

// ---------- geometry (unit square, y down) ----------

const LINE: Array<[number, number]> = [[0.2, 0.64], [0.39, 0.46], [0.53, 0.56], [0.8, 0.3]];
const AREA_BOTTOM = 0.76;
const DOT_R = 0.056;
const C0 = [0x3a, 0x38, 0x33]; // gradient top (slab --gr-top, a touch lighter)
const C1 = [0x2a, 0x29, 0x26]; // gradient bottom (slab --gr)
const CREAM = [0xf5, 0xf2, 0xec]; // --on-gr

function variantParams(variant: Variant): { radius: number; glyphScale: number; stroke: number; opaque: boolean } {
  switch (variant) {
    case 'any': return { radius: 0.225, glyphScale: 1, stroke: 0.074, opaque: false };
    // Maskable: full bleed, glyph inside the 80% safe-zone circle
    case 'maskable': return { radius: 0, glyphScale: 0.74, stroke: 0.074, opaque: true };
    // iOS applies its own mask and requires an opaque image
    case 'apple': return { radius: 0, glyphScale: 0.92, stroke: 0.074, opaque: true };
    // Tiny: bolder line so it survives 16-32px
    case 'favicon': return { radius: 0.22, glyphScale: 1.08, stroke: 0.1, opaque: false };
  }
}

function sdRoundRect(x: number, y: number, r: number): number {
  // Square [0,1]² centred at 0.5 with corner radius r (signed distance, negative inside)
  const qx = Math.abs(x - 0.5) - (0.5 - r);
  const qy = Math.abs(y - 0.5) - (0.5 - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const AREA_POLY: Array<[number, number]> = [...LINE, [LINE[LINE.length - 1][0], AREA_BOTTOM], [LINE[0][0], AREA_BOTTOM]];

function insidePolygon(x: number, y: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Render one icon to RGBA (straight alpha). */
export function renderIcon(size: number, variant: Variant): Uint8Array {
  const { radius, glyphScale, stroke, opaque } = variantParams(variant);
  const ss = size <= 64 ? 8 : 4; // supersampling factor per axis
  const out = new Uint8Array(size * size * 4);
  const half = stroke / 2;
  const [ex, ey] = LINE[LINE.length - 1];

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, covered = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (px + (sx + 0.5) / ss) / size;
          const v = (py + (sy + 0.5) / ss) / size;
          if (radius > 0 && sdRoundRect(u, v, radius) > 0) continue;
          covered++;
          // Background gradient, top to bottom
          const t = Math.max(0, Math.min(1, v));
          let cr = C0[0] + (C1[0] - C0[0]) * t;
          let cg = C0[1] + (C1[1] - C0[1]) * t;
          let cb = C0[2] + (C1[2] - C0[2]) * t;
          // Glyph space
          const gx = 0.5 + (u - 0.5) / glyphScale;
          const gy = 0.5 + (v - 0.5) / glyphScale;
          let d = Infinity;
          for (let i = 0; i < LINE.length - 1; i++) {
            d = Math.min(d, distToSegment(gx, gy, LINE[i][0], LINE[i][1], LINE[i + 1][0], LINE[i + 1][1]));
          }
          if (d <= half || Math.hypot(gx - ex, gy - ey) <= DOT_R) {
            [cr, cg, cb] = CREAM;
          } else if (insidePolygon(gx, gy, AREA_POLY)) {
            // Cream wash fades out towards the bottom
            const fade = 0.2 * (1 - Math.max(0, Math.min(1, (gy - 0.3) / (AREA_BOTTOM - 0.3))));
            cr += (CREAM[0] - cr) * fade;
            cg += (CREAM[1] - cg) * fade;
            cb += (CREAM[2] - cb) * fade;
          }
          r += cr; g += cg; b += cb;
        }
      }
      const o = (py * size + px) * 4;
      const n = ss * ss;
      if (covered > 0) {
        out[o] = Math.round(r / covered);
        out[o + 1] = Math.round(g / covered);
        out[o + 2] = Math.round(b / covered);
      }
      out[o + 3] = opaque ? 255 : Math.round((covered / n) * 255);
    }
  }
  return out;
}

// ---------- PNG encoder ----------

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData) >>> 0);
  return Buffer.concat([len, typeAndData, crc]);
}

/** Encode RGBA pixels as an 8-bit PNG (RGBA, or RGB when alpha=false). Uses per-row adaptive filtering. */
export function encodePng(width: number, height: number, rgba: Uint8Array, opts: { alpha?: boolean } = {}): Buffer {
  const alpha = opts.alpha !== false;
  const bpp = alpha ? 4 : 3;
  const stride = width * bpp;
  const raw = Buffer.alloc((stride + 1) * height);
  let prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  const cand = [Buffer.alloc(stride), Buffer.alloc(stride), Buffer.alloc(stride)];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = x * bpp;
      cur[d] = rgba[s];
      cur[d + 1] = rgba[s + 1];
      cur[d + 2] = rgba[s + 2];
      if (alpha) cur[d + 3] = rgba[s + 3];
    }
    // Candidates: 0 None, 1 Sub, 2 Up — pick the smallest sum of absolute signed bytes
    let best = 0;
    let bestScore = Infinity;
    for (let f = 0; f < 3; f++) {
      const c = cand[f];
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? cur[i - bpp] : 0;
        const val = f === 0 ? cur[i] : f === 1 ? (cur[i] - left) & 0xff : (cur[i] - prev[i]) & 0xff;
        c[i] = val;
        score += val < 128 ? val : 256 - val;
      }
      if (score < bestScore) { bestScore = score; best = f; }
    }
    const rowStart = y * (stride + 1);
    raw[rowStart] = best; // filter type byte (0, 1 or 2 map directly to PNG None/Sub/Up)
    cand[best].copy(raw, rowStart + 1);
    prev = Buffer.from(cur);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = alpha ? 6 : 2; // colour type RGBA / RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Same artwork as the PNGs, as a scalable favicon. */
export function faviconSvg(): string {
  const s = (n: number) => Math.round(n * 64 * 100) / 100;
  const pts = LINE.map(([x, y]) => `${s(x)},${s(y)}`).join(' ');
  const area = `M${LINE.map(([x, y]) => `${s(x)},${s(y)}`).join('L')}L${s(LINE[LINE.length - 1][0])},${s(AREA_BOTTOM)}L${s(LINE[0][0])},${s(AREA_BOTTOM)}Z`;
  const [ex, ey] = LINE[LINE.length - 1];
  const hex = (c: number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hex(C0)}"/><stop offset="1" stop-color="${hex(C1)}"/></linearGradient>
    <linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hex(CREAM)}" stop-opacity=".2"/><stop offset="1" stop-color="${hex(CREAM)}" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="64" height="64" rx="${s(0.22)}" fill="url(#g)"/>
  <path d="${area}" fill="url(#a)"/>
  <polyline points="${pts}" fill="none" stroke="${hex(CREAM)}" stroke-width="${s(0.085)}" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="${s(ex)}" cy="${s(ey)}" r="${s(DOT_R)}" fill="${hex(CREAM)}"/>
</svg>
`;
}

export function iconsMissing(dir: string = ICONS_DIR): boolean {
  return ICON_FILES.some((f) => !existsSync(join(dir, f)));
}

/** Write every icon to `dir`. Returns the written file names. */
export function makeIcons(dir: string = ICONS_DIR): string[] {
  mkdirSync(dir, { recursive: true });
  for (const spec of ICON_SPECS) {
    const rgba = renderIcon(spec.size, spec.variant);
    const opaque = spec.variant === 'apple' || spec.variant === 'maskable';
    writeFileSync(join(dir, spec.file), encodePng(spec.size, spec.size, rgba, { alpha: !opaque }));
  }
  writeFileSync(join(dir, 'favicon.svg'), faviconSvg());
  return ICON_FILES;
}

if (import.meta.main) {
  const files = makeIcons();
  console.log(`[icons] wrote ${files.length} files to ${ICONS_DIR}`);
}

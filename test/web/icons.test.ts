// The icon generator's PNG encoder is hand-written: decode its output with a minimal PNG reader
// (chunk CRCs, zlib, per-row filters) and check the pixels survive the round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, inflateSync } from 'node:zlib';
import { encodePng, faviconSvg, ICON_SPECS, renderIcon } from '../../scripts/make-icons.ts';

interface Decoded { width: number; height: number; colorType: number; pixels: Uint8Array; chunks: string[] }

function decodePng(buf: Buffer): Decoded {
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  let off = 8;
  let width = 0, height = 0, colorType = 0;
  const idat: Buffer[] = [];
  const chunks: string[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    const crc = buf.readUInt32BE(off + 8 + len);
    assert.equal(crc, crc32(buf.subarray(off + 4, off + 8 + len)) >>> 0, `CRC of ${type}`);
    chunks.push(type);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, 'bit depth');
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, (stride + 1) * height);
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const v = raw[y * (stride + 1) + 1 + i];
      const left = i >= bpp ? pixels[y * stride + i - bpp] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      let out: number;
      if (filter === 0) out = v;
      else if (filter === 1) out = v + left;
      else if (filter === 2) out = v + up;
      else throw new Error(`unexpected filter ${filter}`);
      pixels[y * stride + i] = out & 0xff;
    }
  }
  return { width, height, colorType, pixels, chunks };
}

test('encodePng round-trips RGBA pixels through a standard decoder', () => {
  const w = 7, h = 5;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + (i >> 3) * 11) & 0xff; // noisy, exercises every filter
  const png = decodePng(encodePng(w, h, rgba));
  assert.deepEqual(png.chunks, ['IHDR', 'IDAT', 'IEND']);
  assert.equal(png.colorType, 6);
  assert.deepEqual([...png.pixels], [...rgba]);
});

test('encodePng without alpha writes RGB and drops the alpha channel', () => {
  const rgba = new Uint8Array([10, 20, 30, 0, 40, 50, 60, 128, 70, 80, 90, 255, 1, 2, 3, 4]);
  const png = decodePng(encodePng(2, 2, rgba, { alpha: false }));
  assert.equal(png.colorType, 2);
  assert.deepEqual([...png.pixels], [10, 20, 30, 40, 50, 60, 70, 80, 90, 1, 2, 3]);
});

test('rendered icons: rounded "any" icons have transparent corners, apple/maskable are opaque', () => {
  const any = renderIcon(64, 'any');
  assert.equal(any[3], 0, 'top-left corner outside the rounded square');
  const centre = (32 * 64 + 32) * 4;
  assert.equal(any[centre + 3], 255, 'centre fully covered');

  for (const variant of ['apple', 'maskable'] as const) {
    const px = renderIcon(48, variant);
    for (let i = 3; i < px.length; i += 4) assert.equal(px[i], 255, `${variant} must be fully opaque`);
  }
  const sizes = Object.fromEntries(ICON_SPECS.map((s) => [s.file, s.size]));
  assert.deepEqual(sizes, {
    'icon-192.png': 192, 'icon-512.png': 512, 'icon-maskable-512.png': 512, 'apple-touch-icon.png': 180, 'favicon-32.png': 32,
  });
});

test('the maskable glyph stays inside the 80% safe-zone circle', () => {
  const size = 96;
  const px = renderIcon(size, 'maskable');
  const bg = (x: number, y: number) => {
    // White-ish glyph pixels have all channels high; the teal background never does.
    const o = (y * size + x) * 4;
    return px[o] < 200 || px[o + 1] < 200 || px[o + 2] < 200;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
      if (r > size * 0.4) assert.ok(bg(x, y), `glyph pixel outside the safe zone at ${x},${y}`);
    }
  }
});

test('favicon.svg is a standalone SVG using the same artwork', () => {
  const svg = faviconSvg();
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64">/);
  assert.match(svg, /<polyline /);
  assert.match(svg, /<\/svg>\s*$/);
});

// Dependency-free PNG icon generator for Fathom Glass.
// Writes valid RGBA PNGs (32, 128, 256) using only Node built-ins (zlib).
// Design: rounded-rect indigo->teal gradient with a white faceted diamond mark.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "..", "icons");

// ---- PNG encoding helpers ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  // raw scanlines: each row prefixed with filter byte 0
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    rgba.copy(raw, o, y * width * 4, (y + 1) * width * 4);
    o += width * 4;
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- design ----
const lerp = (a, b, t) => a + (b - a) * t;
// indigo -> teal gradient endpoints
const C_A = [49, 46, 129]; // #312e81
const C_B = [14, 116, 144]; // #0e7490
const WHITE = [255, 255, 255];
const FACET = [94, 234, 212]; // #5eead4 teal-300 for inner facet

function gradientAt(u, v) {
  const t = Math.min(1, Math.max(0, u * 0.5 + v * 0.5));
  return [lerp(C_A[0], C_B[0], t), lerp(C_A[1], C_B[1], t), lerp(C_A[2], C_B[2], t)];
}

function insideRoundRect(u, v, m, r) {
  // normalized coords in [m, 1-m]; corner radius r (normalized)
  const x0 = m, y0 = m, x1 = 1 - m, y1 = 1 - m;
  if (u < x0 || u > x1 || v < y0 || v > y1) return false;
  // distance to nearest corner center
  const cx = u < (x0 + x1) / 2 ? x0 + r : x1 - r;
  const cy = v < (y0 + y1) / 2 ? y0 + r : y1 - r;
  const inCornerBand =
    (u < x0 + r || u > x1 - r) && (v < y0 + r || v > y1 - r);
  if (!inCornerBand) return true;
  const dx = u - cx, dy = v - cy;
  return dx * dx + dy * dy <= r * r;
}

function diamond(u, v, cx, cy, a, b) {
  return Math.abs(u - cx) / a + Math.abs(v - cy) / b <= 1;
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const m = 0.06; // margin
  const r = 0.18; // corner radius (normalized)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const i = (y * size + x) * 4;
      if (!insideRoundRect(u, v, m, r)) {
        buf[i] = buf[i + 1] = buf[i + 2] = buf[i + 3] = 0; // transparent
        continue;
      }
      const g = gradientAt(u, v);
      let [rr, gg, bb] = g;
      // outer white diamond
      if (diamond(u, v, 0.5, 0.5, 0.30, 0.34)) {
        rr = gg = bb = 255;
        // inner facet diamond
        if (diamond(u, v, 0.5, 0.5, 0.15, 0.17)) {
          rr = FACET[0]; gg = FACET[1]; bb = FACET[2];
        }
      }
      buf[i] = rr; buf[i + 1] = gg; buf[i + 2] = bb; buf[i + 3] = 255;
    }
  }
  return buf;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of [32, 128, 256]) {
  const png = encodePng(size, size, render(size));
  const name = size === 32 ? "icon.png" : `icon-${size}.png`;
  const out = join(OUT_DIR, name);
  writeFileSync(out, png);
  console.log(`wrote ${out} (${size}x${size}, ${png.length} bytes)`);
}
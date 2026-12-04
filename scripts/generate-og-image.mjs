// Generates the social-share image and the iOS home-screen icon as PNG files at build time.
// Pure Node (zlib only): no native modules and no network access. The output is deterministic.
// The share image has to be a raster file because X, Facebook, LinkedIn and Discord ignore SVG.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

// 5x7 pixel font. Every glyph is exactly seven rows of five cells ("#" = filled).
const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};
const FONT = Object.fromEntries(Object.entries(GLYPHS).map(([key, rows]) => {
  if (rows.length !== 7 || rows.some((row) => row.length !== 5)) throw new Error('Malformed glyph ' + key);
  return [key, rows.join('')];
}));

function canvas(width, height) {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

function blend(c, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= c.width || y >= c.height || a <= 0) return;
  const i = (y * c.width + x) * 4;
  const inv = 1 - a;
  c.data[i] = Math.round(c.data[i] * inv + r * a);
  c.data[i + 1] = Math.round(c.data[i + 1] * inv + g * a);
  c.data[i + 2] = Math.round(c.data[i + 2] * inv + b * a);
  c.data[i + 3] = 255;
}

const hex = (value) => [(value >> 16) & 255, (value >> 8) & 255, value & 255];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

function background(c, top, bottom, glows) {
  for (let y = 0; y < c.height; y += 1) {
    for (let x = 0; x < c.width; x += 1) {
      let color = mix(top, bottom, y / (c.height - 1));
      for (const glow of glows) {
        const d = Math.hypot(x - glow.x, y - glow.y) / glow.radius;
        if (d < 1) color = mix(color, glow.color, (1 - d) * (1 - d) * glow.strength);
      }
      const i = (y * c.width + x) * 4;
      c.data[i] = color[0]; c.data[i + 1] = color[1]; c.data[i + 2] = color[2]; c.data[i + 3] = 255;
    }
  }
}

function grid(c, step, rgb, alpha) {
  for (let y = 0; y < c.height; y += 1) {
    for (let x = 0; x < c.width; x += 1) {
      if (x % step === 0 || y % step === 0) blend(c, x, y, rgb[0], rgb[1], rgb[2], alpha);
    }
  }
}

// Anti-aliased rounded rectangle, optionally only its border.
function roundedRect(c, x0, y0, w, h, radius, fill, border = null) {
  for (let y = Math.floor(y0) - 2; y < y0 + h + 2; y += 1) {
    for (let x = Math.floor(x0) - 2; x < x0 + w + 2; x += 1) {
      const px = x + 0.5 - (x0 + w / 2);
      const py = y + 0.5 - (y0 + h / 2);
      const qx = Math.abs(px) - (w / 2 - radius);
      const qy = Math.abs(py) - (h / 2 - radius);
      const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const inside = 1 - smooth(-0.8, 0.8, dist);
      if (inside <= 0) continue;
      const t = (y - y0) / h;
      const base = fill(t);
      if (border) {
        const edge = smooth(-border.width - 0.8, -border.width + 0.8, dist);
        const color = mix(base, border.color, edge * border.strength);
        blend(c, x, y, color[0], color[1], color[2], inside);
      } else {
        blend(c, x, y, base[0], base[1], base[2], inside);
      }
    }
  }
}

function drawLogo(c, x, y, size) {
  const s = size / 150;
  roundedRect(c, x, y, size, size, 36 * s, (t) => mix(hex(0x14385c), hex(0x0a1a2e), t), { width: 3 * s, color: hex(0x69ccff), strength: 0.85 });
  const bars = [[40, 44], [76, 80], [112, 62]];
  for (const [offset, height] of bars) {
    roundedRect(c, x + offset * s - 11 * s + 2 * s, y + (118 - height) * s, 22 * s, height * s, 6 * s,
      (t) => mix(hex(0xb9f4ff), hex(0x2f86f0), t));
  }
}

function text(c, value, x, y, scale, rgb, alpha = 1) {
  let cursor = x;
  for (const ch of value) {
    const glyph = FONT[ch] || FONT[' '];
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        if (glyph[row * 5 + col] !== '#') continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) blend(c, cursor + col * scale + dx, y + row * scale + dy, rgb[0], rgb[1], rgb[2], alpha);
        }
      }
    }
    cursor += 6 * scale;
  }
}

function crcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let v = n;
    for (let k = 0; k < 8; k += 1) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
    table[n] = v >>> 0;
  }
  return table;
}
const CRC = crcTable();
function crc32(buffer) {
  let v = 0xffffffff;
  for (const byte of buffer) v = CRC[(v ^ byte) & 255] ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(c) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(c.width, 0);
  header.writeUInt32BE(c.height, 4);
  header[8] = 8; header[9] = 6; // 8-bit RGBA
  const stride = c.width * 4;
  const raw = Buffer.alloc((stride + 1) * c.height);
  for (let y = 0; y < c.height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(c.data.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function renderOgImage() {
  const c = canvas(1200, 630);
  background(c, hex(0x08121f), hex(0x0b2138), [
    { x: 960, y: 90, radius: 620, color: hex(0x2c86d8), strength: 0.5 },
    { x: 80, y: 600, radius: 480, color: hex(0x1b5e8f), strength: 0.28 },
  ]);
  grid(c, 40, [110, 175, 225], 0.045);
  drawLogo(c, 90, 130, 150);
  text(c, 'BLUEPRINT', 294, 168, 14, hex(0x1d5fa8), 0.9);
  text(c, 'BLUEPRINT', 290, 164, 14, hex(0xeef7ff));
  text(c, 'DESIGN. CONFIGURE. DEPLOY.', 90, 326, 6, hex(0x8ad8ff));
  for (let x = 90; x < 1110; x += 1) blend(c, x, 412, 120, 180, 230, 0.28);
  text(c, 'GIWA SEPOLIA - AMMORA SDK 0.3.9', 90, 450, 5, hex(0xa9bfd2));
  text(c, 'INDEPENDENT COMMUNITY BUILD', 90, 522, 4, hex(0x6f88a0));
  return encodePng(c);
}

export function renderAppleTouchIcon() {
  const c = canvas(180, 180);
  background(c, hex(0x0a1626), hex(0x0b2138), [{ x: 130, y: 20, radius: 200, color: hex(0x2c86d8), strength: 0.45 }]);
  drawLogo(c, 20, 20, 140);
  return encodePng(c);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, 'og-image.png'), renderOgImage());
    writeFileSync(join(publicDir, 'apple-touch-icon.png'), renderAppleTouchIcon());
    console.log('Generated public/og-image.png and public/apple-touch-icon.png');
  } catch (error) {
    // The share image is optional. Never fail the production build because of it.
    console.warn('Could not generate share images:', error?.message || error);
  }
}

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const distDir = path.join(root, "dist");
const iconsDir = path.join(distDir, "icons");

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(iconsDir, { recursive: true });

// Generate clean crisp Bilibili-pink + "X" rounded-square PNG icons with pure Node (zero external image deps)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.22;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 4;
      // Rounded square mask
      const dx = Math.max(Math.abs(x - cx) - (size / 2 - radius), 0);
      const dy = Math.max(Math.abs(y - cy) - (size / 2 - radius), 0);
      const dist = Math.hypot(dx, dy);
      if (dist > radius + 0.5) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }
      // Pink gradient (#fb7299 -> #f25d8e)
      const t = (x + y) / (2 * size);
      let r = Math.round(251 - t * 12);
      let g = Math.round(114 - t * 24);
      let b = Math.round(153 - t * 14);
      let a = dist > radius - 0.5 ? Math.round(255 * (radius + 0.5 - dist)) : 255;

      // White TV outline + inner "X" glyph
      const nx = (x - cx) / (size * 0.5);
      const ny = (y - cy) / (size * 0.5);
      const inBox = Math.abs(nx) <= 0.62 && Math.abs(ny - 0.08) <= 0.44;
      const inInner = Math.abs(nx) <= 0.48 && Math.abs(ny - 0.08) <= 0.30;
      const onBorder = inBox && !inInner;
      // Little TV antennas
      const antL = ny < -0.34 && ny > -0.68 && Math.abs((nx + 0.22) - (ny + 0.36) * 0.85) < 0.09;
      const antR = ny < -0.34 && ny > -0.68 && Math.abs((nx - 0.22) + (ny + 0.36) * 0.85) < 0.09;
      // Center "X" inside TV screen
      const ly = ny - 0.08;
      const inX = Math.abs(nx) <= 0.26 && Math.abs(ly) <= 0.20 &&
        (Math.abs(nx - ly * 1.15) < 0.085 || Math.abs(nx + ly * 1.15) < 0.085);

      if (onBorder || antL || antR || inX) {
        r = 255;
        g = 255;
        b = 255;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = Math.max(0, Math.min(255, a));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const sz of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon${sz}.png`), createIconPng(sz));
}

// Copy manifest + static HTML/CSS files
fs.copyFileSync(path.join(root, "src/manifest.json"), path.join(distDir, "manifest.json"));
for (const staticFile of [
  ["src/ui/options.html", "options.html"],
  ["src/ui/options.css", "options.css"],
  ["src/ui/popup.html", "popup.html"],
  ["src/ui/popup.css", "popup.css"],
  ["src/content/content.css", "content.css"],
]) {
  const srcPath = path.join(root, staticFile[0]);
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, path.join(distDir, staticFile[1]));
  }
}

const commonOptions = {
  bundle: true,
  sourcemap: false,
  target: ["chrome116"],
  minify: false,
  minifySyntax: true,
  minifyWhitespace: true,
  keepNames: true,
  logLevel: "info",
};

await Promise.all([
  esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(root, "src/background/index.ts")],
    outfile: path.join(distDir, "background.js"),
    format: "esm",
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(root, "src/content/bridge.ts")],
    outfile: path.join(distDir, "content.js"),
    format: "iife",
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(root, "src/injected/index.ts")],
    outfile: path.join(distDir, "injected.js"),
    format: "iife",
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(root, "src/ui/options.ts")],
    outfile: path.join(distDir, "options.js"),
    format: "iife",
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(root, "src/ui/popup.ts")],
    outfile: path.join(distDir, "popup.js"),
    format: "iife",
  }),
]);

console.log("[build] BiliRoamingX-Ext Web built cleanly to dist/");

// Draws mac/icon.png, a dark glass head with one platinum bead, from the app's own skin: node mac/icon.mjs
import fs from "node:fs";
import { chromium } from "playwright";
import { readBody } from "../web/body/organs.js";

const bin = fs.readFileSync(new URL("../web/assets/body.bin", import.meta.url));
const { position: P, normal: N, index } = readBody(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));

const S = 2048, scale = 3600; // drawn at twice the size; pixels per metre
const depth = new Float32Array(S * S).fill(-Infinity);
const image = Buffer.alloc(S * S * 4);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Seen from the side and facing right: right is +z, up is +y, towards the viewer is -x.
function shade([x, y, z], height) {
  const len = Math.hypot(x, y, z) || 1;
  x /= len; y /= len; z = Math.max(0, z / len);
  const rx = 2 * z * x, ry = 2 * z * y, rz = 2 * z * z - 1; // reflection of the view
  const strip = smooth(0.1, 0.42, -rx) * (1 - smooth(0.5, 0.92, -rx)) * smooth(-0.7, 0.2, ry); // tall soft box behind the head
  const top = smooth(0.35, 0.95, ry) * smooth(-0.6, 0.4, rz);
  const rim = (1 - z) ** 3;
  const v = (0.028 + 0.2 * strip + 0.26 * top + 0.8 * rim * (0.55 + 0.45 * y)) * smooth(1.39, 1.56, height);
  return [v * 0.98, v, v * 1.03].map((c) => 255 * Math.min(1, c) ** (1 / 1.7));
}

function fill(corners) { // each corner is [x, y, z, normal x, y, z]
  const X = corners.map((c) => S / 2 + (c[2] + 0.045) * scale), Y = corners.map((c) => 350 + (1.8 - c[1]) * scale);
  const area = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
  if (!area) return;
  for (let y = Math.max(0, Math.ceil(Math.min(...Y))); y <= Math.min(S - 1, Math.max(...Y)); y++)
    for (let x = Math.max(0, Math.ceil(Math.min(...X))); x <= Math.min(S - 1, Math.max(...X)); x++) {
      const v = ((x - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (y - Y[0])) / area;
      const w = ((X[1] - X[0]) * (y - Y[0]) - (x - X[0]) * (Y[1] - Y[0])) / area, u = 1 - v - w;
      if (u < 0 || v < 0 || w < 0) continue;
      const mix = (k) => u * corners[0][k] + v * corners[1][k] + w * corners[2][k];
      const near = -mix(0), at = y * S + x;
      if (near <= depth[at]) continue;
      depth[at] = near;
      image.set([...shade([mix(5), mix(4), -mix(3)], mix(1)), 255], at * 4);
    }
}

// Phong tessellation: every triangle bulges towards its corners' tangent planes, so the outline has no facets.
const CUT = 5;
for (let t = 0; t < index.length; t += 3) {
  const corners = [0, 1, 2].map((e) => { const i = index[t + e] * 3; return [...P.subarray(i, i + 3), ...N.subarray(i, i + 3)]; });
  if (Math.max(...corners.map((c) => c[1])) < 1.36) continue;
  const at = (i, j) => {
    const w = [1 - (i + j) / CUT, i / CUT, j / CUT];
    const p = [0, 1, 2, 3, 4, 5].map((k) => w[0] * corners[0][k] + w[1] * corners[1][k] + w[2] * corners[2][k]);
    const out = [...p];
    corners.forEach((c, e) => {
      const off = [0, 1, 2].reduce((sum, k) => sum + (p[k] - c[k]) * c[k + 3], 0);
      for (let k = 0; k < 3; k++) out[k] -= 0.75 * w[e] * off * c[k + 3];
    });
    return out;
  };
  for (let i = 0; i < CUT; i++) for (let j = 0; j < CUT - i; j++) {
    fill([at(i, j), at(i + 1, j), at(i, j + 1)]);
    if (i + j < CUT - 1) fill([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
  }
}

async function draw({ pixels, S, bead }) {
  const head = new OffscreenCanvas(S, S);
  const bytes = Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0));
  head.getContext("2d").putImageData(new ImageData(bytes, S, S), 0, 0);
  const ctx = document.querySelector("canvas").getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const square = new Path2D();
  square.roundRect(100, 100, 824, 824, 186);
  const ground = ctx.createLinearGradient(0, 100, 0, 924);
  ground.addColorStop(0, "#1b1d20");
  ground.addColorStop(1, "#050607");
  ctx.fillStyle = ground;
  ctx.fill(square);
  ctx.save();
  ctx.clip(square);
  ctx.drawImage(head, 0, 0, 1024, 1024);
  const [x, y, r] = bead; // large enough to read at 32 pixels
  const metal = ctx.createRadialGradient(x - r * 0.35, y - r * 0.45, r * 0.05, x, y, r);
  for (const [at, colour] of [[0, "#ffffff"], [0.35, "#e4e7ea"], [0.75, "#9a9fa5"], [1, "#565b61"]]) metal.addColorStop(at, colour);
  ctx.shadowColor = "#000"; ctx.shadowBlur = 40; ctx.shadowOffsetY = 14;
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = "rgba(255,255,255,.14)";
  ctx.lineWidth = 2;
  ctx.stroke(square);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent('<body style="margin:0"><canvas width="1024" height="1024" style="display:block"></canvas>');
await page.evaluate(draw, { pixels: image.toString("base64"), S, bead: [516, 296, 56] });
await page.screenshot({ path: new URL("icon.png", import.meta.url).pathname, omitBackground: true });
await browser.close();

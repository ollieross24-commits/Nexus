// Draws mac/icon.png from the real skin points: node mac/icon.mjs
import fs from "node:fs";
import { chromium } from "playwright";

const bin = fs.readFileSync(new URL("../web/assets/body.bin", import.meta.url));
const points = [];
// The mesh includes the mouth cavity and eye sockets: drop head points well inside the face, as web/body.js does.
const skin = [];
for (let at = 0; at < bin.length; at += 10) {
  const [x, y, z] = [0, 2, 4].map((k) => bin.readInt16LE(at + k) / 16000);
  const reach = Math.hypot(x, z + 0.05);
  skin.push({ head: bin[at + 9] === 0 && y < 1.7, reach, bin: Math.round(y * 80) * 64 + Math.round(Math.atan2(x, z + 0.05) * 4) });
}
const outer = new Map();
for (const p of skin) if (p.head) outer.set(p.bin, Math.max(outer.get(p.bin) || 0, p.reach));
for (let at = 0; at < bin.length; at += 10) {
  const [y, z] = [bin.readInt16LE(at + 2) / 16000, bin.readInt16LE(at + 4) / 16000];
  const [nx, ny, nz] = [6, 7, 8].map((i) => bin.readInt8(at + i) / 127);
  const p = skin[at / 10];
  if (p.head && p.reach < outer.get(p.bin) - 0.024) continue;
  // head, neck and chest and shoulder, seen from the side and facing right
  if (y > 1.38 && bin[at + 9] <= 4 && nx < 0.12) points.push([z, y, -nx, ny, nz]);
}

function draw(points) {
  const ctx = document.querySelector("canvas").getContext("2d");
  const square = new Path2D();
  square.roundRect(100, 100, 824, 824, 186);
  ctx.fillStyle = "#171715";
  ctx.fill(square);
  ctx.clip(square);
  const scale = 1800; // pixels per metre
  const px = (z) => 512 + (z + 0.05) * scale;
  const py = (y) => 172 + (1.8 - y) * scale;
  ctx.fillStyle = "#e9e2d3";
  for (const [z, y, facing, ny, nz] of points) {
    // softer edges low down, so the shoulder does not outshine the head
    const rim = (1 - Math.min(1, Math.abs(facing))) ** 2.2 * Math.min(1, Math.max(0.25, (y - 1.46) / 0.1));
    const light = Math.max(0, facing * 0.5 + ny * 0.55 + nz * 0.4);
    ctx.globalAlpha = Math.min(1, 0.06 + 0.3 * light + 1.1 * rim) * Math.min(1, (y - 1.38) / 0.12);
    ctx.beginPath();
    ctx.arc(px(z), py(y), 2.6 + 1.8 * rim, 0, 2 * Math.PI);
    ctx.fill();
  }
  // the brainstem, with a clear ring so it still reads at 32 pixels
  ctx.globalAlpha = 1;
  for (const [colour, radius] of [["#171715", 80], ["#e5533d", 58]]) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(px(-0.058), py(1.668), radius, 0, 2 * Math.PI);
    ctx.fill();
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent('<body style="margin:0"><canvas width="1024" height="1024" style="display:block"></canvas>');
await page.evaluate(draw, points);
await page.screenshot({ path: new URL("icon.png", import.meta.url).pathname, omitBackground: true });
await browser.close();

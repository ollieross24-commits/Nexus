// Draws mac/icon.png, a stippled head, from points on the real skin: node mac/icon.mjs
import fs from "node:fs";
import { chromium } from "playwright";
import { readBody, sampleSurface, rng } from "../web/body/organs.js";

const bin = fs.readFileSync(new URL("../web/assets/body.bin", import.meta.url));
const mesh = readBody(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));
const { position, normal, vertex } = sampleSurface(mesh, 90_000, rng(7));
const points = [];
vertex.forEach((v, i) => {
  const [, y, z] = position.subarray(i * 3, i * 3 + 3);
  const [nx, ny, nz] = normal.subarray(i * 3, i * 3 + 3);
  // head, neck and chest and shoulder, seen from the side and facing right
  if (y > 1.38 && mesh.region[v] <= 4 && nx < 0.12) points.push([z, y, -nx, ny, nz]);
});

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

// Instrument readings: two columns of captions, each tied to the body by a hairline with one elbow.
import { h } from "./ui.js";

const NAMES = { brainstem: "Brainstem", brain: "Brain", head: "Head", neck: "Neck", chest: "Chest", abdomen: "Abdomen", stomach: "Stomach", arms: "Arms", legs: "Legs", feet: "Feet" };
const NS = "http://www.w3.org/2000/svg";
const REACH = 340; // how far a column stands from the middle of a wide stage
const RAIL = 120; // every elbow of a column sits on one line, this far in from its outer edge

export function initCallouts(stage, layer, svg, onPick) {
  const items = new Map();
  let anchors = [], width = 0, height = 0, frame = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  function item(id) {
    let it = items.get(id);
    if (it) return it;
    const count = h("span.count");
    const el = h("button.callout", { type: "button", "data-part": id, "aria-pressed": "false", onclick: () => onPick(id) }, h("i", {}, NAMES[id] || id), count);
    const line = document.createElementNS(NS, "polyline");
    line.dataset.part = id;
    svg.append(line);
    layer.append(el);
    it = { el, count, line, x: null, y: 0, shown: false };
    items.set(id, it);
    return it;
  }

  function layout() {
    const sides = [[], []];
    for (const a of anchors) {
      const it = item(a.id);
      const show = a.visible && a.count > 0;
      if (it.n !== a.count) {
        it.n = a.count;
        it.count.textContent = a.count;
        it.el.setAttribute("aria-label", `${NAMES[a.id] || a.id}, ${a.count}. Show these`);
        it.width = 0;
      }
      it.show = show;
      // Read once per text change, never per frame.
      it.el.classList.toggle("off", !show);
      it.line.classList.toggle("off", !show);
      if (!show) continue;
      it.width ||= it.el.offsetWidth;
      it.height ||= it.el.offsetHeight;
      it.ax = a.x;
      it.ay = a.y;
      // Hysteresis: a turning body must not make captions hop sides or tremble.
      if (it.side === undefined || Math.abs(a.x - width / 2) > 32) it.side = a.x < width / 2 ? 0 : 1;
      sides[it.side].push(it);
    }
    const edge = Math.max(width < 600 ? 8 : 24, width / 2 - REACH);
    for (const [side, list] of sides.entries()) {
      list.sort((a, b) => a.ay - b.ay);
      let min = 24;
      for (const it of list) {
        const want = Math.abs(it.ay - it.height / 2 - it.held) < 4 ? it.held : (it.held = it.ay - it.height / 2);
        it.ty = Math.max(min, want);
        min = it.ty + it.height + 4;
      }
      let max = height - 72 - (list[0]?.height ?? 0);
      for (const it of list.reverse()) { it.ty = Math.min(it.ty, max); max = it.ty - it.height - 4; }
      for (const it of list) {
        it.tx = side ? width - edge - it.width : edge;
        it.rail = side ? width - edge - RAIL : edge + RAIL;
        // Zoomed in, a part can lie outside its column; a leader would then run through the words.
        const inside = side ? it.ax > it.tx - 16 : it.ax < it.tx + it.width + 16;
        it.show = !inside;
        it.el.classList.toggle("off", inside);
        it.line.classList.toggle("off", inside);
      }
    }
    if (!frame) frame = requestAnimationFrame(step);
  }

  function step() {
    frame = 0;
    let moving = false;
    for (const it of items.values()) {
      if (!it.show) { it.x = null; continue; }
      const k = it.x === null || still.matches ? 1 : 0.25;
      it.x = it.x === null ? it.tx : it.x + (it.tx - it.x) * k;
      it.y = k === 1 ? it.ty : it.y + (it.ty - it.y) * k;
      if (Math.abs(it.tx - it.x) + Math.abs(it.ty - it.y) > 0.5) moving = true;
      it.el.style.transform = `translate(${it.x}px, ${it.y}px)`;
      const left = !it.side;
      const from = left ? it.x + it.width + 8 : it.x - 8;
      const elbow = left ? Math.max(from, Math.min(it.rail, it.ax)) : Math.min(from, Math.max(it.rail, it.ax));
      const y = Math.round(it.y + it.height / 2) + 0.5;
      it.line.setAttribute("points", `${from},${y} ${elbow},${y} ${it.ax},${it.ay}`);
    }
    if (moving) frame = requestAnimationFrame(step);
  }

  new ResizeObserver(([entry]) => {
    ({ width, height } = entry.contentRect);
    for (const it of items.values()) { it.width = it.height = 0; it.x = null; it.side = undefined; }
    layout();
  }).observe(stage);
  document.fonts.ready.then(() => { for (const it of items.values()) it.width = 0; layout(); });

  return (next) => { anchors = next; layout(); };
}

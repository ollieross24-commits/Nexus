// Atlas-plate captions: a button at the canvas margin and a thin leader line to the body.
import { h } from "./ui.js";

const NAMES = { brainstem: "Brainstem", brain: "Brain", neck: "Neck", chest: "Chest", abdomen: "Abdomen", stomach: "Stomach", arms: "Arms", legs: "Legs", feet: "Feet" };
const NS = "http://www.w3.org/2000/svg";
const GAP = 28;

export function initCallouts(stage, layer, svg, onPick) {
  const items = new Map();
  let anchors = [], width = 0, height = 0, frame = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  function item(id) {
    let it = items.get(id);
    if (it) return it;
    const count = h("span.count");
    const el = h("button.callout", { type: "button", onclick: () => onPick(id) }, h("i", {}, NAMES[id] || id), count);
    const line = document.createElementNS(NS, "polyline");
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("r", "2");
    svg.append(line, dot);
    layer.append(el);
    it = { el, count, line, dot, x: null, y: 0, shown: false };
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
        it.count.textContent = `, ${a.count}`;
        it.el.setAttribute("aria-label", `${NAMES[a.id] || a.id}, ${a.count}. Show these`);
        it.width = 0;
      }
      it.show = show;
      // Read once per text change, never per frame.
      it.el.classList.toggle("off", !show);
      it.line.classList.toggle("off", !show);
      it.dot.classList.toggle("off", !show);
      if (!show) continue;
      it.width ||= it.el.offsetWidth;
      it.ax = a.x;
      it.ay = a.y;
      // Hysteresis: a turning body must not make captions hop sides or tremble.
      if (it.side === undefined || Math.abs(a.x - width / 2) > 32) it.side = a.x < width / 2 ? 0 : 1;
      sides[it.side].push(it);
    }
    for (const [side, list] of sides.entries()) {
      list.sort((a, b) => a.ay - b.ay);
      let min = 56;
      for (const it of list) {
        const want = Math.abs(it.ay - 12 - it.held) < 4 ? it.held : (it.held = it.ay - 12);
        it.ty = Math.max(min, want);
        min = it.ty + GAP;
      }
      let max = height - 88;
      for (const it of list.reverse()) { it.ty = Math.min(it.ty, max); max = it.ty - GAP; }
      for (const it of list) it.tx = side ? width - it.width - 16 : 16;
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
      const elbow = left ? Math.min(from + 24, it.ax) : Math.max(from - 24, it.ax);
      it.line.setAttribute("points", `${from},${it.y + 12} ${elbow},${it.y + 12} ${it.ax},${it.ay}`);
      it.dot.setAttribute("cx", it.ax);
      it.dot.setAttribute("cy", it.ay);
    }
    if (moving) frame = requestAnimationFrame(step);
  }

  new ResizeObserver(([entry]) => {
    ({ width, height } = entry.contentRect);
    for (const it of items.values()) { it.width = 0; it.x = null; it.side = undefined; }
    layout();
  }).observe(stage);
  document.fonts.ready.then(() => { for (const it of items.values()) it.width = 0; layout(); });

  return (next) => { anchors = next; layout(); };
}

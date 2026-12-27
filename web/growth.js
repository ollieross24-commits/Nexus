// Growth: the body as it was at any moment, from the first file to now.
import { store } from "./core.js";
import { $, h, iconBtn, toast } from "./ui.js";
import { byRank, regionOf } from "/shared/anatomy.js";

const SECONDS = 14, STEPS = 48;
let ui = null; // the bar, built on first use
let files = [], steps = 1, open = false, timer = 0;

// Each step adds about as many files as the last: real folders have long empty stretches in time.
function collect() {
  const { notes, raw } = store.state;
  files = [
    ...notes.map((item) => ({ time: Date.parse(item.created) || item.mtime, item })),
    ...raw.map((item) => ({ time: item.mtime, item, raw: true })),
  ].sort((a, b) => a.time - b.time || (a.item.path < b.item.path ? -1 : 1));
  steps = Math.max(1, Math.min(STEPS, files.length));
}
const sizeAt = (step) => (steps < 2 ? files.length : 1 + Math.round(((files.length - 1) * step) / (steps - 1)));
const stepOf = (size) => (files.length < 2 ? 0 : Math.round(((Math.min(size, files.length) - 1) / (files.length - 1)) * (steps - 1)));

function draw() {
  const shown = files.slice(0, sizeAt(+ui.slider.value));
  // copies: region is the rank among the files of that moment
  const notes = shown.filter((f) => !f.raw).map((f) => ({ ...f.item })).sort(byRank);
  notes.forEach((n, rank) => (n.region = regionOf(rank, notes.length)));
  // a raw item stays in the stomach until the note digested from it exists
  const there = new Set(notes.map((n) => n.path));
  const raw = shown.filter((f) => f.raw).map(({ item }) => ({ ...item, note: there.has(item.note) ? item.note : null }));
  store.body.setData({ notes, raw }, { pace: SECONDS / steps });
  const date = new Date(shown.at(-1).time).toLocaleDateString(undefined, { dateStyle: "medium" });
  // the dots: a digested raw file is its note
  const dots = notes.length + raw.filter((r) => r.note === null).length;
  const count = `${dots.toLocaleString("en")} ${dots === 1 ? "file" : "files"}`;
  ui.date.textContent = date;
  ui.count.textContent = count;
  ui.slider.setAttribute("aria-valuetext", `${date}, ${count}`);
}

function pause() {
  clearTimeout(timer);
  timer = 0;
  ui.play.textContent = "Play";
}

function play() {
  if (timer) return pause();
  if (+ui.slider.value >= steps - 1) {
    ui.slider.value = 0;
    draw();
  }
  const slot = () => (SECONDS * 1000) / Math.max(1, steps - 1);
  const start = performance.now() - ui.slider.value * slot();
  ui.play.textContent = "Pause";
  // By the clock, so a body that is slow to lay out takes fewer steps and still ends on time.
  (function tick() {
    const step = Math.min(steps - 1, Math.floor((performance.now() - start) / slot()));
    if (step > +ui.slider.value) {
      ui.slider.value = step;
      draw();
    }
    if (step >= steps - 1) pause();
    else timer = setTimeout(tick, 40);
  })();
}

function build() {
  const button = h("button", { type: "button", onclick: play }, "Play");
  const slider = h("input", { type: "range", min: 0, step: 1, "aria-label": "Point in time", oninput: () => { pause(); draw(); } });
  const date = h("span"), count = h("span.count");
  const bar = h("div", { id: "growth-bar", role: "group", "aria-label": "Growth" },
    button, slider, h("div.when", {}, date, count), iconBtn("x", "Close growth", closeGrowth));
  bar.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    closeGrowth();
  });
  $("#views-bar").after(bar);
  return { bar, play: button, slider, date, count };
}

export function openGrowth() {
  if (!store.body) return toast("The body cannot be shown in this browser");
  if (open) ui.play.focus();
  else show();
}

/** The command: opens the bar and starts from the first file, unless the system asks for less motion. */
export function watchGrowth() {
  openGrowth();
  if (open && !timer && !matchMedia("(prefers-reduced-motion: reduce)").matches) play();
}

function show() {
  collect();
  if (!files.length) return toast("There are no files to grow from yet");
  ui ||= build();
  open = true;
  ui.bar.hidden = false;
  $("#views-bar").hidden = true;
  ui.slider.max = steps - 1;
  ui.slider.value = steps - 1;
  draw();
  ui.play.focus();
}

export function closeGrowth() {
  if (!open) return false;
  pause();
  open = false;
  ui.bar.hidden = true;
  $("#views-bar").hidden = false;
  store.body.setData(store.state);
  $("#growth").focus();
  return true;
}

/** New files while the bar is open: it owns what the body shows. False when it is closed. */
export function growthTake() {
  if (!open) return false;
  const atEnd = +ui.slider.value === steps - 1, had = sizeAt(+ui.slider.value);
  collect();
  if (!files.length) return closeGrowth();
  ui.slider.max = steps - 1;
  ui.slider.value = atEnd ? steps - 1 : stepOf(had);
  draw();
  return true;
}

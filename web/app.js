import { store, on, emit, api, pref, refresh, enc } from "./core.js";
import { $, h, icon, ask, closeMenu, toast, fail } from "./ui.js";
import { initSidebar, setFilter, clearFilter, setMode, render as renderSidebar } from "./sidebar.js";
import { initStomach, digestAll, runJobs, render as renderStomach } from "./stomach.js";
import { initNote, show, closeWide } from "./note.js";
import { openPalette } from "./palette.js";
import { initAsk, openAsk, askOpen } from "./ask.js";
import { initCallouts } from "./callouts.js";
import { openAccess, accessSummary, allowsPath, inLog } from "./access.js";
import { initActivity } from "./activity.js";
import { openChats, initChats } from "./chats.js";
import { connectAssistant } from "./assistants.js";
import { openGrowth, watchGrowth, closeGrowth, growthTake } from "./growth.js";
import { openSeals } from "./seals.js";

for (const el of document.querySelectorAll("[data-icon]")) el.prepend(icon(el.dataset.icon));
const narrow = matchMedia("(max-width: 899px)");
const canvas = $("#body");
let turning = pref("turn") !== "off" && !matchMedia("(prefers-reduced-motion: reduce)").matches;

/* Theme */
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  pref("theme", theme);
  $("#theme").replaceChildren(icon(theme === "dark" ? "sun" : "moon"));
  store.body?.setTheme(theme);
}
const toggleTheme = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
setTheme(pref("theme") || "dark");

// A caption on a turning body is a moving target, so hold still while one is pointed at or focused.
for (const [type, held] of [["pointerover", true], ["focusin", true], ["pointerout", false], ["focusout", false]]) {
  $("#callouts").addEventListener(type, () => store.body?.setAutoTurn(!held && turning));
}

/* Panels on small screens */
function go(where) {
  document.body.dataset.sheet = where;
  for (const b of $("#bar").children) b.setAttribute("aria-current", String(b.dataset.go === where));
  if (where === "stomach") setMode("stomach");
  if (where === "files") setMode("notes");
  if (where === "body" && (store.openPath || askOpen())) emit("close");
}

// Phones hide the tab row, so this is also how the Activity tab is reached there.
function openActivity() {
  if (narrow.matches) {
    if (store.openPath || askOpen()) emit("close");
    go("files");
  }
  setMode("activity");
}

/* Routing: the hash holds the open note, so reload returns to it and Back works. */
const hashPath = () => {
  const m = /^#note=(.+)$/.exec(location.hash);
  try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; }
};
on("open", (path) => {
  if (hashPath() === path) show(path);
  else location.hash = "note=" + enc(path);
});
on("close", () => {
  if (location.hash) history.pushState(null, "", location.pathname);
  show(null);
});
addEventListener("hashchange", () => show(hashPath()));
addEventListener("popstate", () => show(hashPath()));

/* Notes */
async function create(fields) {
  try {
    const note = await api("POST", "/api/note", fields);
    await refresh();
    history.pushState(null, "", "#note=" + enc(note.path));
    await show(note.path, { edit: true });
  } catch (e) { fail(e); }
}
async function newNote() {
  const title = await ask("New note", "Title", "", "Create");
  if (title) create({ title });
}
on("create", create);
on("show-stomach", () => { setMode("stomach"); if (narrow.matches) go("stomach"); });

/* Jobs */
let batch = new Set();
function drawJobs() {
  const jobs = store.state.jobs;
  const live = jobs.filter((j) => j.status === "queued" || j.status === "running");
  if (!live.length) batch = new Set();
  for (const j of live) batch.add(j.id);
  const box = $("#jobs");
  box.hidden = !live.length;
  if (!live.length) return;
  const done = jobs.filter((j) => batch.has(j.id) && !live.includes(j)).length;
  const verb = { digest: "Digesting", sort: "Sorting", rewrite: "Rewriting" }[live[0].kind] || "Working";
  $("#jobs-text").textContent = `${verb} ${Math.min(done + 1, batch.size)} of ${batch.size}`;
}
function takeJob(job) {
  const jobs = store.state.jobs;
  const at = jobs.findIndex((j) => j.id === job.id);
  if (at >= 0) jobs[at] = job;
  else jobs.push(job);
}
on("jobs", (jobs) => { jobs.forEach(takeJob); drawJobs(); renderStomach(); });
$("#jobs-cancel").addEventListener("click", () => api("POST", "/api/jobs/cancel", {}).then(refresh).catch(fail));

/* Server link */
let retry = 0;
on("down", (down) => {
  $("#down").hidden = !down;
  if (down && !retry) retry = setInterval(() => refresh().catch(() => {}), 2000);
  if (!down && retry) { clearInterval(retry); retry = 0; connect(); }
});
let events;
function connect() {
  events?.close();
  events = new EventSource("/api/events");
  events.addEventListener("state", () => refresh().catch(() => {}));
  events.addEventListener("job", (e) => emit("jobs", [JSON.parse(e.data)]));
  events.onopen = () => refresh().catch(() => {});
  events.onerror = () => refresh().catch(() => emit("down", true));
}

/* Body */
let dataKey = "";
function drawBody() {
  const { notes, raw } = store.state;
  $("#vault").textContent = store.state.vault || "Nexus";
  const recording = !!store.state.tracker?.on;
  document.title = (recording ? "Recording · " : "") + (store.state.vault ? `${store.state.vault} · Nexus` : "Nexus");
  $("#rec-btn").hidden = !recording;
  $("#access-btn").textContent = accessSummary();
  const isEmpty = !notes.length && !raw.length;
  $("#empty").hidden = !isEmpty;
  const files = notes.length + raw.length;
  $("#total").hidden = !files;
  $("#total").replaceChildren(h("b", {}, files.toLocaleString("en")), files === 1 ? "file" : "files");
  $("#stage").classList.toggle("is-empty", isEmpty);
  // Job progress also arrives as state; only real changes are worth re-laying out the body.
  const key = JSON.stringify([notes.map((n) => [n.path, n.importance, n.region, n.folder, n.links]), raw.map((r) => [r.path, r.note])]);
  if (store.body && key !== dataKey) {
    dataKey = key;
    if (!growthTake()) store.body.setData({ notes, raw });
  }
}

function pickRegion(id) {
  // the body knows who is where, also while Growth shows an earlier moment
  const paths = new Set(store.body.pathsIn(id));
  const label = id[0].toUpperCase() + id.slice(1);
  if (id === "stomach") {
    emit("show-stomach");
    store.body?.view("stomach");
    store.body?.setFocus(paths);
  } else {
    const active = setFilter({ key: "g:" + id, label, paths });
    if (active && narrow.matches) go("files");
  }
}

async function initBody() {
  const tip = $("#tip");
  const anchors = initCallouts($("#stage"), $("#callouts"), $("#leaders"), pickRegion);
  try {
    const { createBody } = await import("./body.js");
    store.body = await createBody(canvas, {
      onAnchors: anchors,
      onHover(item, at) {
        tip.hidden = !item;
        if (!item) return;
        const found = item.type === "note" ? store.byPath.get(item.path) : store.state.raw.find((r) => r.path === item.path);
        tip.replaceChildren(h("b", {}, found?.title || found?.name || item.path),
          h("span", {}, item.type === "raw" ? "Stomach" : found?.folder || "No folder"));
        const width = $("#stage").clientWidth;
        tip.style.transform = `translate(${Math.max(8, Math.min(at.x + 12, width - tip.offsetWidth - 8))}px, ${at.y + 12}px)`;
      },
      onSelect(item) {
        if (!item) return;
        if (item.type === "note") emit("open", item.path);
        else emit("show-stomach");
      },
    });
  } catch (e) {
    console.warn(e);
    const box = $("#body-error");
    box.textContent = `The body could not be drawn. ${e.message}`;
    box.hidden = false;
    $("#views-bar").hidden = true;
    return;
  }
  store.body.setTheme(document.documentElement.dataset.theme);
  // Whoever moves the camera to a named view, the control under the figure says which.
  const aim = store.body.view;
  const mark = (name) => {
    for (const b of document.querySelectorAll("[data-cam]")) b.setAttribute("aria-pressed", String(b.dataset.cam === name));
  };
  store.body.view = (name) => { mark(name); aim(name); };
  const pick = store.body.select;
  store.body.select = (path) => { if (path) mark(null); pick(path); };
  store.body.setAutoTurn(turning);
  $("#turn").textContent = turning ? "Turning on" : "Turning off";
  dataKey = "";
  drawBody();
  renderSidebar();
  store.body.select(store.openPath || null);
}

const view = (name) => { if (narrow.matches) go("body"); store.body?.view(name); };
function toggleTurn() {
  turning = !turning;
  pref("turn", turning ? "on" : "off");
  store.body?.setAutoTurn(turning);
  $("#turn").textContent = turning ? "Turning on" : "Turning off";
}

function grow(start = openGrowth) {
  if (narrow.matches) go("body");
  start();
}

function sortAll() {
  const paths = store.state.notes.map((n) => n.path).filter((p) => allowsPath(p) && !inLog(p));
  if (paths.length) runJobs("/api/organize", { paths, rewrite: false });
  else toast("AI is not allowed to read any of these notes", { label: "Change access", run: openAccess });
}

const commands = [
  { label: "New note", run: newNote },
  { label: "Ask", run: () => openAsk() },
  { label: "Digest all", run: () => { emit("show-stomach"); digestAll(); } },
  { label: "Sort all notes with AI", run: sortAll },
  { label: "Choose what AI can read", run: openAccess },
  { label: "Bring in chats", run: openChats },
  { label: "Connect an assistant", run: () => (store.state.access?.assistants ? connectAssistant() : openAccess()) },
  { label: "Activity", run: openActivity },
  { label: "Seals and timestamps", run: openSeals },
  { label: "Watch it grow", run: () => grow(watchGrowth) },
  { label: "Toggle theme", run: toggleTheme },
  { label: "View head", run: () => view("head") },
  { label: "View whole body", run: () => view("body") },
  { label: "Toggle turning", run: toggleTurn },
];

const palette = () => openPalette(commands, (question) => openAsk(question));

/* Keyboard */
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palette(); return; }
  if (document.querySelector("dialog[open]") || e.defaultPrevented) return;
  if (e.key === "Escape") {
    // Topmost first: menu, wide panel, note, sheet, filter.
    if (closeMenu() || closeWide()) return;
    if (store.openPath || askOpen()) { emit("close"); $("#list").focus(); }
    else if (narrow.matches && document.body.dataset.sheet !== "body") go("body");
    else if (!closeGrowth() && !clearFilter()) { store.body?.setFocus(null); document.activeElement.blur(); }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest("input, textarea, select, [contenteditable]")) return;
  if (e.key === "/") {
    e.preventDefault();
    if (narrow.matches) go("files");
    setMode("notes");
    $("#search").focus();
  } else if (e.key.toLowerCase() === "n") { e.preventDefault(); newNote(); }
  else if (e.key === "?") { e.preventDefault(); openAsk(); }
});

$("#new-note").addEventListener("click", newNote);
$("#empty-new").addEventListener("click", newNote);
$("#empty-raw").addEventListener("click", () => { emit("show-stomach"); $("#file").click(); });
$("#commands").addEventListener("click", palette);
$("#ask").addEventListener("click", () => openAsk());
$("#theme").addEventListener("click", toggleTheme);
$("#access-btn").addEventListener("click", openAccess);
$("#rec-btn").addEventListener("click", openActivity);
$("#turn").addEventListener("click", toggleTurn);
$("#growth").addEventListener("click", () => grow());
for (const b of document.querySelectorAll("[data-cam]")) b.addEventListener("click", () => store.body?.view(b.dataset.cam));
for (const b of $("#bar").children) b.addEventListener("click", () => go(b.dataset.go));
on("opened", (path) => { if (path) $("#tip").hidden = true; else if (narrow.matches) go(document.body.dataset.sheet || "body"); });

initSidebar();
initStomach();
initChats();
initNote();
initAsk();
initActivity();
on("state", () => { drawBody(); drawJobs(); });
go("body");
refresh().then(() => show(hashPath())).catch(() => emit("down", true));
connect();
initBody();

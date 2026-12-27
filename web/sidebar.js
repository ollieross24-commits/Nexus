import { store, on, emit, api, pref } from "./core.js";
import { $, h, virtualList, fail } from "./ui.js";
import { rank } from "./fuzzy.js";

const REGIONS = [["brain", "Brain"], ["brainstem", "Brainstem"], ["body", "Body"]];
let view = pref("view") || "regions";
let filter = null; // {label, paths:Set, key}
let hits = null;   // full text results for the current query
let list;
const closed = new Set(JSON.parse(pref("closed") || "[]"));
const searchInput = () => $("#search");
export const folders = () => [...new Set(store.state.notes.map((n) => n.folder).filter(Boolean))].sort();

export function setFilter(next) {
  filter = next && next.key !== filter?.key ? next : null;
  render();
  return !!filter;
}
export const clearFilter = () => {
  if (!filter && !searchInput().value) return false;
  filter = null;
  searchInput().value = "";
  hits = null;
  render();
  return true;
};

export function setMode(mode) {
  for (const tab of $("#modes").children) {
    const sel = tab.dataset.mode === mode;
    tab.setAttribute("aria-selected", String(sel));
    tab.tabIndex = sel ? 0 : -1;
    $(`#${tab.dataset.mode}-mode`).hidden = !sel;
  }
  document.body.dataset.mode = mode;
}

const noteRow = (n, level, extra) => ({ key: n.path, label: n.title, level, run: () => emit("open", n.path), ...extra });
// Activating a group opens or closes it, unless it has a job of its own; then the arrow and arrow keys do.
const groupRow = (key, label, count, level = 0, run) => {
  const expanded = !closed.has(key);
  const toggle = () => {
    expanded ? closed.add(key) : closed.delete(key);
    pref("closed", JSON.stringify([...closed]));
    render();
  };
  return { key, label, level, expanded, meta: count, toggle, run: run || toggle };
};
// Choosing a folder's name lights its files on the body. The list keeps every folder, to choose the next.
function lightFolder(path) {
  closed.delete("f:" + path);
  const paths = new Set(store.state.notes.filter((n) => n.folder === path || n.folder.startsWith(path + "/")).map((n) => n.path));
  setFilter({ key: "f:" + path, label: path, paths, keepList: true });
}
const byWeight = (a, b) => b.importance - a.importance || a.title.localeCompare(b.title);

function regionRows(notes) {
  return REGIONS.flatMap(([id, label]) => {
    const inside = notes.filter((n) => n.region === id).sort(byWeight);
    const head = groupRow("r:" + id, label, inside.length);
    return head.expanded ? [head, ...inside.map((n) => noteRow(n, 1))] : [head];
  });
}

function folderRows(notes) {
  const root = { dirs: new Map(), notes: [], count: 0 };
  for (const n of notes) {
    let node = root;
    for (const part of n.folder ? n.folder.split("/") : []) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), notes: [], count: 0 });
      node = node.dirs.get(part);
      node.count++;
    }
    node.notes.push(n);
  }
  const out = [];
  (function walk(node, prefix, level) {
    for (const [name, child] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      const path = prefix + name;
      const head = groupRow("f:" + path, name, child.count, level, () => lightFolder(path));
      head.lit = filter?.key === head.key;
      out.push(head);
      if (head.expanded) walk(child, prefix + name + "/", level + 1);
    }
    for (const n of node.notes.sort((a, b) => a.title.localeCompare(b.title))) out.push(noteRow(n, level));
  })(root, "", 0);
  return out;
}

function searchRows(query, notes) {
  const seen = new Set();
  const rows = rank(query, notes, (n) => n.title).map((n) => (seen.add(n.path), noteRow(n, 0, { sub: n.folder || n.excerpt })));
  for (const hit of hits || []) {
    const n = store.byPath.get(hit.path);
    if (n && !seen.has(n.path) && (!filter || filter.paths.has(n.path))) rows.push(noteRow(n, 0, { sub: hit.snippet }));
  }
  return rows;
}

function chips() {
  const tags = new Map();
  for (const n of store.state.notes) for (const t of n.tags) tags.set(t, (tags.get(t) || 0) + 1);
  const chip = ([t, count]) => h("button.chip", {
    type: "button", "aria-pressed": String(filter?.key === "t:" + t),
    onclick: () => setFilter({ key: "t:" + t, label: t, paths: new Set(store.state.notes.filter((n) => n.tags.includes(t)).map((n) => n.path)) }),
  }, t, h("span.count", {}, String(count)));

  $("#tags").replaceChildren(...[...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 100).map(chip));
  $("#tags-box").hidden = !tags.size;
}

export function render() {
  const query = searchInput().value.trim();
  let notes = store.state.notes;
  // A filter made from notes that have since changed keeps its path set until cleared.
  if (filter && (query || !filter.keepList || view !== "folders")) notes = notes.filter((n) => filter.paths.has(n.path));
  const selected = store.openPath;
  if (query) list.set(searchRows(query, notes), { height: 48, selected });
  else list.set(view === "folders" ? folderRows(notes) : regionRows(notes), { selected });
  for (const b of $("#views").children) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  $("#views").hidden = !!query;
  $("#filter").hidden = !filter;
  $("#filter-label").textContent = filter?.label || "";
  chips();
  for (const el of document.querySelectorAll("[data-part]")) {
    const on = filter?.key === "g:" + el.dataset.part;
    el.classList.toggle("on", on);
    if (el.tagName === "BUTTON") el.setAttribute("aria-pressed", String(on));
  }
  // The sources of an answer stay lit until the panel closes; a filter or search takes over meanwhile.
  store.body?.setFocus(filter ? filter.paths : query ? new Set(searchRows(query, notes).map((r) => r.key)) : store.askFocus ?? null);
}

export function initSidebar() {
  list = virtualList($("#list"), { role: "tree", label: "Notes" });
  for (const tab of $("#modes").children) tab.addEventListener("click", () => setMode(tab.dataset.mode));
  $("#modes").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const tabs = [...$("#modes").children];
    const at = tabs.findIndex((t) => t.tabIndex === 0);
    const next = tabs[(at + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    setMode(next.dataset.mode);
    next.focus();
  });
  for (const b of $("#views").children) b.addEventListener("click", () => { view = b.dataset.view; pref("view", view); render(); });
  $("#filter-clear").addEventListener("click", clearFilter);
  let timer;
  searchInput().addEventListener("input", () => {
    hits = null;
    render();
    clearTimeout(timer);
    const q = searchInput().value.trim();
    if (q.length > 1) timer = setTimeout(async () => {
      try {
        const found = await api("GET", "/api/search?q=" + encodeURIComponent(q));
        if (q === searchInput().value.trim()) { hits = found; render(); }
      } catch (e) { fail(e); }
    }, 200);
  });
  searchInput().addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter") { e.preventDefault(); $("#list").focus(); }
  });
  setMode("notes");
  on("state", render);
  on("opened", render);
}

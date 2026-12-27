// The note panel: reading view, properties, and the autosaving editor.
import { store, on, emit, api, pref, refresh, enc, rawUrl } from "./core.js";
import { $, h, iconBtn, menu, ask, dialog, toast, fail } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { runJobs } from "./stomach.js";
import { openVersions } from "./versions.js";
import { folders } from "./sidebar.js";
import { allowsPath, inLog, explain } from "./access.js";
import { sealedRow, refreshSealed, saveProof, publicOn } from "./seals.js";
import { rankOf, regionOf } from "/shared/anatomy.js";

// One session per open note, so a save that finishes late still writes to the right file.
let s = null;
let wide = false;
let token = 0;
const panel = () => $("#note");

const draftKey = (path) => `draft.${store.state.vault}:${path}`;
const keepDraft = (x) => pref(draftKey(x.note.path), x.text);
const dropDraft = (path) => localStorage.removeItem("nexus." + draftKey(path));
const dirty = (x) => x && x.text !== x.note.text;

function setStatus(x, text) {
  x.status = text;
  if (x === s && x.statusEl) x.statusEl.textContent = text;
}

async function write(x) {
  if (x.conflict) return false;
  if (!dirty(x)) return true;
  const text = x.text;
  setStatus(x, "Saving");
  try {
    x.note = await api("PUT", "/api/note", { path: x.note.path, text, version: x.note.version });
    // The server may normalise the file; adopt that only when nothing was typed meanwhile.
    if (x.text === text) {
      x.text = x.note.text;
      if (x === s && x.area && x.area.value !== x.text) x.area.value = x.text;
    }
    dropDraft(x.note.path);
    setStatus(x, "Saved");
    return true;
  } catch (e) {
    keepDraft(x);
    if (e.status === 409) { x.conflict = "This note changed on disk"; setStatus(x, "Not saved"); if (x === s) render(); }
    else setStatus(x, `Not saved. ${e.message}`);
    return false;
  }
}

/** Saves what is typed. False means the text is only in the local draft. */
export function flush(x = s) {
  if (!x) return Promise.resolve(true);
  clearTimeout(x.timer);
  return (x.chain = x.chain.then(() => write(x)));
}

async function load(x) {
  x.note = await api("GET", "/api/note?path=" + enc(x.note.path));
  x.text = x.note.text;
  x.conflict = null;
  dropDraft(x.note.path);
  setStatus(x, "");
  if (x === s) render();
}
async function keepMine(x) {
  try {
    const fresh = await api("GET", "/api/note?path=" + enc(x.note.path));
    x.note.version = fresh.version;
    x.note.text = fresh.text;
    x.conflict = null;
    if (await flush(x)) render();
  } catch (e) { fail(e); }
}

export async function show(path, { edit } = {}) {
  if (s?.note.path === path) { if (path) panel().hidden = false; return; }
  const mine = ++token;
  const old = s;
  if (old && !(await flush(old))) toast(`Unsaved text for ${old.note.title} is kept and will return when you open it`);
  if (mine !== token) return;
  let note = null;
  if (path) try { note = await api("GET", "/api/note?path=" + enc(path)); } catch (e) { fail(e); }
  if (mine !== token) return;
  s = note && { note, text: note.text, editing: !!edit, conflict: null, status: "", chain: Promise.resolve(true) };
  if (s) {
    const draft = pref(draftKey(path));
    if (draft !== null && draft !== note.text) Object.assign(s, { text: draft, editing: true, conflict: "You have unsaved text from earlier" });
    else dropDraft(path);
  }
  store.openPath = s?.note.path || null;
  render();
  panel().scrollTop = 0;
  store.body?.select(store.openPath);
  if (!store.openPath && old) store.body?.view("body");
  emit("opened", store.openPath);
  if (s?.editing) s.area.focus();
  else if (s) panel().focus({ preventScroll: true });
}

/** Changes properties or location, after saving the editor so the server edits the latest text. */
function patch(fields) {
  const x = s;
  if (!x) return;
  return (x.chain = x.chain.then(async () => {
    if (!(await write(x))) { toast("Resolve the unsaved text first"); return false; }
    try {
      const before = x.note.path;
      x.note = await api("PATCH", "/api/note", { path: before, ...fields });
      x.text = x.note.text;
      if (x === s && x.note.path !== before) {
        store.openPath = x.note.path;
        history.replaceState(history.state, "", "#note=" + enc(x.note.path));
      }
      await refresh();
      if (x === s) { render(); store.body?.select(x.note.path); }
      return true;
    } catch (e) { fail(e); render(); return false; }
  }));
}

async function rename() {
  const name = await ask("Rename", "File name", s.note.path.split("/").pop().replace(/\.md$/, ""), "Rename");
  if (name) patch({ name });
}
async function move() {
  const options = h("datalist", { id: "folder-options" }, folders().map((f) => h("option", { value: f })));
  const input = h("input.input", { value: s.note.folder, "aria-label": "Folder", autocomplete: "off" });
  input.setAttribute("list", "folder-options");
  const res = await dialog({
    title: "Move to folder",
    body: [h("label.stack", {}, "Folder, empty for the top level", input, options)],
    actions: [{ label: "Cancel", value: "" }, { label: "Move", value: "ok", primary: true }],
    onopen: () => input.select(),
  });
  if (res === "ok") patch({ folder: input.value.trim() });
}
async function ai(rewrite) {
  const path = s.note.path;
  if (inLog(path)) return explain("Not for the Activity log", "AI does not sort or rewrite the Activity log. Access only decides whether it can read it when you ask a question.");
  if (!allowsPath(path)) return explain("AI cannot read this note", "Its section is turned off under AI access, so it is never sent.");
  if (await flush()) runJobs("/api/organize", { paths: [path], rewrite });
}
async function older() {
  const { path } = s.note;
  if (!(await flush())) return toast("Resolve the unsaved text first");
  openVersions(path);
}
async function prove() {
  const { path } = s.note;
  if (!(await flush())) return toast("Resolve the unsaved text first");
  saveProof(path);
}
async function remove() {
  const x = s;
  if (!(await flush(x))) return toast("Resolve the unsaved text first");
  try {
    const { path, title } = x.note;
    const { trash } = await api("DELETE", "/api/note?path=" + enc(path));
    x.conflict = null;
    x.text = x.note.text;
    emit("close");
    await refresh();
    toast(`Deleted ${title}`, { label: "Undo", run: async () => {
      try {
        const back = await api("POST", "/api/restore", { trash });
        await refresh();
        emit("open", back.path);
      } catch (e) { fail(e); }
    } });
  } catch (e) { fail(e); }
}

const ordinal = (n) => n + (["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th");
// Where the note sits, or would sit at another score.
function where(n, importance = n.importance) {
  const { notes } = store.state;
  const rank = rankOf(notes, n.path, importance);
  const region = { brain: "Brain", brainstem: "Brainstem", body: "Body" }[regionOf(rank, notes.length)];
  return `${n.pinned || importance !== n.importance ? "" : "Automatic. "}${region}, ${ordinal(rank + 1)} of ${notes.length}`;
}

function properties(n) {
  const tagInput = h("input.tag-input", { placeholder: "Add tag", "aria-label": "Add tag", "data-f": "tag", autocomplete: "off" });
  tagInput.addEventListener("keydown", (e) => {
    const t = tagInput.value.trim().replace(/^#/, "");
    if (e.key === "Enter" && t && !n.tags.includes(t)) patch({ tags: [...n.tags, t] });
  });
  const words = h("output", { id: "imp-words" }, where(n));
  const slider = h("input", {
    type: "range", min: 0, max: 100, step: 1, value: n.importance, "data-f": "imp",
    "aria-label": "Importance", "aria-describedby": "imp-words",
    oninput: () => { words.textContent = where(n, +slider.value); num.textContent = slider.value; },
    onchange: () => patch({ importance: +slider.value }),
  });
  const num = h("span.figure", {}, String(n.importance));
  const prop = (name, ...value) => [h("dt", {}, name), h("dd", {}, ...value)];
  return h("dl.props", {},
    prop("Folder", n.folder || "No folder"),
    prop("Tags", h("div.chips", {}, n.tags.map((t) => h("span.tag", {}, t, iconBtn("x", `Remove tag ${t}`, () => patch({ tags: n.tags.filter((o) => o !== t) })))), tagInput)),
    prop("Importance", h("div.importance", {},
      h("div.head", {}, num, n.pinned && h("button.link", { "data-f": "auto", onclick: () => patch({ importance: null }) }, "Automatic")),
      slider,
      words)),
    prop("Sealed", sealedRow(n.path)),
    n.source && prop("Source", h("a", { href: rawUrl(n.source), target: "_blank", rel: "noopener noreferrer" }, n.source)),
    n.backlinks.length > 0 && prop("Linked from", h("ul", {}, n.backlinks.map((p) => h("li", {}, noteLink(p))))));
}
const noteLink = (p) => h("button.link", { onclick: () => emit("open", p) }, store.byPath.get(p)?.title || p);

function linkList(title, paths) {
  if (!paths.length) return null;
  return h("section.links", {}, h("h3", {}, title, h("span.count", {}, String(paths.length))),
    h("ul", {}, paths.map((p) => h("li", {}, noteLink(p)))));
}

function render() {
  const el = panel();
  el.hidden = !s;
  $("#app").classList.toggle("reading", !!s);
  $("#app").classList.toggle("wide", !!s && wide);
  if (!s) { el.replaceChildren(); return; }
  const n = s.note;
  const focused = el.contains(document.activeElement) ? document.activeElement : null;
  const key = focused?.dataset.f;
  const caret = focused === s.area ? [s.area.selectionStart, s.area.selectionEnd, s.area.scrollTop] : null;
  el.tabIndex = -1;
  el.classList.toggle("editing", s.editing);

  s.statusEl = h("span.saved", { role: "status" }, s.status);
  const more = iconBtn("more", "Note actions", () => menu(more, [
    { label: "Rename", run: rename },
    { label: "Move to folder", run: move },
    { label: "Older versions", run: older },
    ...(publicOn ? [{ label: "Save proof", run: prove }] : []),
    { label: "Sort with AI", run: () => ai(false) },
    { label: "Rewrite with AI", hint: "The old version is kept in .nexus/history", run: () => ai(true) },
    { label: "Delete", run: remove },
  ]), { "aria-haspopup": "menu", "aria-expanded": "false", "data-f": "more" });
  const head = h("header.note-head", {},
    // Opened from an answer: the browser's Back does the same.
    history.state?.ask && h("button.btn.small", { "data-f": "back", onclick: () => history.back() }, "Back"),
    h("button.btn.small", { "data-f": "edit", onclick: async () => {
      if (s.editing) {
        if (s.conflict || !(await flush())) return;
        s.editing = false;
        await refresh();
      } else s.editing = true;
      render();
      (s.editing ? s.area : panel().querySelector('[data-f="edit"]')).focus();
    } }, s.editing ? "Done" : "Edit"),
    s.statusEl,
    iconBtn(wide ? "shrink" : "expand", wide ? "Narrow panel" : "Reading width", () => { wide = !wide; render(); }, { "data-f": "wide" }),
    more,
    iconBtn("x", "Close note", () => emit("close"), { "data-f": "close" }));

  const conflict = s.conflict && h("div.conflict", { role: "alert" },
    h("p", {}, `${s.conflict}. Your text is still here.`),
    h("div.row", {},
      h("button.btn.small", { onclick: () => load(s).catch(fail) }, "Load the file from disk"),
      h("button.btn.small.primary", { onclick: () => keepMine(s) }, "Keep mine")));

  const title = h("div.title", {}, h("h2", {}, n.title), h("p.path", {}, n.path),
    n.created && h("p.source", {}, "Written " + new Date(n.created).toLocaleDateString(undefined, { dateStyle: "long" })));
  let content;
  s.area = null;
  if (s.editing) {
    const x = s;
    x.area = h("textarea.editor", { value: x.text, "aria-label": `Text of ${n.title}`, spellcheck: true, "data-f": "area" });
    x.area.addEventListener("input", () => {
      x.text = x.area.value;
      if (x.conflict) return keepDraft(x);
      setStatus(x, "Editing");
      clearTimeout(x.timer);
      x.timer = setTimeout(() => flush(x).then(() => refresh().catch(() => {})), 800);
    });
    x.area.addEventListener("blur", () => { if (x.area?.isConnected && dirty(x)) flush(x); });
    content = [title, x.area];
  } else {
    content = [
      title,
      properties(n),
      h("article.md", {}, renderMarkdown(n)),
      linkList("Links", n.links),
    ];
  }
  const top = el.scrollTop;
  el.replaceChildren(head, h("div.note-body", {}, conflict, content));
  el.scrollTop = top;
  if (key) el.querySelector(`[data-f="${key}"]`)?.focus({ preventScroll: true });
  if (caret && s.area) { s.area.setSelectionRange(caret[0], caret[1]); s.area.scrollTop = caret[2]; }
}

// Follow changes made outside the panel: another editor, a sort job, a rename elsewhere.
async function sync() {
  const x = s;
  if (!x || x.conflict || dirty(x)) return;
  // A sort or rewrite may move the file: wait for it, then follow instead of closing on the reader.
  const job = store.state.jobs.findLast((j) => j.path === x.note.path && j.kind !== "digest");
  if (job?.status === "queued" || job?.status === "running") return;
  if (job?.note && job.note !== x.note.path) {
    if (!store.byPath.has(job.note)) return;
    x.note.path = store.openPath = job.note;
    history.replaceState(history.state, "", "#note=" + enc(job.note));
  } else if (!store.byPath.has(x.note.path)) return emit("close");
  try {
    const fresh = await api("GET", "/api/note?path=" + enc(x.note.path));
    if (x !== s || dirty(x)) return;
    const meta = (n) => JSON.stringify([n.version, n.title, n.tags, n.importance, n.pinned, n.links, n.backlinks]);
    if (meta(fresh) === meta(x.note)) {
      // Other notes moving can change this one's rank without touching it.
      const words = $("#imp-words");
      if (words) words.textContent = where(x.note);
      refreshSealed(); // a seal or a block can arrive without the note changing
      return;
    }
    x.note = fresh;
    x.text = fresh.text;
    render();
  } catch { /* the next state event tries again */ }
}

export function initNote() {
  // The Mac app awaits this before it quits, reloads or changes folder.
  window.nexusSave = () => flush();
  const follow = () => { if (s) s.chain = s.chain.then(async () => { await sync(); return true; }); };
  on("state", follow);
  on("jobs", follow);
  addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (s?.editing) flush().then(() => refresh().catch(() => {}));
    }
  });
  addEventListener("pagehide", () => {
    if (!dirty(s)) return;
    keepDraft(s);
    // keepalive bodies are capped at 64 KB; a larger file stays in the draft and is offered on reload.
    if (!s.conflict && s.text.length < 20000) api("PUT", "/api/note", { path: s.note.path, text: s.text, version: s.note.version }, { keepalive: true }).catch(() => {});
  });
  addEventListener("beforeunload", (e) => { if (dirty(s)) e.preventDefault(); });
}
export const closeWide = () => { if (!wide) return false; wide = false; render(); return true; };

// Ask your notes: the question, the wait and the answer, shown in the right-hand panel.
import { store, on, emit, api, refresh, enc, plural } from "./core.js";
import { $, h, iconBtn, fail } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { consent } from "./stomach.js";
import { show } from "./note.js";
import { render as renderSidebar } from "./sidebar.js";

// Only the last question and answer, and only while the page is open.
let question = "", result = null, error = "", status = "", saved = null;
let request = null;

export const askOpen = () => location.hash === "#ask";

function light(paths) {
  store.askFocus = paths?.length ? new Set(paths) : null;
  renderSidebar();
}

export async function openAsk(text) {
  if (text) {
    cancel();
    question = text;
    result = null;
    error = "";
  }
  if (!askOpen()) history.pushState(null, "", "#ask");
  await show(null); // saves and closes an open note, then "opened" draws this panel
  if (text) send();
}

function cancel() {
  request?.abort();
  request = null;
  status = "";
}

// A note opened from here gets a Back button, and Back returns to the answer.
function openNote(path) {
  history.pushState({ ask: true }, "", "#note=" + enc(path));
  show(path);
}

async function stream(q, signal, onStep) {
  let res;
  try {
    res = await fetch("/api/ask", { method: "POST", headers: { "X-Nexus": "1", "Content-Type": "application/json" }, body: JSON.stringify({ question: q }), signal });
  } catch (e) {
    if (signal.aborted) throw e;
    emit("down", true);
    throw new Error("Nexus is not reachable");
  }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ done: true }));
    if (done) throw new Error("The answer was cut off. Try again.");
    const lines = (buffer + value).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const data = JSON.parse(line);
      if (data.error) throw new Error(data.error);
      if (data.answer !== undefined) return data;
      onStep(data);
    }
  }
}

// The answer when there is one, else the question field.
const focusPanel = () => ($("#note .answer .md") || $("#ask-input"))?.focus({ preventScroll: true });

function setStatus(text) {
  status = text;
  const el = $("#ask-status");
  if (el) el.textContent = text;
}

async function send() {
  const q = question.trim();
  if (!q || request || !(await consent(true)) || request) return;
  const mine = (request = new AbortController());
  result = saved = null;
  error = "";
  status = "Choosing notes";
  light(null);
  if (askOpen()) render();
  try {
    const data = await stream(q, mine.signal, (s) => setStatus(s.step === "reading" ? `Reading ${plural(s.count, "note")}` : "Choosing notes"));
    if (request !== mine) return;
    result = data;
  } catch (e) {
    if (request !== mine) return;
    error = e.message;
  }
  request = null;
  status = "";
  // While another note is being read the answer waits; Back or the Ask button shows it.
  if (!askOpen()) return;
  render();
  light(result?.sources);
  focusPanel();
}

async function save() {
  if (saved) return openNote(saved);
  try {
    const note = await api("POST", "/api/note", { title: question.trim().replace(/\s+/g, " "), body: result.answer, tags: ["answer"] });
    saved = note.path;
    await refresh();
    openNote(saved);
  } catch (e) { fail(e); }
}

function another() {
  question = "";
  result = null;
  error = "";
  light(null);
  render();
  $("#ask-input").focus();
}

function answerView() {
  const body = renderMarkdown({ body: result.answer, folder: "" });
  const article = h("article.md", { tabIndex: -1, "aria-label": "Answer" }, body);
  // Links in the answer behave like the source list, so Back works from them too.
  article.addEventListener("click", (e) => {
    const a = e.target.closest("a.wiki:not(.missing)");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    openNote(decodeURIComponent(a.hash.slice("#note=".length)));
  }, true);
  return h("div.answer", {},
    article,
    result.partial && h("p.muted", {}, "Your vault is too big to read at once, so this answer used the closest notes."),
    result.sources.length > 0 && h("section.links", {}, h("h3", {}, "Sources", h("span.count", {}, String(result.sources.length))),
      h("ul", {}, result.sources.map((p) => h("li", {}, h("button.link", { type: "button", onclick: () => openNote(p) }, store.byPath.get(p)?.title || p))))),
    h("div.row", {},
      h("button.btn.small", { type: "button", onclick: save }, saved ? "Open saved note" : "Save as note"),
      h("button.btn.small", { type: "button", onclick: another }, "Ask another")));
}

function render() {
  const el = $("#note");
  const input = h("textarea", { id: "ask-input", value: question, rows: 3, maxLength: 2000, "aria-label": "Question", placeholder: "What do you want to know?" });
  const button = h("button.btn.primary", { type: "submit", disabled: !!request || !question.trim() }, "Send");
  input.addEventListener("input", () => { question = input.value; button.disabled = !!request || !question.trim(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  el.hidden = false;
  el.tabIndex = -1;
  el.setAttribute("aria-label", "Ask your notes");
  el.classList.remove("editing");
  $("#app").classList.add("reading");
  el.replaceChildren(
    h("header.note-head", {}, h("span.saved"), iconBtn("x", "Close", () => emit("close"))),
    h("div.note-body", {},
      h("div.title", {}, h("h2", {}, "Ask your notes")),
      h("form.ask-form", { onsubmit: (e) => { e.preventDefault(); send(); } }, input, button),
      h("p.ask-status", { id: "ask-status", role: "status", "aria-live": "polite" }, status),
      error && h("p.error", { role: "alert" }, error),
      result && answerView()));
  el.scrollTop = 0;
}

export function initAsk() {
  on("opened", (path) => {
    if (!path && askOpen()) {
      render();
      light(result?.sources);
      focusPanel();
      return;
    }
    $("#note").setAttribute("aria-label", "Note");
    if (path) return;
    // The panel closed: stop a question still being answered and let the body light up again.
    cancel();
    if (store.askFocus) light(null);
  });
}

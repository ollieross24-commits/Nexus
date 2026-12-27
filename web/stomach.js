// Raw items: adding (drop, pick, paste), listing, digesting, and the consent gate for every AI call.
import { store, on, emit, api, pref, refresh, rawUrl, enc, plural } from "./core.js";
import { $, h, icon, iconBtn, dialog, toast, fail } from "./ui.js";
import { allows, openAccess } from "./access.js";

const KINDS = [["link", "Links"], ["pdf", "PDFs"], ["image", "Images"], ["text", "Text"], ["file", "Files"]];
const PAGE = 100;
const shown = {};
let digestedOpen = false;
const uploads = [];

const latestJob = (path) => store.state.jobs.findLast((j) => j.path === path);
const active = (j) => j && (j.status === "queued" || j.status === "running");
export const pending = () => store.state.raw.filter((r) => !r.note && !active(latestJob(r.path)));

/** Resolves true when an AI request may be sent. Asking sends more than what was chosen, so it is agreed to separately. */
export async function consent(asking = false) {
  const { provider, writeModel, sortModel } = store.state.ai;
  if (!provider) {
    await dialog({
      title: "AI is off",
      body: [h("p", {}, "To turn it on, install Claude Code and sign in, or set ANTHROPIC_API_KEY. Then restart Nexus.")],
      actions: [{ label: "Close", value: "", primary: true }],
    });
    return false;
  }
  const key = `consent.${asking ? "ask." : ""}${provider}`;
  if (pref(key)) return true;
  const via = provider === "claude-cli" ? "using your Claude Code sign-in" : "using your Anthropic API key";
  const res = await dialog({
    title: "Send to Anthropic?",
    body: [
      h("p", {}, asking
        ? `Your question goes to Anthropic, ${via}, with a short list of the notes in the sections you allow (title, folder, tags and first words). The notes that may answer it are then sent whole, and a very long day of the Activity log is cut down first. Nothing from other sections is listed or sent.`
        : `What you choose goes to Anthropic, ${via}. For most files that is their text. Images and scanned PDFs are sent whole.`),
      h("p.muted", {}, asking
        ? `Choosing notes uses ${sortModel}. Answering uses ${writeModel}. Nothing is sent until you press a button like this one.`
        : `Writing uses ${writeModel}. Naming, sorting and tagging use ${sortModel}. Nothing is sent until you press a button like this one.`),
    ],
    actions: [{ label: "Cancel", value: "" }, { label: "Send", value: "ok", primary: true }],
  });
  if (res !== "ok") return false;
  pref(key, "yes");
  return true;
}

export async function runJobs(url, body) {
  if (!(await consent())) return;
  try {
    const { jobs } = await api("POST", url, body);
    emit("jobs", jobs);
    await refresh();
  } catch (e) { fail(e); }
}
export function digest(paths) {
  if (!paths.length) return toast("Nothing to digest");
  if (!allows("raw")) return toast("AI is not allowed to read the stomach", { label: "Change access", run: openAccess });
  return runJobs("/api/digest", { paths });
}
export const digestAll = () => digest(pending().map((r) => r.path));

function upload(file) {
  const item = { name: file.name, progress: 0, error: "" };
  uploads.push(item);
  const send = () => {
    item.error = "";
    drawUploads();
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/raw?name=" + enc(file.name));
    xhr.setRequestHeader("X-Nexus", "1");
    xhr.upload.onprogress = (e) => { item.progress = e.loaded / e.total; drawUploads(); };
    xhr.onload = () => {
      if (xhr.status < 300) { uploads.splice(uploads.indexOf(item), 1); refresh(); }
      else try { item.error = JSON.parse(xhr.responseText).error; } catch { item.error = `Upload failed (${xhr.status})`; }
      drawUploads();
    };
    xhr.onerror = () => { item.error = "Upload failed. Nexus is not reachable"; drawUploads(); };
    xhr.send(file);
  };
  item.retry = send;
  if (file.size > 100 * 1024 * 1024) { item.error = "Larger than 100 MB"; item.retry = null; drawUploads(); }
  else send();
}

function drawUploads() {
  $("#uploads").replaceChildren(...uploads.map((u) => h("div.upload", {},
    h("span.name", { title: u.name }, u.name),
    u.error ? h("span.error", {}, u.error) : h("progress", { max: 1, value: u.progress, "aria-label": `Uploading ${u.name}` }),
    u.error && u.retry && iconBtn("retry", "Retry", u.retry),
    u.error && iconBtn("x", "Dismiss", () => { uploads.splice(uploads.indexOf(u), 1); drawUploads(); }))));
}

export function addFiles(files) {
  emit("show-stomach");
  [...files].forEach(upload);
}

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s);
export async function addText(value) {
  const text = value.trim();
  if (!text) return;
  emit("show-stomach");
  const words = text.split(/\s+/);
  if (words.every(isUrl)) for (const url of words) await api("POST", "/api/raw/link", { url });
  else await api("POST", "/api/raw/text", { text });
  await refresh();
}

export const size = (n) => n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1000)} kB` : `${(n / 1e6).toFixed(1)} MB`;
const domain = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

async function remove(raw) {
  try {
    const { trash } = await api("DELETE", "/api/raw?path=" + enc(raw.path));
    await refresh();
    toast(`Deleted ${raw.name}`, { label: "Undo", run: () => api("POST", "/api/restore", { trash }).then(refresh).catch(fail) });
  } catch (e) { fail(e); }
}

function row(r) {
  const job = latestJob(r.path);
  let status;
  if (active(job)) status = h("span.state.running", {}, job.status === "queued" ? "Queued" : job.step || "Working");
  else if (r.note) status = h("button.link", { onclick: () => emit("open", r.note) }, "Digested");
  else if (job?.status === "failed") status = h("span.state.error", {}, `Failed. ${job.error || ""}`);
  else status = h("span.state", {}, "Undigested");
  const canDigest = !r.note && !active(job);
  return h("li.raw", { "data-path": r.path },
    h("a.name", { href: r.kind === "link" && isUrl(r.url || "") ? r.url : rawUrl(r.path), target: "_blank", rel: "noopener noreferrer", title: r.name }, r.name.replace(/\.url$/i, "")),
    h("span.meta", {}, r.kind === "link" ? domain(r.url) : size(r.size)),
    status,
    h("span.acts", {},
      canDigest && h("button.btn.small", { onclick: () => digest([r.path]) }, job?.status === "failed" ? "Retry" : "Digest"),
      iconBtn("trash", `Delete ${r.name}`, () => remove(r))));
}

function group(key, label, items) {
  const limit = shown[key] || PAGE;
  return [
    h("ul", {}, items.slice(0, limit).map(row)),
    items.length > limit && h("button.btn.small", { onclick: () => { shown[key] = limit + PAGE * 4; render(); } }, `Show more (${items.length - limit})`),
  ];
}

export function render() {
  const raw = store.state.raw;
  const todo = raw.filter((r) => !r.note);
  const done = raw.filter((r) => r.note);
  const n = pending().length;
  $("#raw-count").textContent = todo.length || "";
  const all = $("#digest-all");
  all.hidden = !n;
  all.textContent = `Digest all (${plural(n, "item")})`;
  const sections = KINDS.map(([kind, label]) => {
    const items = todo.filter((r) => r.kind === kind);
    return items.length && h("section.kind", {}, h("h3", {}, label, h("span.count", {}, String(items.length))), group(kind, label, items));
  }).filter(Boolean);
  if (done.length) {
    const box = h("details.kind", { open: digestedOpen }, h("summary", {}, "Digested", h("span.count", {}, String(done.length))), digestedOpen && group("done", "Digested", done));
    box.addEventListener("toggle", () => { if (box.open !== digestedOpen) { digestedOpen = box.open; render(); } });
    sections.push(box);
  }
  if (!raw.length) sections.push(h("p.hint", {}, "Drop files here, or paste a link or text, then digest them into notes."));
  const list = $("#raw-list");
  const top = list.scrollTop;
  // Keep keyboard focus on the same control across the redraws that job updates cause.
  const focus = list.contains(document.activeElement) && [document.activeElement.closest("li")?.dataset.path, document.activeElement.textContent || document.activeElement.ariaLabel];
  list.replaceChildren(...sections);
  list.scrollTop = top;
  if (focus?.[0]) {
    const li = list.querySelector(`li[data-path="${CSS.escape(focus[0])}"]`);
    const again = li && [...li.querySelectorAll("a, button")].find((el) => (el.textContent || el.ariaLabel) === focus[1]);
    (again || li?.querySelector("button, a"))?.focus({ preventScroll: true });
  }
}

export function initStomach() {
  const field = $("#add-text");
  $("#add-raw").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await addText(field.value); field.value = ""; } catch (err) { fail(err); }
  });
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#add-raw").requestSubmit(); }
  });
  $("#pick").addEventListener("click", () => $("#file").click());
  $("#file").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
  $("#digest-all").addEventListener("click", digestAll);

  const drop = $("#drop");
  const accepts = (e) => ["Files", "text/uri-list"].some((t) => e.dataTransfer.types.includes(t));
  let depth = 0;
  const end = () => { depth = 0; drop.hidden = true; };
  addEventListener("dragenter", (e) => { if (accepts(e)) { e.preventDefault(); depth++; drop.hidden = false; } });
  addEventListener("dragleave", (e) => { if (accepts(e) && --depth <= 0) end(); });
  addEventListener("dragover", (e) => { if (accepts(e)) e.preventDefault(); });
  addEventListener("dragend", end);
  addEventListener("drop", (e) => {
    end();
    if (!accepts(e)) return;
    e.preventDefault();
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    else addText(e.dataTransfer.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#")) || "").catch(fail);
  });
  addEventListener("paste", (e) => {
    if (e.target.closest?.("input, textarea, [contenteditable], dialog")) return;
    const { files } = e.clipboardData;
    const text = e.clipboardData.getData("text/plain");
    if (!files.length && !text.trim()) return;
    e.preventDefault();
    if (files.length) addFiles(files);
    else addText(text).then(() => toast("Added to the stomach"), fail);
  });
  on("state", render);
  drawUploads();
}

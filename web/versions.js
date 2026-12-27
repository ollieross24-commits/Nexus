// Older versions of a note: list, read, bring back.
import { api, refresh, enc } from "./core.js";
import { h, dialog, toast, fail, virtualList } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { size } from "./stomach.js";

// Versions are whole files; the same frontmatter rule as server/markdown.js.
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;
const when = (at) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export async function openVersions(path) {
  let list;
  try { list = await api("GET", "/api/history?path=" + enc(path)); } catch (e) { return fail(e); }
  if (document.querySelector("dialog[open]")) return;
  const close = [{ label: "Close", value: "" }];
  if (!list.length) return dialog({ title: "Older versions", body: [h("p", {}, "No older versions yet. Nexus keeps one each time it changes this note.")], actions: close });

  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const box = h("div", { id: "version-list" });
  const view = h("article.md.version-text", { tabIndex: 0, "aria-label": "Text of this version" });
  // Reading only: a wikilink here must not open or create a note behind the dialog.
  view.addEventListener("click", (e) => { if (e.target.closest("a.wiki")) { e.preventDefault(); e.stopPropagation(); } }, true);
  const status = h("p.muted", { role: "status" });
  const error = h("p.error", { role: "alert" });
  let shown = null; // { id, at, text }
  let wanted, rows;

  const back = h("button.btn.primary", { type: "button", onclick: async () => {
    if (!shown) return;
    const { at, text } = shown;
    error.textContent = "";
    try {
      const { version } = await api("GET", "/api/note?path=" + enc(path));
      await api("PUT", "/api/note", { path, text, version });
      back.closest("dialog").close();
      toast(`Brought back the version from ${when(at)}`);
      await refresh();
    } catch (e) { error.textContent = e.message; }
  } }, "Bring this one back");

  const versions = virtualList(box, { role: "listbox", label: "Versions, newest first" });
  async function pick({ id, at }) {
    wanted = id;
    shown = null;
    versions.set(rows, { height: 48, selected: id });
    error.textContent = "";
    try {
      const { text } = await api("GET", `/api/history/version?path=${enc(path)}&id=${enc(id)}`);
      if (wanted !== id) return;
      shown = { id, at, text };
      view.replaceChildren(renderMarkdown({ body: text.replace(FRONTMATTER, ""), folder }));
      view.scrollTop = 0;
      status.textContent = `Showing the version from ${when(at)}`;
    } catch (e) { view.replaceChildren(); error.textContent = e.message; }
  }
  rows = list.map((v) => ({ key: v.id, label: when(v.at), sub: size(v.size), run: () => pick(v) }));

  await dialog({
    title: "Older versions",
    body: [
      h("div.versions-grid", {}, box, view),
      status, error,
      h("div.row.between", {}, h("span.muted", {}, "The text it replaces is kept as a version too."), back),
    ],
    actions: close,
    onopen: (dlg) => {
      dlg.classList.add("versions");
      pick(list[0]);
      box.focus();
    },
  });
}

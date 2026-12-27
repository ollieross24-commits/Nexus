// Ctrl/Cmd-K: notes by title (instant), by full text (server, debounced), and commands.
import { api, store, emit } from "./core.js";
import { h, virtualList, fail } from "./ui.js";
import { rank } from "./fuzzy.js";

export function openPalette(commands, askNow) {
  if (document.querySelector("dialog[open]")) return;
  const input = h("input.input", { type: "text", placeholder: "Search notes and commands", "aria-label": "Search notes and commands", role: "combobox", "aria-expanded": "true", "aria-controls": "palette-list", autocomplete: "off" });
  const box = h("div", { id: "palette-list" });
  const dlg = h("dialog.modal.palette", { "aria-label": "Command palette" }, input, box);
  document.body.append(dlg);
  const list = virtualList(box, { role: "listbox", label: "Results" });
  box.tabIndex = -1;
  let found = [], timer;
  const pick = (run) => () => { dlg.close(); run(); };
  const draw = () => {
    const q = input.value.trim();
    const cmds = commands.map((c) => ({ key: "cmd:" + c.label, label: c.label, sub: "Command", run: pick(c.run) }));
    const named = !q ? cmds : rank(q, [
      ...cmds,
      ...store.state.notes.map((n) => ({ key: n.path, label: n.title, sub: n.folder || n.excerpt, run: pick(() => emit("open", n.path)) })),
    ], (row) => row.label, 100);
    const seen = new Set(named.map((row) => row.key));
    const rows = [
      ...named,
      ...found.filter((hit) => !seen.has(hit.path) && store.byPath.has(hit.path))
        .map((hit) => ({ key: hit.path, label: store.byPath.get(hit.path).title, sub: hit.snippet, run: pick(() => emit("open", hit.path)) })),
    ];
    if (q && (q.endsWith("?") || !rows.length)) rows.unshift({ key: "ask", label: `Ask: ${q}`, sub: "Answer from your notes", run: pick(() => askNow(q)) });
    list.set(rows, { height: 48 });
    input.setAttribute("aria-activedescendant", box.getAttribute("aria-activedescendant") || "");
  };
  input.addEventListener("input", () => {
    found = [];
    box.scrollTop = 0;
    draw();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length > 1) timer = setTimeout(async () => {
      try {
        const hits = await api("GET", "/api/search?q=" + encodeURIComponent(q));
        if (q === input.value.trim()) { found = hits; draw(); }
      } catch (e) { fail(e); }
    }, 200);
  });
  input.addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
    e.preventDefault();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: e.key }));
    input.setAttribute("aria-activedescendant", box.getAttribute("aria-activedescendant") || "");
  });
  dlg.addEventListener("close", () => { clearTimeout(timer); dlg.remove(); });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.showModal();
  draw();
}

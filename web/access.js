// Which sections AI may read: the dialog, the sidebar line, and the same rule the server enforces.
import { store, api, refresh, topFolder, plural } from "./core.js";
import { h, dialog, fail } from "./ui.js";
import { assistantsRow, connectAssistant } from "./assistants.js";

const LOG = "Activity log";
const norm = (s) => String(s).normalize("NFC").toLowerCase();

export const sectionOf = (path) => (norm(topFolder(path)) === "raw" ? "raw" : topFolder(path));
export const inLog = (path) => norm(sectionOf(path)) === norm(LOG);

export function allows(section) {
  const { sections = {}, others, error } = store.state.access || {};
  if (error) return false;
  const found = Object.entries(sections).filter(([name]) => norm(name) === norm(section));
  if (found.length) return found.every(([, on]) => on);
  return norm(section) === norm(LOG) ? false : others !== false;
}
export const allowsPath = (path) => allows(sectionOf(path));

/** [{ name, label, count }] as the dialog lists them. */
export function sectionList() {
  const { notes, raw, tracker } = store.state;
  const found = new Map();
  for (const n of notes) {
    const name = sectionOf(n.path);
    const at = found.get(norm(name));
    if (at) at.count++;
    else found.set(norm(name), { name, label: name, count: 1 });
  }
  // Listed before the first import, so it can be closed in advance.
  if (!found.has("chats")) found.set("chats", { name: "Chats", label: "Chats", count: 0 });
  const none = found.get("") || { count: 0 };
  const log = found.get(norm(LOG));
  found.delete("");
  found.delete(norm(LOG));
  return [
    { name: "", label: "No folder", count: none.count },
    ...[...found.values()].sort((a, b) => a.name.localeCompare(b.name)),
    { name: "raw", label: "Stomach", count: raw.length },
    ...(log || tracker?.supported ? [{ name: log?.name || LOG, label: LOG, count: log?.count || 0 }] : []),
  ];
}

export function accessSummary() {
  const list = sectionList();
  const open = list.filter((s) => allows(s.name)).length;
  return open === list.length ? "AI reads all sections" : `AI reads ${open} of ${plural(list.length, "section")}`;
}

export async function openAccess() {
  if (document.querySelector("dialog[open]")) return;
  const { access } = store.state;
  const list = sectionList();
  const check = (label, checked, count) => {
    const input = h("input", { type: "checkbox", checked });
    return { input, el: h("label.check", {}, input, h("span", {}, label), count !== undefined && h("span.count", {}, plural(count, "file"))) };
  };
  const rows = list.map((s) => ({ ...s, ...check(s.label, allows(s.name), s.count) }));
  const others = check("New and renamed folders", !access?.error && access?.others !== false);
  const other = assistantsRow(!!access?.assistants);
  const all = (on) => { other.connect.hidden = true; [...rows, others].forEach((r) => (r.input.checked = on)); };
  const res = await dialog({
    title: "Choose what AI can read",
    body: [
      access?.error && h("p.error", { role: "alert" }, access.error),
      h("div.checks", { role: "group", "aria-label": "Sections" }, rows.map((r) => r.el)),
      others.el, // outside the scrolling list, so it is never hidden below the fold
      h("div.row", {},
        h("button.btn.small", { type: "button", onclick: () => all(true) }, "All"),
        h("button.btn.small", { type: "button", onclick: () => all(false) }, "None")),
      h("p.muted", {}, "This limits Nexus only. Other programs on this computer can still open the files."),
      other.el,
    ],
    actions: [{ label: "Cancel", value: "" }, { label: "Save", value: "ok", primary: true }],
    // Connecting closes without saving, so it is not offered beside unsaved changes.
    onopen: (dlg) => {
      rows[0].input.focus(); // not the scrolling list around it
      dlg.addEventListener("change", () => (other.connect.hidden = true));
    },
  });
  if (res === "connect") return connectAssistant();
  if (res !== "ok") return;
  // Folders not listed now keep what was chosen for them before.
  const listed = new Set(rows.map((r) => norm(r.name)));
  const sections = Object.fromEntries([
    ...Object.entries(access?.sections || {}).filter(([name]) => !listed.has(norm(name))),
    ...rows.map((r) => [r.name, r.input.checked]),
  ]);
  try {
    await api("PUT", "/api/access", { sections, others: others.input.checked, assistants: other.input.checked });
    await refresh();
    if (other.input.checked && !access?.assistants) connectAssistant();
  } catch (e) { fail(e); }
}

/** Says why AI will not touch something, with a way to change that. */
export async function explain(title, why) {
  const res = await dialog({
    title,
    body: [h("p", {}, why)],
    actions: [{ label: "Close", value: "" }, { label: "Change access", value: "ok", primary: true }],
  });
  if (res === "ok") openAccess();
}

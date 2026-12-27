// Bring in chats: an export from ChatGPT or Claude, or the switches for assistants on this computer.
import { api, refresh, enc, plural } from "./core.js";
import { $, h, dialog, toast } from "./ui.js";
import { allows, openAccess } from "./access.js";

const FROM = { chatgpt: "ChatGPT", claude: "Claude" };
const MAX = 2 * 1024 ** 3;

// Lives outside the dialog: closing it does not stop an import.
let run = null; // { progress, reading, done, text, error }
let draw = null; // set while the dialog is open

function summary({ source, added, updated, unchanged, deleted }) {
  const from = FROM[source] || source;
  return [
    added ? `Added ${plural(added, "chat")} from ${from}.` : `No new chats from ${from}.`,
    updated && `${plural(updated, "chat")} got new messages.`,
    unchanged && `${unchanged} ${unchanged === 1 ? "was" : "were"} already here.`,
    deleted && (deleted === 1 ? "1 was left out because you deleted it." : `${deleted} were left out because you deleted them.`),
  ].filter(Boolean).join(" ");
}

function finish(fields) {
  Object.assign(run, { done: true, ...fields });
  if (draw) return draw();
  toast(run.error || run.text);
  run = null;
}

function upload(file) {
  run = { progress: 0 };
  if (file.size > MAX) return finish({ error: "Exports can be at most 2 GB." });
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/chats/import?name=" + enc(file.name));
  xhr.setRequestHeader("X-Nexus", "1");
  xhr.upload.onprogress = (e) => { run.progress = e.loaded / e.total; draw?.(); };
  xhr.upload.onload = () => { run.reading = true; draw?.(); };
  xhr.onload = () => {
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch { /* the status says enough */ }
    if (xhr.status >= 300) return finish({ error: data.error || `Import failed (${xhr.status})` });
    refresh().catch(() => {});
    finish({ text: summary(data) });
  };
  xhr.onerror = () => finish({ error: "Import failed. Nexus is not reachable" });
  xhr.send(file);
  draw?.();
}

function source(s, error) {
  const input = h("input", { type: "checkbox", role: "switch", checked: s.on, onchange: async () => {
    const on = input.checked;
    error.textContent = "";
    try { await api("PUT", "/api/chats", { id: s.id, on }); }
    catch (e) { input.checked = !on; error.textContent = e.message; }
  } });
  return h("label.switch", {}, h("span", {}, s.label, " ", h("span.count", {}, `${plural(s.found, "conversation")} found`)), input);
}

export async function openChats() {
  if (document.querySelector("dialog[open]")) return;
  const file = h("input", { type: "file", accept: ".zip,.json", hidden: true, onchange: () => {
    if (file.files[0]) upload(file.files[0]);
    file.value = "";
  } });
  const choose = h("button.btn", { type: "button", onclick: () => file.click() }, "Choose export");
  const bar = h("progress", { max: 1, "aria-label": "Uploading the export" });
  const status = h("p", { role: "status" });
  const failed = h("p.error", { role: "alert" });
  const switches = h("div.stack");
  const switchError = h("p.error", { role: "alert" });
  const update = () => {
    const busy = !!run && !run.done;
    // aria-disabled keeps the focus where it is
    choose.setAttribute("aria-disabled", String(busy));
    bar.hidden = !busy || !!run.reading;
    bar.value = run?.progress || 0;
    const text = busy ? (run.reading ? "Reading" : "Uploading") : run?.text || "";
    if (status.textContent !== text) status.textContent = text;
    status.hidden = !text;
    failed.textContent = run?.error || "";
    failed.hidden = !run?.error;
  };
  choose.onclick = () => { if (!run || run.done) file.click(); };

  const res = await dialog({
    title: "Bring in chats",
    body: [
      h("section.stack", {}, h("h3", {}, "From a file"),
        h("p.muted", {}, "ChatGPT: Settings, Data controls, Export data. Claude: Settings, Privacy, Export data."),
        h("div.row", {}, choose, file, bar), status, failed),
      h("section.stack", {}, h("h3", {}, "On this computer"),
        h("p.muted", {}, "While a switch is on, new messages are added as you talk. Only what you and the assistant say is kept."),
        switches, switchError),
      h("div.stack", {},
        h("p", {}, `Chats are saved in the Chats folder. The AI in Nexus ${allows("Chats") ? "may" : "may not"} read them.`),
        h("div.row", {}, h("button.btn.small", { type: "button", onclick: (e) => e.target.closest("dialog").close("access") }, "Change access"))),
    ],
    actions: [{ label: "Close", value: "" }],
    onopen: () => {
      draw = update;
      update();
      api("GET", "/api/chats").then(({ sources }) => switches.replaceChildren(...sources.map((s) => source(s, switchError))))
        .catch((e) => { switchError.textContent = e.message; });
    },
  });
  draw = null;
  if (run?.done) run = null;
  if (res === "access") openAccess();
}

export function initChats() {
  // Safari does not focus a clicked button, and the dialog gives focus back to what had it.
  $("#add-raw").append(h("button.btn", { type: "button", onclick: (e) => { e.currentTarget.focus(); openChats(); } }, "Bring in chats"));
}

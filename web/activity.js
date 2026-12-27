// The Activity tab: recording on or off, what is ignored, and what AI may see of the log.
import { store, on, emit, api, refresh } from "./core.js";
import { $, h, dialog, fail } from "./ui.js";
import { allows, openAccess } from "./access.js";

const LOG = "Activity log";
let el;

async function send(method, url, body) {
  try {
    await api(method, url, body);
    await refresh();
  } catch (e) { fail(e); }
  render(); // a refused change must not leave a switch showing it
}

async function confirm(title, lines, ok) {
  const res = await dialog({
    title,
    body: lines.map((line) => h("p", {}, line)),
    actions: [{ label: "Cancel", value: "" }, { label: ok, value: "ok", primary: true }],
  });
  return res === "ok";
}

const SCREEN = "the text in the front window, read on this computer. The picture used to read it is deleted at once.";
const NEVER = "Never recorded: keystrokes, the clipboard, private browser windows and password managers.";
const SAFARI = "Safari does not say which windows are private, so its pages are recorded only if you turn on Safari pages.";

async function toggle(key, input) {
  const want = input.checked;
  const t = store.state.tracker;
  input.checked = !want; // it moves when the server says so
  if (want && key === "on") {
    const ok = await confirm("Start recording?", [
      "What is recorded: the front app, window titles, page addresses and searches.",
      ...(t.screenText ? [`Also ${SCREEN}`] : []),
      NEVER,
      ...(t.safariPages ? ["Safari pages are on, so private Safari windows are recorded too."] : [SAFARI]),
      "It stays in the Activity log folder on this computer. If this folder syncs with iCloud, Dropbox or a similar service, the log goes there too.",
      allows(LOG) ? "You have allowed AI to read the Activity log." : "AI cannot read it unless you allow it.",
    ], "Start recording");
    if (!ok) return;
  }
  if (want && key === "screenText" && t.on) {
    if (!(await confirm("Record text on screen?", [`Nexus will also record ${SCREEN}`, NEVER], "Record it"))) return;
  }
  if (want && key === "safariPages") {
    if (!(await confirm("Record Safari pages?", ["Safari does not say which windows are private. With this on, pages in private Safari windows are recorded too."], "Record them"))) return;
  }
  send("PUT", "/api/tracker", { [key]: want });
}

async function erase() {
  if (await confirm("Delete the whole log?", ["Every day in the Activity log, including screen text, is removed for good. This cannot be undone."], "Delete")) {
    send("DELETE", "/api/tracker/log", {});
  }
}

export function render() {
  const t = store.state.tracker;
  const ok = !!t?.supported;
  el.unsupported.hidden = ok;
  el.controls.hidden = !ok;
  el.permission.hidden = !ok || t.permission !== false;
  el.error.hidden = !t?.error;
  el.error.textContent = t?.error || "";
  el.today.hidden = !t?.today;
  el.erase.hidden = !t;
  el.access.textContent = allows(LOG) ? "AI can read the Activity log." : "AI cannot read the Activity log.";
  if (!ok) return;
  el.on.checked = !!t.on;
  el.screen.checked = !!t.screenText;
  el.safari.checked = !!t.safariPages;
  // Typing is not overwritten by a redraw.
  if (document.activeElement !== el.ignore) el.ignore.value = (t.ignore || []).join("\n");
}

export function initActivity() {
  const sw = (key, label) => {
    const input = h("input", { type: "checkbox", role: "switch", onchange: () => toggle(key, input) });
    return [input, h("label.switch", {}, h("span", {}, label), input)];
  };
  const [onInput, onRow] = sw("on", "Record activity");
  const [screen, screenRow] = sw("screenText", "Text on screen");
  const [safari, safariRow] = sw("safariPages", "Safari pages, private ones too");
  const ignore = h("textarea", {
    id: "ignore", rows: 4, spellcheck: false, placeholder: "One app name or site per line",
    onchange: () => send("PUT", "/api/tracker", { ignore: ignore.value.split("\n").map((l) => l.trim()).filter(Boolean) }),
  });
  el = {
    on: onInput, screen, safari, ignore,
    unsupported: h("p.hint", {}, "Recording works on macOS only for now."),
    controls: h("div.stack", {}, onRow, screenRow, safariRow, h("label.stack", {}, "Never record", ignore)),
    permission: h("div.stack.notice", {},
      h("p", {}, "Nexus, or the terminal it runs from, needs Screen Recording permission. Allow it, then restart Nexus."),
      h("button.btn.small", { type: "button", onclick: () => send("POST", "/api/tracker/permission", {}) }, "Open System Settings")),
    error: h("p.error", { role: "alert" }),
    today: h("button.btn", { type: "button", onclick: () => emit("open", store.state.tracker.today) }, "Open today's log"),
    access: h("span"),
    erase: h("button.btn.small", { type: "button", onclick: erase }, "Delete the whole log"),
  };
  $("#activity-mode").append(h("div.activity", {},
    el.unsupported, el.controls, el.permission, el.error, el.today,
    h("div.stack", {}, el.access, h("button.btn.small", { type: "button", onclick: openAccess }, "Change")),
    el.erase));
  on("state", render);
  render();
}

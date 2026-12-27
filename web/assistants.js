// Other assistants: the switch in the AI access dialog, and how to connect one.
import { api } from "./core.js";
import { h, dialog, fail } from "./ui.js";

/** The block for the AI access dialog. `connect` is offered only while `on` is what is saved. */
export function assistantsRow(on) {
  const input = h("input", { type: "checkbox", checked: on, "aria-describedby": "assistants-note" });
  const connect = h("button.btn.small", { type: "button", hidden: !on, onclick: (e) => e.target.closest("dialog").close("connect") }, "Connect an assistant");
  const el = h("div.stack", {},
    h("label.check", {}, input, h("span", {}, "Let other assistants use Nexus")),
    h("p.muted", { id: "assistants-note" }, "Claude Code, Cursor and others can then search and read the sections above, and save new notes. What they read goes to their own provider."),
    h("div.row", {}, connect));
  return { el, input, connect };
}

function block(label, text, status) {
  const code = h("pre", { tabIndex: 0, role: "group", "aria-label": label }, text);
  const copy = h("button.btn.small", { type: "button", "aria-label": `Copy: ${label}`, onclick: async () => {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(code);
      status.textContent = "Selected. Copy it with your keyboard or the menu.";
    }
  } }, "Copy");
  return h("div.stack", {}, h("div.row.between", {}, h("span", {}, label), copy), h("div.md", {}, code));
}

export async function connectAssistant() {
  if (document.querySelector("dialog[open]")) return;
  let how;
  try { how = await api("GET", "/api/assistants"); } catch (e) { return fail(e); }
  const status = h("p.muted", { role: "status" });
  await dialog({
    title: "Connect an assistant",
    body: [
      block("Claude Code: run this in a terminal", how.command, status),
      block("Cursor and others: add this to their MCP settings", JSON.stringify(how.config, null, 2), status),
      status,
    ],
    actions: [{ label: "Close", value: "" }],
    onopen: (dlg) => dlg.classList.add("connect"),
  });
}

// Seals: the Sealed row of a note, its proof, and the dialog about all of them.
import { api, on, enc, plural } from "./core.js";
import { $, h, dialog, toast, fail } from "./ui.js";

const PROOFS = "Anyone can check a saved proof with the free tools at opentimestamps.org. Nexus shows the block number it was given and does not check it itself.";
const PUBLIC = "Sends a 32-byte fingerprint to the public OpenTimestamps calendars, which record it in Bitcoin. It holds none of your words, titles or file names. The calendars see your internet address.";
const day = (at) => new Date(at).toLocaleDateString(undefined, { dateStyle: "long" });

export let publicOn = false;
let last = { path: null, parts: [] };
let update = null; // set while the dialog is open
on("state", () => update?.());

async function fill(path) {
  let parts;
  try {
    const [all, seal] = await Promise.all([api("GET", "/api/seals"), api("GET", "/api/seals/note?path=" + enc(path))]);
    publicOn = all.public;
    parts = !seal.at ? ["Not yet"] : [day(seal.at),
      publicOn && h("span.muted", {}, seal.block === null ? "Waiting for Bitcoin" : `Bitcoin block ${seal.block.toLocaleString("en")}`)];
  } catch {
    parts = ["Not available"];
  }
  const row = $("#sealed");
  // another note may have opened meanwhile
  if (row?.dataset.path !== path) return;
  last = { path, parts };
  row.replaceChildren(...parts.filter(Boolean));
}

/** Drawn at once with what was last known, filled when the server has answered. */
export function sealedRow(path) {
  const row = h("button.link.sealed", { type: "button", id: "sealed", "data-path": path, "data-f": "sealed", title: "Seals and timestamps", onclick: openSeals },
    ...(last.path === path ? last.parts.filter(Boolean) : []));
  queueMicrotask(() => fill(path));
  return row;
}
export const refreshSealed = () => { const path = $("#sealed")?.dataset.path; if (path) fill(path); };

function download(name, blob) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** The note file and the .ots that proves it. The proof is asked for first, so a refusal saves nothing. */
export async function saveProof(path) {
  try {
    const res = await fetch("/api/seals/proof?path=" + enc(path));
    if (!res.ok) throw new Error((await res.json()).error);
    const proof = await res.blob();
    const { text, readonly } = await api("GET", "/api/note?path=" + enc(path));
    const name = path.split("/").pop();
    const note = new Blob([text], { type: "text/markdown" });
    // the proof is of the exact bytes, and other encodings do not survive the trip through text
    if (readonly) throw new Error("This note is not saved as UTF-8, so a copy of it would not match its proof.");
    download(name, note);
    download(name + ".ots", proof);
  } catch (e) { fail(e); }
}

function result({ ok, seals, files, changed, problem }) {
  if (!ok) return problem;
  if (!seals) return "There are no seals yet.";
  return [
    seals === 1 ? "The seal is intact. It covers" : `All ${seals} seals are intact. They cover`,
    `${plural(files, "text")}.`,
    changed > 0 && `${changed} of those texts ${changed === 1 ? "is" : "are"} no longer in the folder.`,
  ].filter(Boolean).join(" ");
}

export async function openSeals() {
  if (document.querySelector("dialog[open]")) return;
  const facts = h("dl.facts");
  const error = h("p.error", { role: "alert" });
  const checked = h("p", { role: "status" });
  const input = h("input", { type: "checkbox", role: "switch", "aria-describedby": "public-note", onchange: async () => {
    const want = input.checked;
    error.textContent = "";
    try { show(await api("PUT", "/api/seals", { public: want })); }
    catch (e) { input.checked = !want; error.textContent = e.message; }
  } });
  function show(s) {
    publicOn = s.public;
    input.checked = s.public;
    const fact = (name, value) => [h("dt", {}, name), h("dd", {}, value)];
    facts.replaceChildren(...[
      ...fact("Last seal", s.last ? new Date(s.last).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" }) : "Not yet"),
      ...fact("Seals", s.count.toLocaleString("en")),
      ...(s.public ? fact("Waiting for Bitcoin", s.waiting.toLocaleString("en")) : []),
    ]);
    error.textContent = s.error || "";
    error.hidden = !s.error;
  }
  const load = () => api("GET", "/api/seals").then(show).catch((e) => { error.textContent = e.message; error.hidden = false; });
  // aria-disabled keeps the focus where it is
  const act = (label, run) => {
    const b = h("button.btn.small", { type: "button", onclick: async () => {
      if (b.getAttribute("aria-disabled") === "true") return;
      b.setAttribute("aria-disabled", "true");
      checked.textContent = "";
      checked.className = "";
      try { await run(); }
      catch (e) { checked.className = "error"; checked.textContent = e.message; }
      b.setAttribute("aria-disabled", "false");
    } }, label);
    return b;
  };
  await dialog({
    title: "Seals",
    body: [
      facts, error,
      h("div.row", {},
        act("Seal now", async () => { show(await api("POST", "/api/seals", {})); checked.textContent = "Sealed."; }),
        act("Check all seals", async () => {
          const found = await api("GET", "/api/seals/check");
          checked.className = found.ok ? "" : "error";
          checked.textContent = result(found);
        })),
      checked,
      h("div.stack", {}, h("label.switch", {}, h("span", {}, "Public timestamp"), input), h("p.muted", { id: "public-note" }, PUBLIC)),
      h("p.muted", {}, PROOFS),
    ],
    actions: [{ label: "Close", value: "" }],
    onopen: () => { update = load; load(); },
  });
  update = null;
  refreshSealed();
}

// Which sections AI may read. A section is a top-level folder, "" for notes in no folder, or "raw".
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fail } from "./vault.js";

export const LOG_FOLDER = "Activity log";
const MAX_SECTIONS = 5000;
const norm = (s) => String(s).normalize("NFC").toLowerCase();
const LOG = norm(LOG_FOLDER);

export function sectionOf(rel) {
  const parts = String(rel).split("/");
  if (parts.length < 2) return "";
  return norm(parts[0]) === "raw" ? "raw" : parts[0];
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function parse(data) {
  if (!isObject(data) || !Object.hasOwn(data, "sections") || !Object.hasOwn(data, "others")) return null;
  const { sections, others, assistants = false } = data;
  if (!isObject(sections) || typeof others !== "boolean" || typeof assistants !== "boolean") return null;
  const entries = Object.entries(sections);
  if (entries.length > MAX_SECTIONS || entries.some(([, v]) => typeof v !== "boolean")) return null;
  return { entries, others, assistants, error: null };
}

export function createAccess({ root }) {
  const base = fs.realpathSync(root);
  const file = path.join(base, ".nexus", "access.json");
  let seen, current;

  // Read again whenever the file changes, so a second Nexus on the same folder cannot keep a revoked section open.
  function load() {
    let stat, next;
    try {
      stat = fs.statSync(file, { throwIfNoEntry: false });
      const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : "none";
      if (stamp === seen) return current;
      next = stat ? parse(JSON.parse(fs.readFileSync(file, "utf8"))) : { entries: [], others: true, assistants: false, error: null };
      seen = stamp;
    } catch {
      seen = undefined;
    }
    next ??= { entries: [], others: false, assistants: false, error: "The AI access settings cannot be read, so AI reads nothing. Save them again." };
    const map = new Map();
    // Two spellings of one folder: the refusal wins.
    for (const [name, on] of next.entries) map.set(norm(name), on && (map.get(norm(name)) ?? true));
    // The log is opened only by naming it, never through `others`.
    if (!next.error && !map.has(LOG)) next.entries = [...next.entries, [LOG_FOLDER, false]], map.set(LOG, false);
    return (current = { ...next, map });
  }

  function get() {
    const { entries, others, assistants, error } = load();
    return { sections: Object.fromEntries(entries), others, assistants, error };
  }

  function set(body) {
    const next = parse(body);
    if (!next) throw fail(400, "AI access is a list of sections that are on or off.");
    const assistants = body.assistants === undefined ? load().assistants : next.assistants;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ sections: Object.fromEntries(next.entries), others: next.others, assistants }), { flag: "wx" });
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    seen = undefined;
  }

  const allows = (section) => {
    const { map, others } = load();
    return map.get(norm(section)) ?? others;
  };

  // The name as given and the place a symlink really leads to: both must pass.
  function places(rel) {
    let existing = path.join(base, rel);
    const missing = [];
    while (existing !== base && !fs.existsSync(existing)) {
      missing.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
    try {
      const real = path.relative(base, path.join(fs.realpathSync(existing), ...missing)).split(path.sep).join("/");
      return [rel, real];
    } catch {
      return [rel];
    }
  }

  return {
    get,
    set,
    allows,
    assistants: () => load().assistants,
    allowsPath: (rel) => places(rel).every((p) => allows(sectionOf(p))),
    inLog: (rel) => places(rel).some((p) => norm(sectionOf(p)) === LOG),
  };
}

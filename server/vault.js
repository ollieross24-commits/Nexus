// The folder is the database. All file work is synchronous, so mutations cannot interleave;
// jobs that wait on a model pass the version they read, and a changed file is a 409.
// shortcut: sync fs blocks the server while scanning, go async if vaults pass ~20k notes.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { autoImportance, byRank, regionOf } from "../shared/anatomy.js";
import { parseNote, editNote, findLinks, countWords, excerptOf } from "./markdown.js";
import { LOG_FOLDER } from "./access.js";

export const fail = (status, message) => Object.assign(new Error(message), { status });
const { posix } = path;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const versionOf = (text) => createHash("sha1").update(text).digest("hex");

const RAW_DIRS = { link: "links", pdf: "pdfs", image: "images", text: "text", file: "files" };
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|log|xml|html?|css|jsx?|mjs|cjs|tsx?|py|rb|go|rs|java|c|h|cpp|hpp|cs|php|sh|sql|swift|kt|lua|r|tex|org|rst)$/i;
export const rawKind = (name) =>
  /\.url$/i.test(name) ? "link"
  : /\.pdf$/i.test(name) ? "pdf"
  : /\.(png|jpe?g|gif|webp)$/i.test(name) ? "image"
  : TEXT_EXT.test(name) ? "text"
  : "file";

/** A file or folder name that is safe on every platform and does not break wikilinks. */
export function safeName(name, fallback = "Untitled") {
  let out = String(name ?? "")
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|#^[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  while (Buffer.byteLength(out) > 180) out = out.slice(0, -1);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out)) out = `_${out}`;
  return out.trim() || fallback;
}

const hidden = (segment) => segment.startsWith(".") || segment.toLowerCase() === "node_modules";

const STAMP = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(-\d+)?$/;
const isoDate = (value) => {
  const date = new Date(typeof value === "string" || value instanceof Date ? value : NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** keepTmp: a second process on the same vault must leave an upload in progress alone. */
export function createVault(rootDir, { keepTmp = false } = {}) {
  const root = fs.realpathSync(rootDir);
  const notes = new Map();
  const raws = new Map();
  const listeners = new Set();
  let derived = null;
  let watcher = null;
  let timer = null;
  let bulking = 0;
  let dirty = false;

  const abs = (rel) => path.join(root, rel);
  const inside = (real) => real === root || real.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

  /** Validates a vault-relative path from outside and returns the absolute path. */
  function safe(rel, kind = "note") {
    const bad = () => fail(400, "That path is not allowed.");
    if (typeof rel !== "string" || !rel || rel.includes("\0") || rel.includes("\\") || path.isAbsolute(rel)) throw bad();
    const check = (parts) => {
      if (!parts.length || parts.some((p) => !p || hidden(p))) throw bad();
      const inRaw = parts[0].toLowerCase() === "raw";
      if (kind === "note" && (inRaw || !/\.md$/i.test(parts.at(-1)))) throw bad();
      if (kind === "raw" && (parts[0] !== "raw" || parts.length < 2)) throw bad();
      if (kind === "folder" && inRaw) throw bad();
    };
    check(rel.split("/"));
    // Follow symlinks on the part that exists and check where it really lands.
    let existing = abs(rel);
    const missing = [];
    while (!fs.existsSync(existing)) {
      // a dangling symlink "does not exist" but writing through it would leave the vault
      if (fs.lstatSync(existing, { throwIfNoEntry: false })?.isSymbolicLink()) throw bad();
      missing.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
    const real = path.join(fs.realpathSync(existing), ...missing);
    if (!inside(real)) throw bad();
    check(path.relative(root, real).split(path.sep));
    return abs(rel);
  }

  // ---------- scanning

  function walk(dir, rel, visit, seen) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hidden(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      let stat, real = full;
      try {
        stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) {
          real = fs.realpathSync(full);
          if (!inside(real) || path.relative(root, real).split(path.sep).some(hidden)) continue;
          stat = fs.statSync(real);
        }
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (seen.has(real)) continue;
        seen.add(real);
        walk(full, childRel, visit, seen);
      } else if (stat.isFile()) visit(childRel, full, stat, entry.name);
    }
  }

  function readNote(rel, full, stat) {
    const buffer = fs.readFileSync(full);
    let text, readonly = false;
    try {
      text = utf8.decode(buffer);
    } catch {
      text = buffer.toString("utf8");
      readonly = true;
    }
    const { meta, body } = parseNote(text);
    const tags = Array.isArray(meta.tags) ? meta.tags : typeof meta.tags === "string" ? meta.tags.split(/[,\s]+/) : [];
    const score = meta.importance === "" || meta.importance == null ? NaN : Number(meta.importance);
    return {
      path: rel,
      mtime: stat.mtimeMs,
      size: stat.size,
      text,
      readonly,
      title: (typeof meta.title === "string" && meta.title.trim()) || posix.basename(rel).replace(/\.md$/i, ""),
      tags: tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean),
      pinned: Number.isFinite(score) ? Math.min(100, Math.max(0, score)) : null,
      source: typeof meta.source === "string" ? meta.source : null,
      created: isoDate(meta.created),
      chat: typeof meta.chat === "string" ? meta.chat : null,
      words: countWords(body),
      excerpt: excerptOf(body),
      links: findLinks(text),
      lower: text.toLowerCase(),
    };
  }

  /** Reads one note again, for work inside bulk() where nothing is scanned. */
  function refresh(rel) {
    const stat = fs.statSync(abs(rel), { throwIfNoEntry: false });
    const old = notes.get(rel);
    if (stat?.isFile()) {
      if (old && old.mtime === stat.mtimeMs && old.size === stat.size) return;
      notes.set(rel, readNote(rel, abs(rel), stat));
    } else if (!notes.delete(rel)) return;
    derived = null;
    dirty = true;
  }

  /** Runs a synchronous fn with one scan at the end instead of one per write. */
  function bulk(fn) {
    bulking++;
    try {
      return fn();
    } finally {
      if (!--bulking) scan();
    }
  }

  function scan() {
    if (bulking) return false;
    let changed = dirty;
    dirty = false;
    const sync = (map, found) => {
      for (const key of map.keys()) if (!found.has(key)) changed = map.delete(key) || true;
    };
    const foundNotes = new Set();
    const foundRaws = new Set();
    walk(root, "", (rel, full, stat, name) => {
      const isRaw = rel.startsWith("raw/");
      if (!isRaw && (!/\.md$/i.test(name) || /^raw\//i.test(rel))) return;
      const map = isRaw ? raws : notes;
      (isRaw ? foundRaws : foundNotes).add(rel);
      const old = map.get(rel);
      if (old && old.mtime === stat.mtimeMs && old.size === stat.size) return;
      try {
        if (isRaw) {
          const kind = rawKind(name);
          const url = kind === "link" && stat.size < 65536 ? /^URL=(.*)$/im.exec(fs.readFileSync(full, "utf8"))?.[1].trim() : null;
          map.set(rel, { path: rel, kind, name, url: url ?? null, size: stat.size, mtime: stat.mtimeMs });
        } else map.set(rel, readNote(rel, full, stat));
        changed = true;
      } catch {
        // unreadable file: leave it out rather than take the server down
      }
    }, new Set([root]));
    sync(notes, foundNotes);
    sync(raws, foundRaws);
    if (changed) {
      derived = null;
      for (const listener of listeners) listener();
    }
    return changed;
  }

  // ---------- links

  function buildResolver(paths) {
    const exact = new Map();
    const names = new Map();
    for (const p of paths) {
      exact.set(p.toLowerCase(), p);
      const name = posix.basename(p).slice(0, -3).toLowerCase();
      if (!names.has(name)) names.set(name, []);
      names.get(name).push(p);
    }
    for (const list of names.values()) list.sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
    return function resolve(link, from) {
      const folder = posix.dirname(from);
      const at = (p) => exact.get(posix.normalize(p).toLowerCase());
      if (link.type === "md") {
        return link.target.startsWith("/") ? at(link.target.slice(1)) : at(posix.join(folder, link.target));
      }
      const target = link.target.replace(/\.md$/i, "");
      if (target.includes("/")) {
        const want = `${target}.md`.toLowerCase().replace(/^\//, "");
        const list = names.get(posix.basename(target).toLowerCase()) ?? [];
        return at(want) ?? list.find((p) => p.toLowerCase().endsWith(`/${want}`)) ?? at(posix.join(folder, `${target}.md`));
      }
      const list = names.get(target.toLowerCase()) ?? [];
      return list.find((p) => posix.dirname(p) === folder) ?? list[0];
    };
  }

  function derive() {
    if (derived) return derived;
    const resolve = buildResolver(notes.keys());
    const links = new Map();
    const backlinks = new Map([...notes.keys()].map((p) => [p, []]));
    for (const note of notes.values()) {
      const out = new Set();
      for (const link of note.links) {
        const target = resolve(link, note.path);
        if (target && target !== note.path) out.add(target);
      }
      links.set(note.path, [...out]);
      for (const target of out) backlinks.get(target).push(note.path);
    }
    const digested = new Map();
    const list = new Map();
    for (const note of notes.values()) {
      const out = links.get(note.path);
      const back = backlinks.get(note.path);
      const importance = note.pinned ?? autoImportance({
        name: posix.basename(note.path), backlinks: back.length, links: out.length, words: note.words,
      });
      if (note.source) digested.set(note.source, note.path);
      list.set(note.path, {
        path: note.path,
        title: note.title,
        folder: posix.dirname(note.path) === "." ? "" : posix.dirname(note.path),
        tags: note.tags,
        importance,
        pinned: note.pinned !== null,
        links: out,
        backlinks: back,
        words: note.words,
        mtime: note.mtime,
        source: note.source,
        created: note.created,
        excerpt: note.excerpt,
      });
    }
    [...list.values()].sort(byRank).forEach((note, rank) => { note.region = regionOf(rank, list.size); });
    const raw = [...raws.values()].map((r) => ({ ...r, note: digested.get(r.path) ?? null }));
    return (derived = { notes: list, raw });
  }

  // ---------- writing

  function writeExclusive(dir, name, ext, write) {
    fs.mkdirSync(dir, { recursive: true });
    for (let n = 1; ; n++) {
      const file = n === 1 ? `${name}${ext}` : `${name}-${n}${ext}`;
      try {
        write(path.join(dir, file));
        return file;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  }

  function saveHistory(rel, full) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    writeExclusive(abs(`.nexus/history/${rel}`), stamp, ".md", (to) => fs.copyFileSync(full, to, fs.constants.COPYFILE_EXCL));
  }

  // extend: no history copy when the new text only adds to the end of the old one
  function atomicWrite(rel, text, extend = false) {
    const full = safe(rel);
    if (!extend || !text.startsWith(fs.readFileSync(full, "utf8"))) saveHistory(rel, full);
    const real = fs.realpathSync(full); // keep an in-vault symlink a symlink
    const tmp = path.join(path.dirname(real), `.nexus-tmp-${randomBytes(6).toString("hex")}`);
    try {
      fs.writeFileSync(tmp, text, { flag: "wx", mode: fs.statSync(real).mode });
      fs.renameSync(tmp, real);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    if (bulking) refresh(rel);
  }

  function need(map, rel, kind) {
    safe(rel, kind);
    if (bulking && map === notes) refresh(rel);
    else scan();
    const entry = map.get(rel);
    if (!entry) throw fail(404, "That file is not in the folder any more.");
    return entry;
  }

  function writable(rel, version) {
    const note = need(notes, rel, "note");
    if (note.readonly) throw fail(422, "This file is not UTF-8 text, so Nexus will not rewrite it.");
    if (version !== undefined && version !== versionOf(note.text)) {
      throw fail(409, "This note changed on disk since you opened it. Reload it before saving.");
    }
    return note;
  }

  function get(rel) {
    const entry = need(notes, rel, "note");
    return { ...derive().notes.get(rel), text: entry.text, readonly: entry.readonly, body: parseNote(entry.text).body, version: versionOf(entry.text) };
  }

  function cleanFolder(folder) {
    const out = String(folder ?? "").replace(/^\/+|\/+$/g, "");
    if (out) safe(out, "folder");
    return out;
  }

  function create({ title, folder = "", body = "", meta = {}, name }) {
    const base = safeName(name ?? title);
    const dir = cleanFolder(folder);
    const fields = Object.fromEntries(Object.entries(meta).filter(([, v]) => v != null));
    // Keep the title in frontmatter only when the file name could not hold it.
    if (title && safeName(title) !== title) fields.title ??= title;
    const text = editNote("", fields, body);
    const file = writeExclusive(dir ? abs(dir) : root, base, ".md", (to) => fs.writeFileSync(to, text, { flag: "wx" }));
    const rel = dir ? `${dir}/${file}` : file;
    if (bulking) refresh(rel);
    else scan();
    return rel;
  }

  /** Moves a note and repoints every link that resolved to it (and its own relative links). */
  function relocate(from, to) {
    const source = writable(from);
    const target = safe(to);
    const samePlace = from.toLowerCase() === to.toLowerCase();
    if (fs.existsSync(target) && !samePlace) throw fail(409, "A note with that name is already there.");

    const before = buildResolver(notes.keys());
    const after = buildResolver([...notes.keys()].map((p) => (p === from ? to : p)));
    const edits = [];
    for (const note of notes.values()) {
      if (note.readonly) continue;
      const newPath = note === source ? to : note.path;
      let text = note.text;
      for (const link of [...note.links].reverse()) {
        const old = before(link, note.path);
        if (!old || (old !== from && note !== source)) continue;
        const goal = old === from ? to : old;
        if (after(link, newPath) === goal && (old !== from || posix.basename(from) === posix.basename(to))) continue;
        let next;
        if (link.type === "md") {
          next = link.target.startsWith("/") ? `/${goal}` : posix.relative(posix.dirname(newPath), goal);
          next = link.angled ? next : encodeURI(next).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
        } else {
          const ext = /\.md$/i.test(link.target) ? ".md" : "";
          const short = posix.basename(goal).slice(0, -3);
          const useShort = !link.target.includes("/") && after({ type: "wiki", target: short }, newPath) === goal;
          next = (useShort ? short : goal.slice(0, -3)) + ext;
        }
        text = text.slice(0, link.start) + next + text.slice(link.end);
      }
      if (text !== note.text) edits.push([newPath, text]);
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(abs(from), target);
    moveHistory(from, to);
    for (const [rel, text] of edits) atomicWrite(rel, text);
    scan();
    return to;
  }

  /** importance: null clears. name renames the file; folder moves it. */
  function patch(rel, { importance, tags, title, folder, name }, version) {
    const note = writable(rel, version);
    const changes = {};
    if (importance !== undefined) {
      if (importance !== null && !(typeof importance === "number" && importance >= 0 && importance <= 100)) {
        throw fail(400, "Importance is a number from 0 to 100.");
      }
      changes.importance = importance === null ? null : Math.round(importance);
    }
    if (tags !== undefined) {
      if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) throw fail(400, "Tags are a list of words.");
      changes.tags = tags.length ? tags : null;
    }
    if (title !== undefined) changes.title = String(title ?? "").trim() || null;
    // A title in frontmatter wins over the file name, so a rename has to change it too.
    else if (name !== undefined && parseNote(note.text).meta.title != null) changes.title = String(name).replace(/\.md$/i, "").trim() || null;

    // Work out the destination first so a refused move changes nothing.
    const dir = folder === undefined ? posix.dirname(rel).replace(/^\.$/, "") : cleanFolder(folder);
    const file = name === undefined ? posix.basename(rel) : `${safeName(String(name).replace(/\.md$/i, ""))}.md`;
    const to = dir ? `${dir}/${file}` : file;
    if (to !== rel && to.toLowerCase() !== rel.toLowerCase() && fs.existsSync(safe(to))) {
      throw fail(409, "A note with that name is already there.");
    }
    if (Object.keys(changes).length) {
      atomicWrite(rel, editNote(note.text, changes));
      scan();
    }
    return to === rel ? rel : relocate(rel, to);
  }

  function save(rel, text, version) {
    if (typeof text !== "string" || typeof version !== "string") throw fail(400, "Saving needs the text and its version.");
    writable(rel, version);
    atomicWrite(rel, text);
    scan();
    return rel;
  }

  /** Rewrites body and frontmatter in place, keeping every other key. */
  function update(rel, { meta = {}, body, extend }, version) {
    const note = writable(rel, version);
    atomicWrite(rel, editNote(note.text, meta, body), extend);
    scan();
    return rel;
  }

  // ---------- raw, trash, search

  /** Takes a temp file or a buffer into raw/, never overwriting. */
  function addRaw(name, data) {
    const ext = path.extname(String(name)).replace(/[^.\w]/g, "").slice(0, 16);
    const stem = safeName(String(name).slice(0, String(name).length - path.extname(String(name)).length), "file");
    const folder = `raw/${RAW_DIRS[rawKind(stem + ext)]}`;
    safe(`${folder}/x`, "raw");
    const file = writeExclusive(abs(folder), stem, ext, (to) =>
      data.tmp ? fs.copyFileSync(data.tmp, to, fs.constants.COPYFILE_EXCL) : fs.writeFileSync(to, data, { flag: "wx" }),
    );
    scan();
    return derive().raw.find((r) => r.path === `${folder}/${file}`);
  }

  function tempFile() {
    fs.mkdirSync(abs(".nexus/tmp"), { recursive: true });
    return abs(`.nexus/tmp/${randomBytes(8).toString("hex")}`);
  }

  function trash(rel, kind) {
    need(kind === "raw" ? raws : notes, rel, kind);
    const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
    const dir = abs(`.nexus/trash/${id}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ path: rel, kind }));
    fs.renameSync(abs(rel), path.join(dir, "file"));
    scan();
    return id;
  }

  function restore(id) {
    const gone = fail(404, "Nothing in the trash has that id.");
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw gone;
    const dir = abs(`.nexus/trash/${id}`);
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    } catch {
      throw gone;
    }
    const target = safe(meta.path, meta.kind);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.copyFileSync(path.join(dir, "file"), target, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code === "EEXIST") throw fail(409, "A file with that name exists now, so nothing was restored.");
      throw error;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    scan();
    return meta.path;
  }

  /** Every word must match, unless `any`: then one is enough and notes matching more words rank higher. */
  function search(query, { any = false, only } = {}) {
    const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean).slice(0, any ? 30 : 10);
    if (!terms.length) return [];
    const hits = [];
    for (const note of notes.values()) {
      if (only && !only(note.path)) continue; // before the cut at 100
      const title = note.title.toLowerCase();
      const where = note.path.toLowerCase();
      const tags = note.tags.join(" ").toLowerCase();
      let score = 0, matched = 0;
      for (const term of terms) {
        let found = (title.includes(term) ? 100 : 0) + (tags.includes(term) ? 30 : 0) + (where.includes(term) ? 20 : 0);
        for (let i = note.lower.indexOf(term), n = 0; i >= 0 && n < 10; i = note.lower.indexOf(term, i + term.length), n++) found++;
        if (found) matched++;
        else if (!any) break;
        score += found + (any && found ? 100 : 0);
      }
      if (any ? !matched : matched < terms.length) continue;
      const start = note.text.length - parseNote(note.text).body.length;
      const at = note.lower.indexOf(terms[0], start);
      const from = Math.max(start, at - 40);
      const cut = note.text.slice(from, at + 120).replace(/\s+/g, " ").trim();
      const snippet = at < 0 ? note.excerpt : from > start ? cut.replace(/^\S+ /, "\u2026") : cut;
      hits.push({ path: note.path, snippet, score });
    }
    return hits
      .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
      .slice(0, 100)
      .map(({ path: p, snippet }) => ({ path: p, snippet }));
  }

  // ---------- activity log

  /** True when nothing along the path is a symlink, so it cannot lead anywhere else. */
  const plain = (rel) => rel.split("/").every((_, i, parts) =>
    !fs.lstatSync(abs(parts.slice(0, i + 1).join("/")), { throwIfNoEntry: false })?.isSymbolicLink());

  const inFolder = (rel, folder) => String(rel).normalize().toLowerCase().startsWith(`${folder.toLowerCase()}/`);

  /** Appends without keeping history, so that erasing the log really erases it. */
  function appendLog(rel, header, text) {
    const full = safe(rel);
    // a link inside the vault could put the log in a folder that AI may read
    if (!rel.startsWith(`${LOG_FOLDER}/`) || !plain(rel)) throw fail(400, "That path is not allowed.");
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      // one level at a time: a vault folder that has vanished must not be made again
      try {
        fs.mkdirSync(abs(parts.slice(0, i).join("/")), { mode: 0o700 });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    for (const [file, data] of [[abs(`${LOG_FOLDER}/.gitignore`), "*\n"], [full, header]]) {
      try {
        fs.writeFileSync(file, data, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    fs.appendFileSync(full, text);
    scan();
  }

  /** Removes the activity log for good, with its copies in the trash and the history. */
  function erase(folder) {
    if (folder !== LOG_FOLDER) throw fail(400, "Only the activity log can be erased.");
    // rmSync removes a symlink itself and never what it points to
    const remove = (rel) => fs.rmSync(abs(rel), { recursive: true, force: true });
    remove(folder);
    if (plain(".nexus/history")) remove(`.nexus/history/${folder}`);
    if (plain(".nexus/trash") && fs.existsSync(abs(".nexus/trash"))) {
      for (const id of fs.readdirSync(abs(".nexus/trash"))) {
        let meta;
        try {
          meta = JSON.parse(fs.readFileSync(abs(`.nexus/trash/${id}/meta.json`), "utf8"));
        } catch {
          continue;
        }
        if (inFolder(meta?.path, folder)) remove(`.nexus/trash/${id}`);
      }
    }
    scan();
  }

  // ---------- seals

  /** What a seal covers: every note and every older version. The activity log is left out, however it is reached. */
  function sealable() {
    scan();
    const logged = (rel) => {
      let real = rel;
      try {
        real = path.relative(root, fs.realpathSync(abs(rel))).split(path.sep).join("/");
      } catch {}
      return inFolder(rel, LOG_FOLDER) || inFolder(real, LOG_FOLDER);
    };
    const out = [...notes.keys()].filter((rel) => !logged(rel));
    const under = (rel) => {
      for (const entry of fs.readdirSync(abs(`.nexus/history/${rel}`), { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        // a link is neither here, so nothing leads out
        if (entry.isDirectory()) under(child);
        else if (entry.isFile() && entry.name.endsWith(".md") && STAMP.test(entry.name.slice(0, -3)) && !logged(rel)) {
          out.push(`.nexus/history/${child}`);
        }
      }
    };
    if (plain(".nexus/history") && fs.existsSync(abs(".nexus/history"))) under("");
    return out;
  }

  // ---------- history

  // a folder in history can be named like a note, and can hold the history of others: only stamped files count
  const stampsIn = (rel) => {
    if (!plain(rel) || !fs.statSync(abs(rel), { throwIfNoEntry: false })?.isDirectory()) return [];
    return fs.readdirSync(abs(rel), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md") && STAMP.test(e.name.slice(0, -3)))
      .map((e) => e.name.slice(0, -3));
  };

  /** Older texts of a note, newest first. */
  function versions(rel) {
    need(notes, rel, "note");
    const order = (id) => `${id.slice(0, 24)}${id.slice(25).padStart(9, "0")}`;
    return stampsIn(`.nexus/history/${rel}`)
      .sort((a, b) => (order(a) < order(b) ? 1 : -1))
      .map((id) => ({
        id,
        at: id.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-/, "T$1:$2:$3."),
        size: fs.statSync(abs(`.nexus/history/${rel}/${id}.md`)).size,
      }));
  }

  function version(rel, id) {
    need(notes, rel, "note");
    if (typeof id !== "string" || !STAMP.test(id) || !stampsIn(`.nexus/history/${rel}`).includes(id)) {
      throw fail(404, "That older version is not there.");
    }
    return { text: fs.readFileSync(abs(`.nexus/history/${rel}/${id}.md`), "utf8") };
  }

  function moveHistory(from, to) {
    // the log's history stays in its folder, so that erasing the log still removes it
    if (inFolder(from, LOG_FOLDER) && !inFolder(to, LOG_FOLDER)) return;
    const [a, b] = [`.nexus/history/${from}`, `.nexus/history/${to}`];
    try {
      const ids = stampsIn(a);
      if (!ids.length || !plain(b)) return;
      fs.mkdirSync(abs(b), { recursive: true });
      if (fs.statSync(abs(a)).ino === fs.statSync(abs(b)).ino) return; // only the case changed
      for (const id of ids) {
        const old = abs(`${a}/${id}.md`);
        writeExclusive(abs(b), id.slice(0, 24), ".md", (file) => fs.copyFileSync(old, file, fs.constants.COPYFILE_EXCL));
        fs.rmSync(old);
      }
      fs.rmdirSync(abs(a)); // fails, and should, when it holds more
    } catch {
      // what could not move stays where it was
    }
  }

  // ---------- watching

  function watch() {
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(scan, 300);
      timer.unref();
    };
    const poll = () => {
      watcher?.close?.();
      const interval = setInterval(scan, 5000);
      interval.unref();
      watcher = { close: () => clearInterval(interval) };
    };
    // Node's recursive watch on Linux stops seeing a file once an editor has replaced it, so poll there.
    if (process.platform === "linux") return poll();
    try {
      watcher = fs.watch(root, { recursive: true }, (_, file) => {
        if (!file || !String(file).startsWith(".nexus")) later();
      });
      watcher.on("error", poll);
    } catch {
      watcher = null;
      poll();
    }
  }

  function close() {
    clearTimeout(timer);
    watcher?.close();
    watcher = null;
  }

  if (!keepTmp) fs.rmSync(abs(".nexus/tmp"), { recursive: true, force: true });
  scan();

  return {
    root,
    name: path.basename(root),
    scan, watch, close, safe, bulk, versions, version, get, create, patch, save, update, addRaw, tempFile, trash, restore, search, appendLog, erase, sealable,
    onChange: (listener) => listeners.add(listener),
    state: () => ({ notes: [...derive().notes.values()], raw: derive().raw }),
    // For asking: the last scan's text and the same link rules the graph uses, without rescanning per note.
    body: (rel) => parseNote(notes.get(rel).text).body,
    resolver: (filter) => buildResolver(filter ? [...notes.keys()].filter((p) => filter(p)) : notes.keys()),
    note: (rel) => derive().notes.get(rel),
    // For imported chats: where each one's note is, and a body as it is on disk now.
    chats: () => new Map([...notes.values()].filter((n) => n.chat).map((n) => [n.chat, n.path]).reverse()),
    current: (rel) => parseNote(need(notes, rel, "note").text).body,
    raw: (rel) => need(raws, rel, "raw"),
  };
}

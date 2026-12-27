// Turns AI conversations into notes: exports of ChatGPT and Claude, and the sessions Claude Code and Codex keep here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { constants } from "node:buffer";
import { randomBytes } from "node:crypto";
import { fail, safeName, versionOf } from "./vault.js";
import { redact } from "./tracker.js";

const SOURCES = {
  chatgpt: { label: "ChatGPT", speaker: "ChatGPT" },
  claude: { label: "Claude", speaker: "Claude" },
  "claude-code": { label: "Claude Code", speaker: "Claude" },
  codex: { label: "Codex", speaker: "Codex" },
};
const LOCAL = ["claude-code", "codex"];
const MAX_TEXT = constants.MAX_STRING_LENGTH; // about 512 MB
const SLICE = 100;
const EVERY = 5000;

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.filter(isObject) : []);
const dateOf = (v) => {
  const date = new Date(typeof v === "string" || typeof v === "number" ? v : NaN);
  return Number.isNaN(date.getTime()) ? null : date;
};

// ---------- conversations

/** null when nothing was said. Turns by the same speaker are merged. */
function chat(source, id, title, created, said, tags = []) {
  if (typeof id !== "string" || !/^[^\s\0]{1,200}$/.test(id)) return null;
  const turns = [];
  for (const { who, text, at } of said) {
    const tidy = String(text).replace(/\r\n?/g, "\n").replaceAll("\0", "").trim();
    if (!tidy) continue;
    if (turns.at(-1)?.who === who) turns.at(-1).text += `\n\n${tidy}`;
    else turns.push({ who, text: tidy, at });
  }
  if (!turns.length) return null;
  const first = turns.find((t) => t.who === "user")?.text.split("\n")[0].slice(0, 60);
  return {
    source,
    key: `${source}:${id}`,
    title: redact((typeof title === "string" && title.trim()) || first || "Untitled").replace(/\s+/g, " ").slice(0, 100),
    created: dateOf(created) ?? dateOf(turns[0].at),
    tags: tags.map((t) => redact(t).trim()).filter(Boolean),
    turns: turns.map((t) => ({ who: t.who, text: redact(t.text) })),
  };
}

function fromChatGPT(record) {
  const map = record.mapping;
  const node = (id) => (typeof id === "string" && Object.hasOwn(map, id) && isObject(map[id]) ? map[id] : null);
  const seen = new Set();
  const nodes = [];
  if (node(record.current_node)) {
    for (let id = record.current_node; node(id) && !seen.has(id); id = node(id).parent) {
      seen.add(id);
      nodes.push(node(id));
    }
    nodes.reverse();
  } else {
    let id = Object.keys(map).find((key) => node(key) && !node(node(key).parent));
    while (node(id) && !seen.has(id)) {
      seen.add(id);
      nodes.push(node(id));
      id = Array.isArray(node(id).children) ? node(id).children.at(-1) : null;
    }
  }
  const said = [];
  for (const { message: m } of nodes) {
    const who = m?.author?.role;
    const type = m?.content?.content_type;
    if ((who !== "user" && who !== "assistant") || (type !== "text" && type !== "multimodal_text")) continue;
    if (m.metadata?.is_visually_hidden_from_conversation || (m.recipient && m.recipient !== "all")) continue;
    const parts = Array.isArray(m.content.parts) ? m.content.parts : [];
    const text = parts.map((part) => {
      if (typeof part === "string") return part;
      // what was said aloud
      if (typeof part?.text === "string") return part.text;
      return /image/.test(part?.content_type) ? "[image]" : "[file]";
    });
    said.push({ who, text: text.filter(Boolean).join("\n\n"), at: seconds(m.create_time) });
  }
  return chat("chatgpt", record.conversation_id ?? record.id, record.title, seconds(record.create_time), said);
}
const seconds = (v) => (typeof v === "number" ? v * 1000 : null);

function fromClaude(record) {
  const said = list(record.chat_messages).map((m) => {
    const blocks = list(m.content).filter((b) => b.type === "text" && typeof b.text === "string" && b.text);
    const text = blocks.length ? blocks.map((b) => b.text).join("\n\n") : typeof m.text === "string" ? m.text : "";
    const files = [...list(m.attachments), ...list(m.files)].map((f) => f.file_name).filter((n) => typeof n === "string" && n);
    const names = [...new Set(files)].map((n) => `[file: ${n.replace(/\s+/g, " ")}]`).join(" ");
    const who = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
    return { who, text: who ? [text, names].filter(Boolean).join("\n\n") : "", at: m.created_at };
  });
  return chat("claude", record.uuid, record.name, record.created_at, said);
}

// ---------- session files

/** Parsed lines of a JSONL file, without holding the file as one string. A half written line is left out. */
async function* lines(file) {
  const handle = await fs.promises.open(file);
  try {
    for await (const line of handle.readLines()) {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (isObject(record)) yield record;
    }
  } finally {
    await handle.close();
  }
}

const folderName = (cwd) => (typeof cwd === "string" ? cwd.split(/[\\/]/).filter(Boolean).at(-1) : null);

/** What the person typed, without what Claude Code wraps around it. */
function typed(text) {
  const rest = text.replace(/<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?(<\/\1>|$)/g, "").trim();
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(rest)?.[1].trim();
  if (command) return `${command} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(rest)?.[1] ?? ""}`.trim();
  return rest.startsWith("[Request interrupted by user") ? "" : rest;
}

export async function readClaudeCode(file) {
  const said = [];
  let custom, title, cwd;
  for await (const r of lines(file)) {
    if (r.type === "custom-title") custom = r.customTitle;
    else if (r.type === "ai-title") title = r.aiTitle;
    else if (r.type === "summary") title = r.summary;
    if ((r.type !== "user" && r.type !== "assistant") || r.isSidechain || r.isMeta || r.isCompactSummary || r.isApiErrorMessage) continue;
    if (r.origin?.kind && r.origin.kind !== "human") continue; // task notices and the like
    cwd ??= r.cwd;
    const content = r.message?.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : list(content);
    const text = blocks
      .map((b) => (b.type === "image" ? "[image]" : b.type !== "text" || typeof b.text !== "string" ? "" : r.type === "user" ? typed(b.text) : b.text))
      .filter(Boolean)
      .join("\n\n");
    said.push({ who: r.type, text, at: r.timestamp });
  }
  return chat("claude-code", path.basename(file, ".jsonl"), custom ?? title, null, said, [folderName(cwd) ?? ""]);
}

export async function readCodex(file) {
  const events = [], items = [];
  let meta;
  for await (const { type, payload: p, timestamp: at } of lines(file)) {
    if (!isObject(p)) continue;
    if (type === "session_meta" && !meta) {
      if (p.parent_thread_id || p.thread_source === "subagent") return null;
      meta = p;
    } else if (type === "event_msg" && (p.type === "user_message" || p.type === "agent_message") && typeof p.message === "string") {
      events.push({ who: p.type === "user_message" ? "user" : "assistant", text: p.message, at });
    } else if (type === "response_item" && p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const text = list(p.content)
        .map((c) => (typeof c.text === "string" ? c.text : ""))
        .filter((t) => p.role !== "user" || !/^\s*(<|# AGENTS\.md instructions)/.test(t))
        .join("\n\n");
      items.push({ who: p.role, text, at });
    }
  }
  const id = typeof meta?.id === "string" ? meta.id : path.basename(file, ".jsonl");
  return chat("codex", id, null, meta?.timestamp, events.length ? events : items, [folderName(meta?.cwd) ?? ""]);
}

// ---------- exports

const damaged = () => fail(422, "That zip file is damaged.");
const tooLarge = () => fail(422, "The conversations in that export are over 512 MB of text in one file, which is too large to read.");

/** The conversation files in a zip, in order, as functions that each give one text. */
function unzip(fd, size) {
  const read = (at, length) => {
    if (at < 0 || length < 0 || at + length > size) throw damaged();
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, at) !== length) throw damaged();
    return buffer;
  };
  const zip64 = () => fail(422, "That zip uses the Zip64 format, which Nexus cannot read. Unzip it and import the conversations.json files.");
  const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
  const end = tail.lastIndexOf("PK\x05\x06");
  if (end < 0 || end + 22 > tail.length) throw damaged();
  const count = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12);
  const start = tail.readUInt32LE(end + 16);
  if (count === 0xffff || length === 0xffffffff || start === 0xffffffff) throw zip64();
  if (length > 64 * 1024 * 1024) throw damaged();
  const directory = read(start, length);
  const found = [];
  for (let at = 0, n = 0; n < count; n++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const nameLength = directory.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    const name = directory.toString("utf8", at + 46, at + 46 + nameLength).split("/").at(-1);
    const match = /^conversations(?:-(\d+))?\.json$/i.exec(name);
    if (match) {
      found.push({
        order: match[1] === undefined ? -1 : Number(match[1]),
        encrypted: directory.readUInt16LE(at + 8) & 1,
        method: directory.readUInt16LE(at + 10),
        packed: directory.readUInt32LE(at + 20),
        unpacked: directory.readUInt32LE(at + 24),
        local: directory.readUInt32LE(at + 42),
      });
    }
    at = next;
  }
  return found.sort((a, b) => a.order - b.order).map((entry) => () => {
    if (entry.encrypted) throw fail(422, "That zip is protected with a password. Unzip it first.");
    if ([entry.packed, entry.unpacked, entry.local].includes(0xffffffff)) throw zip64();
    if (entry.method !== 0 && entry.method !== 8) throw fail(422, "That zip is packed in a way Nexus cannot read. Unzip it first.");
    if (entry.packed > MAX_TEXT || entry.unpacked > MAX_TEXT) throw tooLarge();
    const header = read(entry.local, 30);
    if (header.readUInt32LE(0) !== 0x04034b50) throw damaged();
    const data = read(entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.packed);
    if (entry.method === 0) return data.toString("utf8");
    try {
      // the sizes above are only claims, so the limit is set again here
      return zlib.inflateRawSync(data, { maxOutputLength: MAX_TEXT }).toString("utf8");
    } catch (error) {
      throw error.code === "ERR_BUFFER_TOO_LARGE" || error.code === "ERR_STRING_TOO_LONG" ? tooLarge() : damaged();
    }
  });
}

/** The chats of one JSON text. null when it is not an export Nexus knows. */
function parseExport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw fail(422, "That file is not valid JSON, so it may be cut off. Export it again.");
  }
  const records = list(Array.isArray(data) ? data : [data]);
  const chats = new Map();
  let known = Array.isArray(data) && !data.length;
  for (const record of records) {
    const read = isObject(record.mapping) ? fromChatGPT : Array.isArray(record.chat_messages) ? fromClaude : null;
    if (!read) continue;
    known = true;
    try {
      const one = read(record);
      if (one) chats.set(one.key, one);
    } catch {
      // one malformed record does not stop the others
    }
  }
  return known ? { chats: [...chats.values()], source: records.some((r) => r.mapping) ? "chatgpt" : "claude" } : null;
}

// ---------- notes

// a line that looks like a speaker heading would put words in someone's mouth
function quiet(text) {
  let fence = null;
  const out = text.split("\n").map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return line;
    }
    if (mark) fence = mark;
    return line.replace(/^( {0,3})(##[ \t]+(?:You|ChatGPT|Claude|Codex)\b)/, "$1\\$2");
  });
  if (fence) out.push(fence); // or the next heading would be read as code
  return out.join("\n");
}

// Appending a turn, or text to the last one, only adds to the end.
const render = (source, turns) =>
  turns.map((t) => `## ${t.who === "user" ? "You" : SOURCES[source].speaker}\n\n${quiet(t.text)}\n`).join("\n");

const two = (n) => String(n).padStart(2, "0");
const day = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export function createChats({
  vault, onChange = () => {}, home = os.homedir(),
  configDir = process.env.NEXUS_CONFIG_DIR ?? path.join(os.homedir(), ".nexus"),
}) {
  const file = path.join(configDir, "chats.json");
  const indexFile = path.join(vault.root, ".nexus", "chats.json");
  const seen = new Map(); // session file -> size and time when last read
  let timer = null, closed = false, polling = null;
  let queue = Promise.resolve();
  // imports and polls, one at a time
  const serial = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  const readJSON = (from) => {
    try {
      const data = JSON.parse(fs.readFileSync(from, "utf8"));
      return isObject(data) ? data : {};
    } catch {
      return {};
    }
  };
  function writeJSON(to, data) {
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    const tmp = `${to}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, to);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  const saved = readJSON(file)[vault.root];
  const on = Object.fromEntries(LOCAL.map((id) => [id, saved?.[id] === true]));

  // ---------- writing

  function writeOne(one, index, notes, counts) {
    const { key, source, turns } = one;
    const body = render(source, turns);
    const last = turns.at(-1).text;
    const entry = isObject(index[key]) ? index[key] : null;
    const now = { turns: turns.length, hash: versionOf(body), last: [last.length, versionOf(last)] };
    const rel = notes.get(key);
    if (!rel) {
      if (entry) return void counts.deleted++;
      const date = one.created ?? new Date();
      const made = vault.create({
        folder: `Chats/${SOURCES[source].label}`,
        name: safeName(`${day(date)} ${one.title}`),
        body,
        meta: { created: one.created?.toISOString(), chat: key, importance: 10, tags: one.tags.length ? one.tags : null },
      });
      notes.set(key, made);
      index[key] = now;
      return void counts.added++;
    }
    const old = vault.current(rel).replace(/\r\n/g, "\n");
    if (old === body) {
      index[key] = now;
      return void counts.unchanged++;
    }
    // Nexus wrote this body, so it may replace it
    if (entry ? versionOf(old) === entry.hash : body.startsWith(old)) {
      vault.update(rel, { body, extend: body.startsWith(old) });
      index[key] = now;
      return void counts.updated++;
    }
    // Edited by the user: only add. Without an index there is no telling what is new.
    let added = "";
    if (entry) {
      // the last turn written may have grown since
      const [length, hash] = Array.isArray(entry.last) ? entry.last : [];
      const grown = turns[entry.turns - 1];
      if (grown && grown.text.length > length && versionOf(grown.text.slice(0, length)) === hash) {
        added = render(source, [{ who: grown.who, text: grown.text.slice(length).trim() }]);
      }
      if (turns.length > entry.turns) added += `${added && "\n"}${render(source, turns.slice(entry.turns))}`;
    }
    // the hash stays that of Nexus's own last body, which this one will never match
    index[key] = { ...now, hash: entry?.hash ?? "" };
    if (!added) return void counts.unchanged++;
    const gap = old.endsWith("\n\n") ? "" : old.endsWith("\n") ? "\n" : "\n\n";
    vault.update(rel, { body: old + gap + added, extend: true });
    counts.updated++;
  }

  async function write(chats, stopped = () => closed) {
    const counts = { added: 0, updated: 0, unchanged: 0, deleted: 0 };
    if (!chats.length) return counts;
    // a folder that has gone must not be made again
    if (!fs.existsSync(vault.root)) throw fail(404, "The notes folder is not there any more.");
    vault.safe("Chats", "folder");
    vault.scan();
    const index = readJSON(indexFile);
    for (let i = 0; i < chats.length; i += SLICE) {
      await new Promise(setImmediate);
      if (stopped()) break;
      const notes = vault.chats();
      try {
        vault.bulk(() => {
          for (const one of chats.slice(i, i + SLICE)) {
            try {
              writeOne(one, index, notes, counts);
            } catch (error) {
              if (!error.status) throw error; // an unwritable chat is skipped, a full disk is not
            }
          }
        });
      } finally {
        writeJSON(indexFile, index);
      }
    }
    return counts;
  }

  function importFile(from) {
    return serial(async () => {
      const fd = fs.openSync(from, "r");
      try {
        const { size } = fs.fstatSync(fd);
        const magic = Buffer.alloc(4);
        fs.readSync(fd, magic, 0, 4, 0);
        let texts;
        if (magic.toString("latin1", 0, 2) === "PK") texts = unzip(fd, size);
        else if (size > MAX_TEXT) throw tooLarge();
        else texts = [() => fs.readFileSync(from, "utf8")];
        const total = { source: null, added: 0, updated: 0, unchanged: 0, deleted: 0 };
        // one file at a time, so that split exports are never all in memory
        for (const text of texts) {
          const found = parseExport(text());
          if (!found) continue;
          total.source ??= found.source;
          for (const [name, n] of Object.entries(await write(found.chats))) total[name] += n;
        }
        if (!total.source) throw fail(422, "That is not a ChatGPT or Claude export.");
        return total;
      } finally {
        fs.closeSync(fd);
      }
    });
  }

  // ---------- this computer

  function sessions(id) {
    const entries = (dir) => {
      try {
        return fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return [];
      }
    };
    const files = [];
    if (id === "claude-code") {
      const root = path.join(home, ".claude", "projects");
      for (const project of entries(root).filter((e) => e.isDirectory())) {
        const dir = path.join(root, project.name);
        for (const e of entries(dir)) if (e.isFile() && e.name.endsWith(".jsonl")) files.push(path.join(dir, e.name));
      }
    } else {
      const walk = (dir) => {
        for (const e of entries(dir)) {
          if (e.isDirectory()) walk(path.join(dir, e.name));
          else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) files.push(path.join(dir, e.name));
        }
      };
      walk(path.join(home, ".codex", "sessions"));
    }
    return files;
  }

  async function look(id) {
    const stopped = () => closed || !on[id];
    // before reading anything: otherwise every session would be read again every few seconds, for nothing
    if (!fs.existsSync(vault.root)) return;
    vault.safe("Chats", "folder");
    let batch = [], stamps = [];
    const flush = async () => {
      await write(batch, stopped);
      // remembered only once written, so that a failure is tried again
      if (!stopped()) for (const [name, stamp] of stamps) seen.set(name, stamp);
      batch = [];
      stamps = [];
    };
    for (const name of sessions(id)) {
      if (stopped()) return;
      try {
        const stat = fs.statSync(name);
        const stamp = `${stat.size}:${stat.mtimeMs}`;
        if (seen.get(name) === stamp) continue;
        stamps.push([name, stamp]);
        const one = await (id === "codex" ? readCodex : readClaudeCode)(name);
        if (one) batch.push(one);
      } catch (error) {
        console.error(`Could not read a chat: ${error.message}`);
      }
      if (stamps.length >= SLICE) await flush();
    }
    await flush();
  }

  /** One look at every source that is on. A look already waiting is shared. */
  function poll() {
    return (polling ??= serial(async () => {
      for (const id of LOCAL) {
        if (closed || !on[id]) continue;
        try {
          await look(id);
        } catch (error) {
          console.error(`Could not add chats: ${error.message}`);
        }
      }
    }).finally(() => (polling = null)));
  }

  // ---------- the interface

  const state = () => ({
    sources: LOCAL.map((id) => ({ id, label: SOURCES[id].label, on: on[id], found: sessions(id).length })),
  });

  function set(body) {
    if (!LOCAL.includes(body?.id) || typeof body.on !== "boolean") throw fail(400, "Choose Claude Code or Codex, on or off.");
    writeJSON(file, { ...readJSON(file), [vault.root]: { ...on, [body.id]: body.on } });
    on[body.id] = body.on;
    onChange();
    // a look under way may have passed this source already
    if (body.on) (polling ?? Promise.resolve()).then(poll);
    return state();
  }

  return {
    state,
    set,
    importFile,
    poll,
    start() {
      poll();
      timer = setInterval(poll, EVERY);
      timer.unref();
    },
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}

// Seals: fingerprints of notes and older versions, chained, and timestamped in public once that is turned on.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./vault.js";
import { APPEND, PREPEND, SHA256, MAX_RESPONSE, parse, serialize, merge, pending, heights, chain, detached } from "./ots.js";

const CALENDARS = ["https://a.pool.opentimestamps.org", "https://b.pool.opentimestamps.org", "https://a.pool.eternitywall.com"];
// a proof names where to ask next, and only these are asked
const UPGRADE_HOSTS = [".calendar.opentimestamps.org", ".calendar.eternitywall.com", ".calendar.catallaxy.com"];
const HOUR = 3_600_000;
const SETTLE = 60_000;
const RESEND = 10 * 60_000;
const EVERY = 10_000;
const TIMEOUT = 20_000;
const MAX_PROOF = 100_000;
const SLICE_MS = 20;

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const bytes = (hex) => Buffer.from(hex, "hex");
const isHex = (v, n) => typeof v === "string" && v.length === n * 2 && /^[0-9a-f]+$/.test(v);

const valid = (s) =>
  typeof s?.at === "string" && !Number.isNaN(Date.parse(s.at)) && (s.previous === null || isHex(s.previous, 32)) && isHex(s.root, 32) &&
  Array.isArray(s.items) && s.items.length > 0 &&
  s.items.every((i) => typeof i?.path === "string" && isHex(i.hash, 32) && isHex(i.nonce, 16)) &&
  Array.isArray(s.stamps) &&
  s.stamps.every((t) => typeof t?.calendar === "string" && typeof t.proof === "string" && (t.block === null || Number.isInteger(t.block)));

/** The layers of the tree, leaves first. The first leaf holds what is not a file: the time, the seal before and the paths. */
function layers(seal) {
  const head = Buffer.from(JSON.stringify([seal.at, seal.previous, seal.items.map((i) => i.path)]));
  const out = [[sha256(head), ...seal.items.map((i) => sha256(bytes(i.hash), bytes(i.nonce)))]];
  while (out.at(-1).length > 1) {
    const below = out.at(-1);
    out.push(Array.from({ length: Math.ceil(below.length / 2) }, (_, i) =>
      2 * i + 1 < below.length ? sha256(below[2 * i], below[2 * i + 1]) : below[2 * i]));
  }
  return out;
}
const rootOf = (tree) => tree.at(-1)[0].toString("hex");

/** The operations that lead from an item's file hash to the root. */
function pathTo(seal, tree, item) {
  const ops = [{ tag: APPEND, arg: bytes(seal.items[item].nonce) }, { tag: SHA256 }];
  let at = item + 1; // after the first leaf
  for (const layer of tree.slice(0, -1)) {
    const other = layer[at ^ 1];
    if (other) ops.push({ tag: at & 1 ? PREPEND : APPEND, arg: other }, { tag: SHA256 });
    at >>= 1;
  }
  return ops;
}

export function createSeals({
  vault, configDir = process.env.NEXUS_CONFIG_DIR ?? path.join(os.homedir(), ".nexus"),
  fetch = globalThis.fetch, calendars = CALENDARS, onChange = () => {}, now = Date.now,
}) {
  const settings = path.join(configDir, "seals.json");
  const dir = path.join(vault.root, ".nexus", "seals");
  const hashes = new Map(); // path -> { stamp, hash }
  const parsed = new Map(); // seal file -> { stamp, seal }
  const askAt = new Map(); // seal file -> when to ask its calendars again
  const stopping = new AbortController();
  let closed = false, timer = null, error = null;
  let dirtySince = null, sealedAt = 0, sendAt = 0;

  // sealing and the network wait separately, so a slow calendar never holds up "seal now"
  const queue = () => {
    let last = Promise.resolve();
    return (task) => {
      const run = last.then(task);
      last = run.catch(() => {});
      return run;
    };
  };
  const sealing = queue(), network = queue();

  // ---------- files

  const readJSON = (from) => {
    try {
      return JSON.parse(fs.readFileSync(from, "utf8"));
    } catch {
      return null;
    }
  };

  // read every time, so that turning it off anywhere stops the next request
  const isPublic = () => readJSON(settings)?.[vault.root]?.public === true;

  function writeAtomic(to, data, mode) {
    const tmp = path.join(path.dirname(to), `.tmp-${randomBytes(6).toString("hex")}`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode });
      fs.renameSync(tmp, to);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  const linked = () => [path.dirname(dir), dir].some((p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());

  function ready() {
    // a folder that has gone must not be made again
    if (!fs.existsSync(vault.root)) throw fail(404, "The notes folder is not there any more.");
    if (linked()) throw fail(422, "The seals folder is a link, so Nexus leaves it alone.");
    fs.mkdirSync(dir, { recursive: true });
  }

  /** Every seal, oldest first, and the names of the files that cannot be read as one. */
  function load() {
    const seals = [], damaged = [];
    if (linked()) return { seals, damaged };
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch (cause) {
      if (cause.code !== "ENOENT") damaged.push("seals");
    }
    for (const name of names) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      let entry = parsed.get(name);
      if (entry?.stamp !== stamp) {
        const seal = stat.isFile() ? readJSON(file) : null;
        parsed.set(name, (entry = { stamp, seal: valid(seal) ? seal : null }));
      }
      if (entry.seal) seals.push({ ...entry.seal, name });
      else damaged.push(name);
    }
    seals.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.name < b.name ? -1 : 1));
    return { seals, damaged };
  }

  // ---------- fingerprints

  /** [{ path, hash }] of everything a seal covers, in slices so that the server keeps answering. */
  async function fingerprints() {
    const out = [];
    const files = vault.sealable();
    let since = Date.now();
    for (const rel of files) {
      if (Date.now() - since > SLICE_MS) {
        await new Promise(setImmediate);
        since = Date.now();
      }
      if (closed) break;
      try {
        const full = path.join(vault.root, rel);
        const stat = fs.statSync(full);
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        let entry = hashes.get(rel);
        if (entry?.stamp !== stamp) hashes.set(rel, (entry = { stamp, hash: sha256(fs.readFileSync(full)).toString("hex") }));
        out.push({ path: rel, hash: entry.hash });
      } catch {
        // gone or unreadable since the list was made: the next look has it
      }
    }
    return out;
  }

  // ---------- sealing

  async function makeSeal() {
    sealedAt = now(); // also after a failure, so that it is not tried every few seconds
    ready();
    dirtySince = null;
    const found = await fingerprints();
    if (closed) return;
    // Read the seals only now, after the slow part: another Nexus on this folder may have sealed meanwhile.
    // Two that still write at once only fork the chain, which checks out: every `previous` is there.
    const { seals } = load();
    const known = new Set(seals.flatMap((s) => s.items.map((i) => i.hash)));
    const items = [];
    for (const { path: rel, hash } of found) {
      if (known.has(hash)) continue;
      known.add(hash);
      items.push({ path: rel, hash, nonce: randomBytes(16).toString("hex") });
    }
    if (!items.length) return;
    const followed = new Set(seals.map((s) => s.previous));
    const previous = seals.findLast((s) => !followed.has(s.root))?.root ?? null;
    const seal = { at: new Date(now()).toISOString(), previous, items, root: "", stamps: [] };
    seal.root = rootOf(layers(seal));
    const name = `${seal.at.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}.json`;
    writeAtomic(path.join(dir, name), seal);
    sendAt = 0;
    onChange();
  }

  const sealNow = () => sealing(async () => {
    try {
      await makeSeal();
      error = null;
    } catch (cause) {
      dirtySince ??= now();
      error = cause.status ? cause.message : "A seal could not be written.";
      throw cause;
    }
  });

  // ---------- calendars

  /** The body of one request, or null when the public timestamp is off. */
  async function request(url, body) {
    if (closed || !isPublic()) return null;
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      body,
      headers: { accept: "application/vnd.opentimestamps.v1", "user-agent": "nexus" },
      redirect: "error",
      signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(TIMEOUT)]),
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new Error(`Calendar answered ${res.status}`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_RESPONSE) throw new Error("Calendar answered too much");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** Writes stamps into a seal file as it is now, keeping those another process added. */
  function keep(name, stamps) {
    ready();
    const file = path.join(dir, name);
    const seal = readJSON(file);
    if (!valid(seal)) return;
    const all = new Map(seal.stamps.map((s) => [s.calendar, s]));
    for (const stamp of stamps) if (!all.get(stamp.calendar)?.block) all.set(stamp.calendar, stamp);
    writeAtomic(file, { ...seal, stamps: [...all.values()] });
    onChange();
  }

  const treeOf = (seal, stamp) => parse(Buffer.from(stamp.proof, "base64"), bytes(seal.root), MAX_PROOF);

  async function submit(seal) {
    // one nonce for all calendars: what they get says nothing about the root
    const nonce = randomBytes(16);
    const ops = [{ tag: APPEND, arg: nonce }, { tag: SHA256 }];
    const digest = sha256(bytes(seal.root), nonce);
    const answers = await Promise.all(calendars.map(async (calendar) => {
      try {
        const answer = await request(`${calendar}/digest`, digest);
        if (!answer) return null;
        const tree = parse(answer, digest);
        if (!pending(tree).length) return null;
        return { calendar, proof: serialize(chain(bytes(seal.root), ops, tree)).toString("base64"), block: null };
      } catch {
        return null;
      }
    }));
    const stamps = answers.filter(Boolean);
    if (stamps.length) keep(seal.name, stamps);
    return stamps.length > 0;
  }

  async function upgrade(seal) {
    for (const stamp of seal.stamps) {
      let tree;
      try {
        tree = treeOf(seal, stamp);
      } catch {
        continue;
      }
      for (const { node, uri } of pending(tree)) {
        try {
          const url = new URL(uri);
          if (url.protocol !== "https:" || url.port || url.pathname !== "/" || !UPGRADE_HOSTS.some((h) => url.hostname.endsWith(h))) continue;
          const answer = await request(`${url.origin}/timestamp/${node.msg.toString("hex")}`);
          if (!answer) continue;
          const more = parse(answer, node.msg);
          // only an answer that reaches Bitcoin is kept, so that a proof cannot be made to grow forever
          if (!heights(more).length) continue;
          merge(node, more);
          const proof = serialize(tree);
          if (proof.length > MAX_PROOF) continue;
          keep(seal.name, [{ ...stamp, proof: proof.toString("base64"), block: Math.min(...heights(tree)) }]);
          return; // one good calendar is enough
        } catch {
          // not there yet, or no network
        }
      }
    }
  }

  /** Sends what waits to be sent, and asks about what is due. */
  const send = () => network(async () => {
    if (closed || !isPublic()) return;
    const { seals } = load();
    if (now() >= sendAt) {
      for (const seal of seals.filter((s) => !s.stamps.length)) {
        if (closed || !isPublic()) return;
        if (await submit(seal)) {
          askAt.set(seal.name, now() + 2 * HOUR);
          error = null;
        } else {
          sendAt = now() + RESEND;
          if (isPublic()) error = "The calendars could not be reached. Nexus will try again.";
          onChange();
          break;
        }
      }
    }
    for (const seal of seals) {
      if (closed || !isPublic()) return;
      if (!seal.stamps.length || seal.stamps.some((s) => s.block !== null)) continue;
      if (now() < (askAt.get(seal.name) ?? Date.parse(seal.at) + 2 * HOUR)) continue;
      askAt.set(seal.name, now() + 6 * HOUR);
      await upgrade(seal);
    }
  });

  /** One look: seal what has waited long enough, then talk to the calendars. */
  async function tick() {
    if (closed) return;
    try {
      if (dirtySince !== null && now() - dirtySince >= SETTLE && now() - sealedAt >= HOUR) await sealNow();
      await send();
    } catch (cause) {
      if (!cause.status) console.error(`Could not seal: ${cause.message}`);
    }
  }

  // ---------- the interface

  const waits = (seal) => !seal.stamps.some((s) => s.block !== null);

  function state() {
    const { seals } = load();
    return { public: isPublic(), last: seals.at(-1)?.at ?? null, count: seals.length, waiting: seals.filter(waits).length, error };
  }

  function set(body) {
    if (typeof body?.public !== "boolean") throw fail(400, "The public timestamp is on or off.");
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeAtomic(settings, { ...readJSON(settings), [vault.root]: { public: body.public } }, 0o600);
    if (!body.public) error = null;
    sendAt = 0;
    send().catch((cause) => console.error(`Could not send seals: ${cause.message}`));
    onChange();
    return state();
  }

  async function run() {
    await sealNow();
    send().catch((cause) => console.error(`Could not send seals: ${cause.message}`));
    return state();
  }

  async function check() {
    const present = new Set((await fingerprints()).map((f) => f.hash));
    const { seals, damaged } = load();
    const roots = new Set(seals.map((s) => s.root));
    const sealed = new Set();
    let problem = null;
    if (linked()) problem = "The seals folder is a link, so Nexus does not read it.";
    else if (damaged.length) problem = `The seal file ${damaged[0]} is damaged.`;
    for (const seal of seals) {
      for (const item of seal.items) sealed.add(item.hash);
      if (rootOf(layers(seal)) !== seal.root) problem ??= `The seal of ${seal.at} has been changed.`;
      else if (seal.previous && !roots.has(seal.previous)) problem ??= `The seal before the one of ${seal.at} is missing or has been changed.`;
    }
    const changed = [...sealed].filter((hash) => !present.has(hash)).length;
    return { ok: !problem, seals: seals.length, files: sealed.size, changed, problem };
  }

  /** The best seal holding the note as it is now: in Bitcoin, else sent, else the oldest. */
  function find(rel) {
    vault.current(rel); // the same rules and errors as reading a note
    const hash = sha256(fs.readFileSync(vault.safe(rel))).toString("hex");
    const rank = (s) => (!waits(s) ? 0 : s.stamps.length ? 1 : 2);
    const seal = load().seals.filter((s) => s.items.some((i) => i.hash === hash)).sort((a, b) => rank(a) - rank(b))[0];
    return { hash, seal };
  }

  function note(rel) {
    const { seal } = find(rel);
    if (!seal) return { at: null };
    const blocks = seal.stamps.map((s) => s.block).filter((b) => b !== null);
    return { at: seal.at, block: blocks.length ? Math.min(...blocks) : null, waiting: !blocks.length };
  }

  function proof(rel) {
    const { hash, seal } = find(rel);
    const none = fail(409, "This note as it is now has no public timestamp yet.");
    if (!seal?.stamps.length) throw none;
    const tree = layers(seal);
    if (rootOf(tree) !== seal.root) throw fail(409, "The seal of this note has been changed, so it proves nothing.");
    let stamps;
    for (const stamp of seal.stamps) {
      try {
        const next = treeOf(seal, stamp);
        stamps = stamps ? merge(stamps, next) : next;
      } catch {
        // a damaged stamp: the others still count
      }
    }
    if (!stamps) throw none;
    return detached(bytes(hash), pathTo(seal, tree, seal.items.findIndex((i) => i.hash === hash)), stamps);
  }

  return {
    state, set, run, check, note, proof, tick,
    start() {
      dirtySince = now();
      sealedAt = Date.parse(load().seals.at(-1)?.at) || 0;
      vault.onChange(() => (dirtySince ??= now()));
      timer = setInterval(tick, EVERY);
      timer.unref();
    },
    close() {
      closed = true;
      stopping.abort();
      clearInterval(timer);
    },
  };
}

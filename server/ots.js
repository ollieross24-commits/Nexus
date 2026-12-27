// The OpenTimestamps binary format, after python-opentimestamps. A timestamp is a tree: each node is a message,
// with attestations about it and operations that lead on from it. What calendars send is hostile until parsed here.
import { createHash } from "node:crypto";

export const APPEND = 0xf0, PREPEND = 0xf1, SHA256 = 0x08;
const HASHES = { 0x02: "sha1", 0x03: "ripemd160", [SHA256]: "sha256", 0x67: null }; // keccak256: Node cannot run it
const PENDING = "83dfe30d2ef90c8e", BITCOIN = "0588960d73d71901";
const MAGIC = Buffer.from("004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294", "hex");
const MAX_MESSAGE = 4096, MAX_PAYLOAD = 8192, MAX_DEPTH = 200;
export const MAX_RESPONSE = 10_000;

const bad = () => new Error("Not a timestamp.");
const node = (msg) => ({ msg, attestations: new Map(), ops: new Map() });

function varuint(value) {
  const out = [];
  for (; value > 0x7f; value = Math.floor(value / 128)) out.push((value % 128) | 0x80);
  return Buffer.from([...out, value]);
}
const varbytes = (data) => Buffer.concat([varuint(data.length), data]);

/** The message after an operation, null when it cannot be worked out here. */
function apply(tag, arg, msg) {
  if (msg === null) return null;
  if (arg) {
    if (msg.length + arg.length > MAX_MESSAGE) throw bad();
    return Buffer.concat(tag === APPEND ? [msg, arg] : [arg, msg]);
  }
  try {
    return HASHES[tag] ? createHash(HASHES[tag]).update(msg).digest() : null;
  } catch {
    return null; // an OpenSSL without ripemd160
  }
}

function reader(buffer) {
  let at = 0;
  const take = (n) => {
    if (n > buffer.length - at) throw bad();
    return buffer.subarray(at, (at += n));
  };
  const number = () => {
    let value = 0;
    for (let i = 0; i < 9; i++) {
      const byte = take(1)[0];
      value += (byte & 0x7f) * 128 ** i;
      if (!(byte & 0x80)) {
        if (!Number.isSafeInteger(value)) throw bad();
        return value;
      }
    }
    throw bad();
  };
  const bytes = (max, min = 0) => {
    const length = number();
    if (length > max || length < min) throw bad();
    return take(length);
  };
  return { take, number, bytes, done: () => at === buffer.length };
}

/** What an attestation says, or null for a kind Nexus does not know. Throws when a known kind is malformed. */
function said(tag, payload) {
  if (tag !== PENDING && tag !== BITCOIN) return null;
  const read = reader(payload);
  let out;
  if (tag === PENDING) {
    const uri = read.bytes(1000).toString("latin1");
    if (!/^[\w./:-]*$/.test(uri)) throw bad();
    out = { uri };
  } else {
    const height = read.number();
    if (height > 0xffffffff) throw bad();
    out = { height };
  }
  if (!read.done()) throw bad();
  return out;
}

/** The tree in `buffer`, which the format does not tie to a message, so the message is given. */
export function parse(buffer, msg, max = MAX_RESPONSE) {
  if (buffer.length > max) throw bad();
  const read = reader(buffer);
  function tree(msg, depth) {
    if (depth > MAX_DEPTH) throw bad();
    const out = node(msg);
    for (let more = true; more;) {
      let tag = read.take(1)[0];
      more = tag === 0xff;
      if (more) tag = read.take(1)[0];
      if (tag === 0) {
        const type = read.take(8).toString("hex");
        const payload = read.bytes(MAX_PAYLOAD);
        said(type, payload);
        out.attestations.set(type + payload.toString("hex"), { tag: type, payload });
        continue;
      }
      let arg = null;
      if (tag === APPEND || tag === PREPEND) arg = read.bytes(MAX_MESSAGE, 1);
      else if (!Object.hasOwn(HASHES, tag)) throw bad();
      const key = opKey(tag, arg);
      if (out.ops.has(key)) throw bad();
      out.ops.set(key, { tag, arg, next: tree(apply(tag, arg, msg), depth + 1) });
    }
    return out;
  }
  const out = tree(msg, 0);
  if (!read.done()) throw bad();
  return out;
}

const opKey = (tag, arg) => tag.toString(16).padStart(2, "0") + (arg?.toString("hex") ?? "");
const sorted = (map) => [...map.keys()].sort().map((key) => map.get(key));

export function serialize(tree) {
  const out = [];
  function write(at) {
    const items = [...sorted(at.attestations), ...sorted(at.ops)];
    if (!items.length) throw bad();
    items.forEach((item, i) => {
      if (i < items.length - 1) out.push(Buffer.from([0xff]));
      if (item.payload) return out.push(Buffer.from([0]), Buffer.from(item.tag, "hex"), varbytes(item.payload));
      out.push(Buffer.from([item.tag]));
      if (item.arg) out.push(varbytes(item.arg));
      write(item.next);
    });
  }
  write(tree);
  return Buffer.concat(out);
}

/** Adds what `from` knows about the same message. */
export function merge(into, from) {
  for (const [key, attestation] of from.attestations) into.attestations.set(key, attestation);
  for (const [key, op] of from.ops) {
    const own = into.ops.get(key);
    if (own) merge(own.next, op.next);
    else into.ops.set(key, op);
  }
  return into;
}

/** Every [node, what it says] below and at `tree` whose message is known. */
function* attested(tree) {
  if (tree.msg === null) return;
  for (const { tag, payload } of tree.attestations.values()) {
    const what = said(tag, payload);
    if (what) yield [tree, what];
  }
  for (const { next } of tree.ops.values()) yield* attested(next);
}

/** Where a calendar was promised more: the node whose message to ask about, and the calendar's address. */
export const pending = (tree) => [...attested(tree)].filter(([, w]) => w.uri !== undefined).map(([at, w]) => ({ node: at, uri: w.uri }));
/** Bitcoin block numbers the tree names. Not checked against the chain. */
export const heights = (tree) => [...attested(tree)].filter(([at, w]) => w.height !== undefined && at.msg.length === 32).map(([, w]) => w.height);

/** A chain of operations from `msg`, ending in `end`, a tree for the message they lead to. */
export function chain(msg, ops, end) {
  const first = node(msg);
  let at = first;
  for (const { tag, arg = null } of ops) {
    const next = node(apply(tag, arg, at.msg));
    at.ops.set(opKey(tag, arg), { tag, arg, next });
    at = next;
  }
  merge(at, end);
  return first;
}

/** The bytes of an .ots file for the file with this SHA-256. */
export const detached = (hash, ops, tree) => Buffer.concat([MAGIC, Buffer.from([1, SHA256]), hash, serialize(chain(hash, ops, tree))]);

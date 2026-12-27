import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createSeals } from "../server/seals.js";
import { createVault } from "../server/vault.js";
import { parse, serialize, pending, heights, chain, APPEND, SHA256 } from "../server/ots.js";
import { serve, tempDir, read } from "./helpers.js";

const HOUR = 3_600_000;
const sha = (data) => createHash("sha256").update(data).digest();
const MAGIC = 31 + 2; // header, version, hash op
const URI = "https://alice.btc.calendar.opentimestamps.org";

const varbytes = (b) => Buffer.concat([Buffer.from([b.length]), b]); // under 128 bytes
const attestation = (tag, payload) => Buffer.concat([Buffer.from([0]), Buffer.from(tag, "hex"), varbytes(payload)]);
const promise = (uri = URI) => attestation("83dfe30d2ef90c8e", varbytes(Buffer.from(uri)));
const inBlock = (height) => attestation("0588960d73d71901", Buffer.from([(height & 127) | 128, ((height >> 7) & 127) | 128, height >> 14]));

/** A calendar as fetch: POST gets a promise, GET gets `upgraded`. */
function calendar({ uri = URI, upgraded = null, answer } = {}) {
  const self = { calls: [], down: false, upgraded };
  self.fetch = async (url, options) => {
    self.calls.push({ url, ...options });
    if (self.down) throw new TypeError("fetch failed");
    if (answer) return answer(url, options);
    if (options.method === "POST") return new Response(Buffer.concat([Buffer.from([APPEND]), varbytes(Buffer.from("cal")), Buffer.from([SHA256]), promise(uri)]));
    return self.upgraded ? new Response(self.upgraded) : new Response("Pending confirmation", { status: 404 });
  };
  return self;
}

function setup(t, files = { "a.md": "alpha\n", "b.md": "beta\n" }, fake = calendar()) {
  const dir = tempDir(t, files);
  const configDir = tempDir(t);
  const vault = createVault(dir);
  const clock = { time: Date.parse("2026-12-27T10:00:00Z") };
  const seals = createSeals({ vault, configDir, fetch: fake.fetch, calendars: ["https://cal.example"], now: () => clock.time });
  t.after(() => seals.close());
  const folder = path.join(dir, ".nexus/seals");
  const files_ = () => fs.readdirSync(folder).sort();
  const sealed = () => files_().map((name) => JSON.parse(fs.readFileSync(path.join(folder, name))));
  const later = async (ms) => {
    clock.time += ms;
    await seals.tick();
  };
  const turnOn = async () => {
    seals.set({ public: true });
    await seals.tick();
  };
  return { dir, vault, seals, fake, folder, files: files_, sealed, later, turnOn, clock };
}

test("root, chain, nothing twice, older versions, log left out", async (t) => {
  const { dir, vault, seals, sealed, clock } = setup(t, {
    "a.md": "alpha\n", "b.md": "beta\n", "copy.md": "beta\n",
    "Activity log/2026-12-27.md": "secret\n",
    ".nexus/history/Activity log/2026-12-27.md/2026-12-26T10-00-00-000Z.md": "old secret\n",
    "raw/text/r.md": "raw\n",
  });
  fs.symlinkSync(path.join(dir, "Activity log"), path.join(dir, "Other"));
  await seals.run();
  const [first] = sealed();
  assert.deepEqual(first.items.map((i) => i.path).sort(), ["a.md", "b.md"]);
  assert.equal(first.previous, null);
  const leaf = (i) => sha(Buffer.from(i.hash + i.nonce, "hex"));
  const head = (s) => sha(JSON.stringify([s.at, s.previous, s.items.map((i) => i.path)]));
  const [one, two] = first.items.map(leaf);
  // three leaves: the odd one moves up as it is
  assert.equal(first.root, sha(Buffer.concat([sha(Buffer.concat([head(first), one])), two])).toString("hex"));
  assert.equal(first.items[0].hash, sha(read(dir, first.items[0].path)).toString("hex"));

  await seals.run();
  assert.equal(sealed().length, 1);

  clock.time += 1000;
  vault.save("a.md", "alpha two\n", vault.get("a.md").version);
  await seals.run();
  const second = sealed()[1];
  assert.equal(second.previous, first.root);
  assert.equal(second.items.length, 1); // the old text is sealed already
  assert.equal(second.root, sha(Buffer.concat([head(second), leaf(second.items[0])])).toString("hex"));
  assert.deepEqual(await seals.check(), { ok: true, seals: 2, files: 3, changed: 0, problem: null });

  fs.writeFileSync(path.join(dir, "b.md"), "edited outside\n");
  fs.rmSync(path.join(dir, "copy.md"));
  assert.deepEqual(await seals.check(), { ok: true, seals: 2, files: 3, changed: 1, problem: null });
});

test("tampering is found", async (t) => {
  const { dir, seals, folder, files, clock } = setup(t);
  for (const text of ["one\n", "two\n", "three\n"]) {
    fs.writeFileSync(path.join(dir, `${text.trim()}.md`), text);
    clock.time += 1000;
    await seals.run();
  }
  const [first, middle] = files().map((name) => path.join(folder, name));
  const good = fs.readFileSync(first, "utf8");
  const edited = JSON.parse(good);
  edited.items[0].hash = sha("forged").toString("hex");
  fs.writeFileSync(first, JSON.stringify(edited));
  assert.match((await seals.check()).problem, /has been changed/);

  for (const broken of ["{", "null", '{"items":[1]}']) {
    fs.writeFileSync(first, broken);
    const result = await seals.check();
    assert.equal(result.ok, false);
    assert.match(result.problem, /damaged/);
    assert.equal(seals.state().count, 2);
  }
  fs.writeFileSync(first, good);
  assert.equal((await seals.check()).ok, true);
  fs.rmSync(middle);
  assert.match((await seals.check()).problem, /missing/);
});

test("a linked seals folder is refused", async (t) => {
  const { dir, seals } = setup(t);
  const elsewhere = tempDir(t);
  fs.mkdirSync(path.join(dir, ".nexus"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(dir, ".nexus/seals"));
  await assert.rejects(seals.run(), /is a link/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal((await seals.check()).ok, false);
});

test("off sends nothing; no network then a retry; upgrade to a block", async (t) => {
  const fake = calendar();
  const { seals, sealed, later, turnOn } = setup(t, undefined, fake);
  await seals.run();
  await later(48 * HOUR);
  assert.equal(fake.calls.length, 0);

  fake.down = true;
  await turnOn();
  assert.equal(fake.calls.length, 1);
  assert.match(seals.state().error, /reached/);
  assert.deepEqual(sealed()[0].stamps, []);
  await later(60_000);
  assert.equal(fake.calls.length, 1);
  fake.down = false;
  await later(10 * 60_000);
  assert.equal(seals.state().error, null);
  const [{ root, stamps: [stamp] }] = sealed();
  assert.equal(stamp.block, null);
  const sent = fake.calls.at(-1);
  assert.equal(sent.url, "https://cal.example/digest");
  assert.equal(sent.redirect, "error");
  assert.equal(sent.headers.accept, "application/vnd.opentimestamps.v1");
  assert.equal(sent.body.length, 32);
  assert.ok(!sent.body.equals(Buffer.from(root, "hex")));
  assert.equal(seals.note("a.md").waiting, true);

  const asked = () => fake.calls.filter((c) => c.method === "GET");
  await later(HOUR);
  assert.equal(asked().length, 0);
  await later(HOUR);
  assert.equal(asked().length, 1);
  const commitment = sha(Buffer.concat([sent.body, Buffer.from("cal")]));
  assert.equal(asked()[0].url, `${URI}/timestamp/${commitment.toString("hex")}`);
  await later(HOUR);
  assert.equal(asked().length, 1);
  fake.upgraded = inBlock(900_000);
  await later(5 * HOUR);
  assert.equal(seals.state().waiting, 0);
  assert.deepEqual(seals.note("a.md"), { at: sealed()[0].at, block: 900_000, waiting: false });
  const count = fake.calls.length;
  await later(24 * HOUR);
  assert.equal(fake.calls.length, count);
});

test("turned off while waiting: nothing is asked", async (t) => {
  const fake = calendar();
  const { seals, later, turnOn } = setup(t, undefined, fake);
  await seals.run();
  await turnOn();
  seals.set({ public: false });
  await later(48 * HOUR);
  assert.equal(fake.calls.length, 1);
});

test("hostile calendar answers", async (t) => {
  const deep = Buffer.alloc(3000, SHA256);
  const cases = {
    huge: new Response(Buffer.alloc(20_000, 0xff)),
    endless: new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(4096)) })),
    deep: new Response(Buffer.concat([deep, promise()])),
    long: new Response(Buffer.concat([Buffer.from([APPEND, 0xff, 0x7f]), Buffer.alloc(8), promise()])),
    truncated: new Response(promise().subarray(0, 12)),
    trailing: new Response(Buffer.concat([promise(), Buffer.from([0])])),
    uri: new Response(promise("https://x.example/?q=<script>")),
    empty: new Response(Buffer.alloc(0)),
    unknownOp: new Response(Buffer.from([0x99, 0])),
    noPromise: new Response(inBlock(5)),
    error: new Response(promise(), { status: 500 }),
  };
  for (const [name, response] of Object.entries(cases)) {
    const { seals, sealed, turnOn } = setup(t, undefined, calendar({ answer: () => response }));
    await seals.run();
    await turnOn();
    assert.deepEqual(sealed()[0].stamps, [], name);
  }
  // a promise that points somewhere else is never followed
  for (const uri of ["http://a.calendar.opentimestamps.org", "https://evil.example", "https://calendar.opentimestamps.org.evil.example", "https://a.calendar.opentimestamps.org:8443", "https://a.calendar.opentimestamps.org/x"]) {
    const fake = calendar({ uri });
    const { seals, later, turnOn } = setup(t, undefined, fake);
    await seals.run();
    await turnOn();
    await later(48 * HOUR);
    assert.equal(fake.calls.length, 1, uri);
  }
  // an upgrade that does not reach Bitcoin changes nothing
  const fake = calendar({ upgraded: promise("https://b.calendar.opentimestamps.org") });
  const { seals, sealed, later, turnOn } = setup(t, undefined, fake);
  await seals.run();
  await turnOn();
  const before = sealed();
  await later(48 * HOUR);
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(sealed(), before);
});

test("the format reads back what it writes", () => {
  const msg = randomBytes(32);
  const tree = chain(msg, [{ tag: APPEND, arg: randomBytes(8) }, { tag: SHA256 }], parse(Buffer.concat([Buffer.from([0xff]), inBlock(70_000), promise()]), msg));
  const data = serialize(tree);
  assert.deepEqual(serialize(parse(data, msg)), data);
  assert.equal(pending(parse(data, msg))[0].uri, URI);
  assert.deepEqual(heights(parse(data, msg)), [70_000]);
});

test("routes and the proof", async (t) => {
  const fake = calendar();
  let seals;
  const name = "Plan (a) é.md";
  const { dir, request } = await serve(t, { [name]: "words\n", "b.md": "b\n", "c.md": "c\n" }, null, {
    seals: ({ vault }) => (seals = createSeals({ vault, configDir: tempDir(t), fetch: fake.fetch, calendars: ["https://cal.example"] })),
  });
  t.after(() => seals.close());
  const url = `/api/seals/proof?path=${encodeURIComponent(name)}`;
  const about = `/api/seals/note?path=${encodeURIComponent(name)}`;
  assert.deepEqual((await request("GET", about)).data, { at: null });
  assert.equal((await request("POST", "/api/seals", { headers: { "x-nexus": "" } })).status, 403);
  assert.equal((await request("POST", "/api/seals")).data.count, 1);
  assert.equal((await request("GET", url)).status, 409);
  assert.equal((await request("PUT", "/api/seals", { body: { public: "yes" } })).status, 400);
  assert.equal((await request("PUT", "/api/seals", { body: { public: true } })).data.public, true);
  await seals.tick();
  assert.equal((await request("GET", "/api/seals")).data.waiting, 1);
  assert.equal((await request("GET", "/api/seals/check")).data.ok, true);

  const res = await request("GET", url);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/vnd.opentimestamps.ots");
  assert.match(res.headers["content-disposition"], /^attachment; .*filename\*=UTF-8''Plan%20%28a%29%20%C3%A9\.md\.ots$/);
  const bytes = seals.proof(name);
  const hash = sha(read(dir, name));
  assert.deepEqual(bytes.subarray(MAGIC, MAGIC + 32), hash);
  assert.equal(pending(parse(bytes.subarray(MAGIC + 32), hash, 100_000))[0].uri, URI);

  assert.equal((await request("GET", "/api/seals/proof?path=../x.md")).status, 400);
  assert.equal((await request("GET", "/api/seals/proof?path=gone.md")).status, 404);
  fs.writeFileSync(path.join(dir, name), "words, edited\n");
  assert.equal((await request("GET", url)).status, 409);
});

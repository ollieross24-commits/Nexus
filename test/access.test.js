import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createAccess } from "../server/access.js";
import { serve, tempDir, read } from "./helpers.js";

const SECRET = "---\ntitle: Zyxtitle\ntags: [zyxtag]\n---\nkestrel zyxbody lives here.";
const LOG = "---\nimportance: 0\n---\n## 09:00\nkestrel logbody";
const VAULT = () => ({
  "Zyxfolder/zyxname.md": SECRET,
  "Activity log/2026-12-27.md": LOG,
  "open.md": "---\ntags: [fine]\n---\nkestrel open note.",
  "raw/text/r.txt": "raw words",
});
// Nothing that identifies the blocked note or the log may appear anywhere in a call.
const LEAKS = /zyx|logbody|Activity log|2026-12-27/i;
const noLeak = (seen) => {
  for (const call of seen) assert.doesNotMatch(JSON.stringify({ ...call, signal: undefined }), LEAKS);
};

// kinds: the pick has a schema with notes, sorting one with a title, writing and answering none.
const fake = ({ seen = [], picks = [1, 2, 3, 4], folder = "", during = () => {} } = {}) => ({
  name: "api",
  async complete(call) {
    seen.push(call);
    await during(call);
    if (call.schema?.properties.notes) return { notes: picks };
    if (call.schema) return { title: "Made", folder, tags: ["new"], importance: 20 };
    if (call.system.startsWith("You turn")) return "Written.";
    return "Answer [[zyxname]] [[open]] [[Zyxfolder/zyxname|x]].";
  },
});

const allowOnly = (request, sections = {}, others = true) =>
  request("PUT", "/api/access", { body: { sections: { Zyxfolder: false, ...sections }, others } });
const ask = async (request, question = "kestrel?") => {
  const { data } = await request("POST", "/api/ask", { body: { question } });
  return typeof data === "string" ? data.trim().split("\n").map((l) => JSON.parse(l)).at(-1) : data;
};

test("a blocked note never reaches the provider through ask, sort, rewrite or digest", async (t) => {
  const seen = [];
  const { dir, request, settle } = await serve(t, VAULT(), fake({ seen }));
  assert.equal((await allowOnly(request)).status, 200);

  const answer = await ask(request);
  assert.deepEqual(answer.sources, ["open.md"]);
  assert.equal(answer.answer, "Answer zyxname [[open]] x.");

  for (const rewrite of [false, true]) {
    assert.equal((await request("POST", "/api/organize", { body: { paths: ["open.md"], rewrite } })).status, 200);
    await settle();
  }
  await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } });
  assert.ok((await settle()).every((j) => j.status === "done"), "jobs failed");
  assert.equal(seen.length, 7);
  noLeak(seen);

  const before = seen.length;
  for (const rewrite of [false, true]) {
    const res = await request("POST", "/api/organize", { body: { paths: ["open.md", "Zyxfolder/zyxname.md"], rewrite } });
    assert.equal(res.status, 403);
    assert.match(res.data.error, /not allowed to read/);
    assert.equal((await request("POST", "/api/organize", { body: { paths: ["Activity log/2026-12-27.md"], rewrite } })).status, 400);
  }
  await allowOnly(request, { raw: false });
  assert.equal((await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } })).status, 403);
  assert.equal(seen.length, before);
  assert.equal(read(dir, "Zyxfolder/zyxname.md"), SECRET);
});

test("by default the Activity log is blocked, and allowing it lets ask read it", async (t) => {
  const seen = [];
  const { request } = await serve(t, { "open.md": "kestrel", "Activity log/2026-12-27.md": LOG }, fake({ seen }));
  const state = (await request("GET", "/api/state")).data;
  assert.deepEqual(state.access, { sections: { "Activity log": false }, others: true, assistants: false, error: null });
  assert.equal(state.tracker, null);
  await ask(request);
  noLeak(seen);
  // `others` alone must not open the log.
  await request("PUT", "/api/access", { body: { sections: {}, others: true } });
  await ask(request);
  noLeak(seen);
  await request("PUT", "/api/access", { body: { sections: { "activity LOG": true }, others: true } });
  await ask(request);
  assert.match(seen.at(-1).content[0].text, /logbody/);
  // Readable, but still never sorted or rewritten.
  assert.equal((await request("POST", "/api/organize", { body: { paths: ["Activity log/2026-12-27.md"], rewrite: true } })).status, 400);
});

test("sorting never offers log folders or tags, even when the log is allowed", async (t) => {
  const seen = [];
  const { request, settle } = await serve(t, { "a.md": "a", "Activity log/x.md": "---\ntags: [logtag]\n---\nx" }, fake({ seen }));
  await request("PUT", "/api/access", { body: { sections: { "Activity log": true }, others: true } });
  await request("POST", "/api/organize", { body: { paths: ["a.md"], rewrite: false } });
  await settle();
  assert.doesNotMatch(seen[0].content[0].text, /logtag|Activity log/);
});

test("a corrupt access.json blocks everything until saved again", async (t) => {
  const seen = [];
  for (const bad of ["{", "[]", '{"sections":{"a":"yes"},"others":true}', '{"sections":{}}']) {
    const { request } = await serve(t, { ...VAULT(), ".nexus/access.json": bad }, fake({ seen }));
    const { access } = (await request("GET", "/api/state")).data;
    assert.equal(access.others, false);
    assert.ok(access.error, bad);
    assert.equal((await request("POST", "/api/organize", { body: { paths: ["open.md"], rewrite: false } })).status, 403);
    assert.equal((await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } })).status, 403);
    await ask(request);
    assert.doesNotMatch(seen.at(-1).content[0].text, /open note|zyx|logbody/);
    assert.equal((await allowOnly(request)).data.error, null);
  }
});

test("access revoked between choosing and reading is honoured", async (t) => {
  const seen = [];
  let app;
  const during = async (call) => {
    if (call.schema) await allowOnly(app.request, { "": false });
  };
  app = await serve(t, { "Zyxfolder/zyxname.md": SECRET, "keep/k.md": "kestrel kept", "open.md": "kestrel rootbody" }, fake({ seen, during }));
  const answer = await ask(app.request);
  assert.equal(seen.length, 2);
  const reading = seen[1].content[0].text;
  assert.match(reading, /kestrel kept/);
  assert.doesNotMatch(reading, /zyx|rootbody/i);
  assert.ok(!answer.sources.includes("open.md"));
});

test("access revoked while a job waits or runs is honoured", async (t) => {
  let release;
  const held = new Promise((done) => (release = done));
  const seen = [];
  const files = Object.fromEntries([1, 2, 3].map((n) => [`busy/${n}.md`, `busy ${n}`]));
  const { dir, request, settle } = await serve(t, { ...files, "Zyxfolder/zyxname.md": SECRET, "raw/text/r.txt": "raw words" },
    fake({ seen, during: () => held }));
  // Three rewrites fill the queue, so the two that matter wait behind them.
  await request("POST", "/api/organize", { body: { paths: Object.keys(files), rewrite: true } });
  await request("POST", "/api/organize", { body: { paths: ["Zyxfolder/zyxname.md"], rewrite: true } });
  await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } });
  assert.equal((await allowOnly(request, { busy: false, raw: false })).status, 200);
  release();
  const jobs = await settle();
  assert.ok(jobs.every((j) => j.status === "failed" && /not allowed/.test(j.error)), JSON.stringify(jobs));
  assert.equal(seen.length, 3); // the writes already sent; no sort call after the revocation
  noLeak(seen);
  assert.equal(read(dir, "busy/1.md"), "busy 1");
});

test("more than 100 blocked keyword hits do not hide an allowed one", async (t) => {
  const seen = [];
  const files = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`Zyxfolder/${i}.md`, "kestrel kestrel kestrel zyxbody"]));
  const { request } = await serve(t, { ...files, "zz.md": "one kestrel here" }, fake({ seen, picks: [] }));
  await allowOnly(request);
  await ask(request);
  assert.match(seen.at(-1).content[0].text, /one kestrel here/);
  noLeak(seen);
});

test("a model that names a blocked folder or the log files nothing there", async (t) => {
  for (const folder of ["zyxfolder", "Activity log", "Activity log/Screen text", "Brand new"]) {
    const { dir, request, settle } = await serve(t, { "a.md": "a", "Zyxfolder/zyxname.md": SECRET, "raw/text/r.txt": "raw" }, fake({ folder }));
    await allowOnly(request, { "": true }, false);
    await allowOnly(request, { "": true, raw: true }, false);
    await request("POST", "/api/organize", { body: { paths: ["a.md"], rewrite: false } });
    await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } });
    const jobs = await settle();
    assert.deepEqual(jobs.map((j) => j.note), ["a.md", "Made.md"], folder);
    assert.deepEqual(fs.readdirSync(path.join(dir, "Zyxfolder")), ["zyxname.md"]);
  }
});

test("with No folder blocked, a digest that would land there fails", async (t) => {
  const { dir, request, settle } = await serve(t, { "raw/text/r.txt": "raw" }, fake({ folder: "" }));
  await request("PUT", "/api/access", { body: { sections: { "": false }, others: true } });
  await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } });
  const [job] = await settle();
  assert.match(job.error, /No folder/);
  assert.ok(!fs.existsSync(path.join(dir, "Made.md")));
});

test("digest does not overwrite a note in a blocked section, and sends nothing", async (t) => {
  const seen = [];
  const made = "---\nsource: raw/text/r.txt\n---\nzyxbody";
  const { dir, request, settle } = await serve(t, { "Zyxfolder/zyxname.md": made, "raw/text/r.txt": "raw" }, fake({ seen }));
  await allowOnly(request);
  await request("POST", "/api/digest", { body: { paths: ["raw/text/r.txt"] } });
  const [job] = await settle();
  assert.match(job.error, /not overwritten/);
  assert.equal(seen.length, 0);
  assert.equal(read(dir, "Zyxfolder/zyxname.md"), made);
});

test("a link from an open section into a blocked one stays blocked", async (t) => {
  const seen = [];
  const { dir, request } = await serve(t, { "Zyxfolder/zyxname.md": SECRET, "open/o.md": "kestrel" }, fake({ seen }));
  fs.symlinkSync(path.join(dir, "Zyxfolder/zyxname.md"), path.join(dir, "open/alias.md"));
  await allowOnly(request);
  await ask(request);
  noLeak(seen.map((c) => ({ ...c })));
  assert.equal((await request("POST", "/api/organize", { body: { paths: ["open/alias.md"], rewrite: true } })).status, 403);
});

test("a long day of the log is cut to the lines asked about", async (t) => {
  const seen = [];
  const day = `## 09:00\n${"filler line\n".repeat(8000)}## 10:00\nthe kestrel landed\n`;
  const { request } = await serve(t, { "Activity log/d.md": day, "Activity log/e.md": "x".repeat(90_000) }, fake({ seen, picks: [1, 2] }));
  await request("PUT", "/api/access", { body: { sections: { "Activity log": true }, others: true } });
  const answer = await ask(request);
  const reading = seen.at(-1).content[0].text;
  assert.match(reading, /## 09:00\n## 10:00\nthe kestrel landed/);
  assert.doesNotMatch(reading, /filler/);
  assert.equal(reading.match(/x{1000,}/)[0].length, 60_000);
  assert.equal(answer.partial, true);
});

test("PUT /api/access validates, needs X-Nexus, and keeps odd names safe", async (t) => {
  const { dir, request } = await serve(t, { "a.md": "a" });
  const put = (body, headers) => request("PUT", "/api/access", { body, headers });
  for (const body of [{}, { sections: {} }, { sections: [], others: true }, { sections: { a: 1 }, others: true }, { sections: {}, others: "no" },
    { sections: null, others: true }, { sections: Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [i, true])), others: true }]) {
    assert.equal((await put(body)).status, 400);
  }
  assert.equal((await put({ sections: {}, others: true }, { "x-nexus": "0" })).status, 403);
  assert.ok(!fs.existsSync(path.join(dir, ".nexus/access.json")));
  const res = await put(Buffer.from('{"sections":{"__proto__":false,"constructor":true},"others":true}'));
  assert.equal(res.status, 200);
  assert.match(read(dir, ".nexus/access.json"), /"__proto__":false/);
  const access = createAccess({ root: dir });
  assert.deepEqual([access.allows("__proto__"), access.allows("constructor"), access.allows("toString")], [false, true, true]);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".nexus")).filter((f) => f.endsWith(".tmp")), []);
});

test("names compare in lower case and NFC, and another writer is noticed", (t) => {
  const dir = tempDir(t);
  const [a, b] = [createAccess({ root: dir }), createAccess({ root: dir })];
  assert.equal(b.allows("Café"), true);
  a.set({ sections: { "CAFÉ": false }, others: true });
  assert.equal(b.allows("cafe\u0301"), false);
  assert.equal(b.allowsPath("Cafe\u0301/x.md"), false);
  assert.equal(b.allowsPath("raw/text/x.txt"), true);
});

test("assistants: off unless saved as true, and kept when a save leaves it out", async (t) => {
  const { dir, request } = await serve(t, { "a.md": "a" });
  const access = createAccess({ root: dir });
  const put = (body) => request("PUT", "/api/access", { body: { sections: {}, others: true, ...body } });
  assert.equal(access.assistants(), false);
  assert.equal((await put({ assistants: true })).data.assistants, true);
  assert.equal(access.assistants(), true);
  assert.equal((await put({})).data.assistants, true);
  for (const bad of ["yes", null, 1]) assert.equal((await put({ assistants: bad })).status, 400);
  assert.equal((await put({ assistants: false })).data.assistants, false);
  assert.equal(access.assistants(), false);
  const file = path.join(dir, ".nexus/access.json");
  fs.writeFileSync(file, '{"sections":{},"others":true}');
  assert.deepEqual([access.assistants(), access.get().error], [false, null]);
  fs.writeFileSync(file, '{"sections":{},"others":true,"assistants":"yes"}');
  assert.deepEqual([access.assistants(), access.allows("a")], [false, false]);
});

test("tracker routes", async (t) => {
  const calls = [];
  const tracker = {
    state: () => ({ supported: true, on: calls.length > 0 }),
    set: async (body) => void calls.push(body),
    openSettings: () => calls.push("settings"),
    clear: () => calls.push("clear"),
  };
  const { request } = await serve(t, {}, null, { tracker });
  assert.equal((await request("GET", "/api/state")).data.tracker.on, false);
  assert.deepEqual((await request("PUT", "/api/tracker", { body: { on: true } })).data, { supported: true, on: true });
  assert.equal((await request("POST", "/api/tracker/permission", { body: {} })).status, 200);
  assert.equal((await request("DELETE", "/api/tracker/log")).status, 200);
  assert.deepEqual(calls, [{ on: true }, "settings", "clear"]);
  assert.equal((await request("DELETE", "/api/tracker/log", { headers: { "x-nexus": "0" } })).status, 403);

  const none = await serve(t, {});
  assert.equal((await none.request("PUT", "/api/tracker", { body: { on: true } })).status, 422);
});

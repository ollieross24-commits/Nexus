import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { serve } from "./helpers.js";

const lines = (data) => (typeof data === "string" ? data.trim().split("\n").map((l) => JSON.parse(l)) : [data]);
const ask = async (request, question) => {
  const res = await request("POST", "/api/ask", { body: { question } });
  return { status: res.status, out: lines(res.data) };
};
const text = (call) => call.content[0].text;

// The pick is the call with a schema; the other one writes the answer.
const fake = ({ picks = [], answer = "Yes [[a]].", seen = [] } = {}) => ({
  name: "api",
  async complete(call) {
    seen.push(call);
    return call.schema ? { notes: picks } : answer;
  },
});

test("asking: picks by number and by any keyword, and writes nothing", async (t) => {
  const seen = [];
  const { dir, request } = await serve(t, {
    "a.md": "nothing to do with it", "boats/keel.md": "---\ntags: [hull]\n---\nTorque the keel bolts to 40.",
    "c.md": "unrelated", "d.md": "also unrelated",
  }, fake({ picks: [1, 99, 1], seen }));
  const before = fs.readdirSync(dir, { recursive: true }).sort();
  const { status, out } = await ask(request, "What torque for the keel?");
  assert.equal(status, 200);
  assert.deepEqual(out.slice(0, 2), [{ step: "choosing" }, { step: "reading", count: 2 }]);
  assert.match(text(seen[0]), /<document-\w+>\n1 \| a \| {2}\| {2}\| nothing to do with it\n/);
  assert.match(text(seen[0]), /keel \| boats \| hull \| Torque the keel/);
  assert.match(text(seen[1]), /Title: "a"\nPath: "a\.md"\n<document-\w+>\nnothing/);
  assert.match(text(seen[1]), /Path: "boats\/keel\.md"/);
  assert.doesNotMatch(text(seen[1]), /also unrelated/);
  assert.deepEqual(out[2], { answer: "Yes [[a]].", sources: ["a.md"] });
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }).sort(), before);
});

test("asking: sources are the links that resolve; other brackets become text", async (t) => {
  const answer = "One [[keel]], two [[Boats/keel#Bolts|the bolts]], three [[same]] and [[y/same|other]], bogus [[made up]] ![[evil.png]] [[x|alias]] [[#top]].";
  const { request } = await serve(t, { "boats/keel.md": "k", "x/same.md": "1", "y/same.md": "2" }, fake({ answer }));
  const { out } = await ask(request, "Anything?");
  assert.equal(out.at(-1).answer, "One [[keel]], two [[keel|the bolts]], three [[x/same|same]] and [[y/same|other]], bogus made up evil.png alias #top.");
  assert.deepEqual(out.at(-1).sources, ["boats/keel.md", "x/same.md", "y/same.md"]);
});

test("asking: whole notes only, up to the limit, and says partial", async (t) => {
  const seen = [];
  const big = `kestrel ${"word ".repeat(50_000)}`;
  const { request } = await serve(t, { "one.md": big, "two.md": big }, fake({ picks: [1, 2], seen }));
  const { out } = await ask(request, "kestrel?");
  assert.deepEqual(out[1], { step: "reading", count: 1 });
  assert.equal(out.at(-1).partial, true);
  assert.ok(text(seen[1]).length <= 400_100);
});

test("asking: 400, 429 and 503", async (t) => {
  let release;
  const held = new Promise((done) => (release = done));
  const slow = { name: "api", complete: async ({ schema }) => (await held, schema ? { notes: [] } : "Done.") };
  const { request } = await serve(t, { "a.md": "a" }, slow);
  for (const question of [undefined, 7, "  ", "x".repeat(2001)]) {
    assert.equal((await request("POST", "/api/ask", { body: { question } })).status, 400);
  }
  assert.equal((await request("POST", "/api/ask", { body: { question: "q" }, headers: { "x-nexus": "0" } })).status, 403);
  const two = [ask(request, "one"), ask(request, "two")];
  await new Promise((done) => setTimeout(done, 100));
  const third = await request("POST", "/api/ask", { body: { question: "x".repeat(2000) } });
  assert.deepEqual([third.status, third.data.error], [429, "Two questions are already being answered. Wait for one to finish."]);
  release();
  assert.deepEqual((await Promise.all(two)).map((r) => r.out.at(-1).answer), ["Done.", "Done."]);
  assert.equal((await ask(request, "three")).status, 200);

  const off = await serve(t, { "a.md": "a" });
  const none = await off.request("POST", "/api/ask", { body: { question: "q" } });
  assert.equal(none.status, 503);
  assert.match(none.data.error, /^Claude is not set up/);
});

test("asking: a provider failure arrives as an error line", async (t) => {
  const { request } = await serve(t, { "a.md": "a" }, { name: "api", complete: async () => { throw new Error("No luck."); } });
  assert.deepEqual((await ask(request, "q")).out, [{ step: "choosing" }, { error: "No luck." }]);
});

test("asking: closing the connection cancels the call and frees the slot", async (t) => {
  let aborted = 0;
  const hang = {
    name: "api",
    complete: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => (aborted++, reject(new Error("stopped"))))),
  };
  const { port } = await serve(t, { "a.md": "a" }, hang);
  const open = () => new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/ask", headers: { "x-nexus": "1" } }, (res) => resolve({ req, res }));
    req.on("error", () => {});
    req.end(JSON.stringify({ question: "q" }));
  });
  for (let i = 1; i <= 3; i++) {
    const { req, res } = await open();
    assert.equal(res.statusCode, 200); // a 429 here would mean an earlier slot was kept
    req.destroy();
    for (let n = 0; aborted < i && n < 200; n++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(aborted, i);
  }
});

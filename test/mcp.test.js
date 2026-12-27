import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir, read } from "./helpers.js";

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "index.js");

async function connect(t, dir) {
  const child = spawn(process.execPath, [INDEX, "mcp", dir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const waiting = new Map();
  let rest = "", id = 0;
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line); // nothing but protocol may be here
      waiting.get(message.id)?.(message);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params) => new Promise((done) => {
    waiting.set(++id, done);
    send({ id, method, params });
  });
  const hello = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Test\u0007 client", version: "1" } });
  assert.ok(hello.result, JSON.stringify(hello));
  send({ method: "notifications/initialized" });
  const call = async (name, args = {}) => {
    const { result, error } = await request("tools/call", { name, arguments: args });
    if (error) return { error: true, text: error.message };
    return { error: !!result.isError, text: result.content.map((c) => c.text).join("") };
  };
  return { request, call };
}

test("assistants are off by default, then read only what they may", async (t) => {
  const long = "x".repeat(39_999) + "😀" + "y".repeat(10);
  const dir = tempDir(t, {
    "Zyxfolder/zyxname.md": "---\ntitle: Zyxtitle\ntags: [zyxtag]\n---\nkestrel zyxbody",
    "open.md": "---\nsecretkey: zyxmeta\ntags: [fine]\n---\nkestrel see [[zyxname]], [[Zyxfolder/zyxname|Zyx alias]], ![[zyxname#Zyx head]], [Zyx text](Zyxfolder/zyxname.md), [[Zyxfolder/zyxmissing]] and `[[zyxname]]`. Also [[plain]].",
    "plain.md": "---\ncreated: 2020-01-01T00:00:00Z\n---\nkestrel plain",
    "long.md": long,
  });
  const { request, call } = await connect(t, dir);
  const tools = (await request("tools/list", {})).result.tools;
  assert.deepEqual(tools.map((x) => [x.name, x.annotations.readOnlyHint]), [["search_notes", true], ["recent_notes", true], ["read_note", true], ["save_note", false]]);
  for (const [name, args] of [["search_notes", { query: "kestrel" }], ["recent_notes"], ["read_note", { path: "open.md" }], ["save_note", { title: "n", text: "t" }]]) {
    assert.deepEqual(await call(name, args), { error: true, text: "Assistants cannot read Nexus. Turn it on in Nexus, under AI access." });
  }

  const access = path.join(dir, ".nexus/access.json");
  fs.mkdirSync(path.dirname(access), { recursive: true });
  fs.writeFileSync(access, JSON.stringify({ sections: { Zyxfolder: false }, others: true, assistants: true }));
  const seen = [];
  const run = async (name, args) => {
    const out = await call(name, args);
    seen.push(out.text);
    return out;
  };

  const found = await run("search_notes", { query: "kestrel" });
  assert.match(found.text, /path: open\.md/);
  assert.match(found.text, /kestrel plain/);
  assert.match((await run("search_notes", { query: "kestrel nothingatall" })).text, /open\.md/);
  const recent = await run("recent_notes", {});
  assert.match(recent.text, /open\.md/);
  assert.doesNotMatch(recent.text, /plain\.md/);

  const open = await run("read_note", { path: "open.md" });
  assert.equal(open.text.split("[a note assistants cannot read]").length - 1, 6, open.text);
  assert.match(open.text, /\[\[plain\]\]/);
  const blocked = await run("read_note", { path: "Zyxfolder/zyxname.md" });
  const missing = await call("read_note", { path: "no/such.md" });
  assert.deepEqual(blocked, missing);
  await run("read_note", { path: "../x.md" });
  await run("read_note", { path: "open.md", offset: -1 });
  // the path the assistant asked for is its own; nothing else may name the folder
  assert.doesNotMatch(seen.join("\n"), /zyx/i);

  const first = (await call("read_note", { path: "long.md" })).text;
  const offset = Number(/offset (\d+)/.exec(first)[1]);
  assert.equal(offset, 39_999);
  assert.match((await call("read_note", { path: "long.md", offset })).text, /\n\n😀y{10}$/);

  assert.equal((await call("save_note", { title: "From me", text: "hello", tags: ["a"] })).text, "Saved as From assistants/From me.md");
  assert.equal((await call("save_note", { title: "From me", text: "again" })).text, "Saved as From assistants/From me-2.md");
  const made = read(dir, "From assistants/From me.md");
  assert.match(made, /^---\ncreated: .+\nby: Test client\ntags: \[a\]\n---\nhello$/);
  assert.ok((await call("save_note", { title: "x".repeat(201), text: "t" })).error);
  fs.writeFileSync(access, JSON.stringify({ sections: { "From assistants": false }, others: true, assistants: true }));
  assert.ok((await call("save_note", { title: "no", text: "t" })).error);
  fs.writeFileSync(access, JSON.stringify({ sections: {}, others: true, assistants: false }));
  assert.ok((await call("recent_notes")).error);
});

test("a client of the newer protocol is served too", async (t) => {
  const dir = tempDir(t, { ".nexus/access.json": '{"sections":{},"others":true,"assistants":true}' });
  const child = spawn(process.execPath, [INDEX, "mcp", dir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "Newer", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const reply = new Promise((done) => child.stdout.once("data", (d) => done(JSON.parse(String(d)))));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_note", arguments: { title: "n", text: "t" }, _meta } })}\n`);
  assert.ok((await reply).result, "no result");
  assert.match(read(dir, "From assistants/n.md"), /by: Newer/);
});

test("nexus mcp with a wrong folder says so and exits 1", (t) => {
  const out = spawnSync(process.execPath, [INDEX, "mcp", path.join(tempDir(t), "gone")], { encoding: "utf8" });
  assert.deepEqual([out.status, out.stdout], [1, ""]);
  assert.match(out.stderr, /no folder/);
});

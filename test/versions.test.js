import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createVault } from "../server/vault.js";
import { serve, tempDir, read } from "./helpers.js";

const history = (dir, rel) => fs.readdirSync(path.join(dir, ".nexus/history", rel)).sort();

test("older versions are listed newest first and read back", async (t) => {
  const { request } = await serve(t, { "a.md": "one" });
  for (const text of ["two", "three"]) {
    const { version } = (await request("GET", "/api/note?path=a.md")).data;
    await request("PUT", "/api/note", { body: { path: "a.md", text, version } });
  }
  const list = (await request("GET", "/api/history?path=a.md")).data;
  assert.equal(list.length, 2);
  assert.ok(list.every((v) => !Number.isNaN(Date.parse(v.at))));
  const texts = [];
  for (const v of list) texts.push((await request("GET", `/api/history/version?path=a.md&id=${v.id}`)).data.text);
  assert.deepEqual(texts, ["two", "one"]);
  assert.equal(list[0].size, 3);
  for (const id of ["../../a", "x", `${list[0].id}/..`, "2000-01-01T00-00-00-000Z"]) {
    assert.equal((await request("GET", `/api/history/version?path=a.md&id=${encodeURIComponent(id)}`)).status, 404, id);
  }
  assert.equal((await request("GET", "/api/history?path=nope.md")).status, 404);
  assert.equal((await request("GET", "/api/history?path=../a.md")).status, 400);
});

test("a symlink in the history leads nowhere", async (t) => {
  const stamp = "2026-01-01T00-00-00-000Z";
  const outside = tempDir(t, { [`${stamp}.md`]: "secret" });
  const dir = tempDir(t, { "a.md": "a", "b.md": "b", ".nexus/history/b.md/keep": "" });
  fs.symlinkSync(outside, path.join(dir, ".nexus/history/a.md"));
  fs.symlinkSync(path.join(outside, `${stamp}.md`), path.join(dir, `.nexus/history/b.md/${stamp}.md`));
  const vault = createVault(dir);
  for (const rel of ["a.md", "b.md"]) {
    assert.deepEqual(vault.versions(rel), []);
    assert.throws(() => vault.version(rel, stamp), { status: 404 });
  }
});

test("history follows a moved note, merges, and leaves other folders and the log alone", (t) => {
  const s = "2026-01-01T00-00-00-000Z";
  const dir = tempDir(t, {
    "a.md": "a",
    "Activity log/d.md": "d",
    [`.nexus/history/a.md/${s}.md`]: "from a",
    [`.nexus/history/a.md/sub.md/${s}.md`]: "another note's",
    [`.nexus/history/x/b.md/${s}.md`]: "already there",
    [`.nexus/history/Activity log/d.md/${s}.md`]: "log",
  });
  const vault = createVault(dir);
  vault.patch("a.md", { folder: "x", name: "b" });
  assert.deepEqual(history(dir, "x/b.md"), [`${s}-2.md`, `${s}.md`]);
  assert.equal(read(dir, `.nexus/history/x/b.md/${s}.md`), "already there");
  assert.equal(read(dir, `.nexus/history/x/b.md/${s}-2.md`), "from a");
  assert.deepEqual(history(dir, "a.md"), ["sub.md"]);
  assert.deepEqual(vault.versions("x/b.md").map((v) => v.id), [`${s}-2`, s]);
  vault.patch("Activity log/d.md", { folder: "x" });
  assert.deepEqual(history(dir, "Activity log/d.md"), [`${s}.md`]);
});

test("bulk scans once, and an extension needs no history copy", (t) => {
  const dir = tempDir(t, {});
  const vault = createVault(dir);
  let changes = 0;
  vault.onChange(() => changes++);
  vault.bulk(() => {
    const rel = vault.create({ title: "n", body: "one\n", meta: { created: "2026-01-02T03:04:05Z", chat: "x:1" } });
    vault.update(rel, { body: "one\ntwo\n", extend: true });
  });
  assert.equal(changes, 1);
  assert.ok(!fs.existsSync(path.join(dir, ".nexus/history")));
  assert.equal(vault.state().notes[0].created, "2026-01-02T03:04:05.000Z");
  assert.ok(!("chat" in vault.state().notes[0]));
  vault.update("n.md", { body: "changed", extend: true });
  assert.equal(history(dir, "n.md").length, 1);
  const tmp = path.join(dir, ".nexus/tmp/upload");
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, "x");
  createVault(dir, { keepTmp: true });
  assert.ok(fs.existsSync(tmp));
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createVault } from "../server/vault.js";
import { editNote, parseNote, findLinks } from "../server/markdown.js";
import { sanitise } from "../server/ai.js";
import { htmlToText, extract } from "../server/extract.js";
import { tempDir, read } from "./helpers.js";

test("frontmatter edits keep unknown keys, comments, BOM and CRLF", () => {
  const text = "\uFEFF---\r\n# mine\r\ncustom: {a: 1} # keep\r\ntags: [x]\r\n---\r\nBody\r\nline\r\n";
  const out = editNote(text, { importance: 80, tags: ["y", "z"] });
  assert.ok(out.startsWith("\uFEFF---\r\n# mine\r\n"));
  assert.match(out, /custom: \{a: 1\} # keep\r\n/);
  assert.match(out, /tags: \[y, z\]\r\nimportance: 80\r\n---\r\nBody\r\nline\r\n$/);
  assert.ok(!/[^\r]\n/.test(out));
  assert.equal(editNote("Body\n", { importance: 5 }), "---\nimportance: 5\n---\nBody\n");
  assert.equal(editNote("---\nimportance: 5\n---\nBody\n", { importance: null }), "Body\n");
});

test("malformed frontmatter loses nothing and refuses metadata edits", () => {
  for (const text of ["---\nfoo: [unclosed\n---\nBody", "---\njust a line\n---\nBody", "---\nnever closed\n"]) {
    assert.equal(parseNote(text).body, text);
    assert.equal(editNote(text, {}), text);
  }
  assert.throws(() => editNote("---\nfoo: [x\n---\nBody", { importance: 1 }), /frontmatter/);
});

test("link parsing skips code", () => {
  const text = "[[A]] [[dir/B|bee]] [[C#Head]] [d](sub/D%20x.md#h) [web](https://x.io/a.md)\n```\n[[no]]\n```\n`[[no2]]`\n~~~~\n[[no3]]\n~~~\n[[no4]]\n~~~~\n[[E]]";
  assert.deepEqual(findLinks(text).map((l) => l.target), ["A", "dir/B", "C", "sub/D x.md", "E"]);
});

test("rename and move rewrite links, keeping aliases and headings", (t) => {
  const dir = tempDir(t, {
    "a/Old.md": "see [[Other]] and [rel](../Other.md)",
    "Other.md": "[[Old]] [[old|alias]] [[a/Old#Top|x]] [m](a/Old.md#s) `[[Old]]`\r\n",
    "b/Old.md": "a different note",
    "a/peer.md": "[[Old]]",
    "b/peer.md": "[[Old]]",
  });
  const vault = createVault(dir);
  assert.equal(vault.patch("a/Old.md", { name: "New Name" }), "a/New Name.md");
  assert.equal(read(dir, "Other.md"), "[[New Name]] [[New Name|alias]] [[a/New Name#Top|x]] [m](a/New%20Name.md#s) `[[Old]]`\r\n");
  assert.equal(read(dir, "a/peer.md"), "[[New Name]]");
  assert.equal(read(dir, "b/peer.md"), "[[Old]]");
  vault.patch("a/New Name.md", { folder: "c/deep" });
  assert.match(read(dir, "c/deep/New Name.md"), /\[rel\]\(\.\.\/\.\.\/Other\.md\)/);
  assert.match(read(dir, "Other.md"), /\[\[c\/deep\/New Name#Top\|x\]\] \[m\]\(c\/deep\/New%20Name\.md#s\)/);
  assert.ok(fs.existsSync(path.join(dir, ".nexus/history/Other.md")));
  assert.throws(() => vault.patch("c/deep/New Name.md", { folder: "b", name: "Old" }), /already there/);
});

test("scan resolves links, prefers the same folder, skips hidden and outside symlinks", (t) => {
  const outside = tempDir(t, { "secret.md": "secret" });
  const dir = tempDir(t, { "x/A.md": "[[b]]", "x/B.md": "", "y/B.md": "", ".git/n.md": "", "node_modules/p/n.md": "", "raw/text/r.md": "raw" });
  fs.symlinkSync(path.join(outside, "secret.md"), path.join(dir, "leak.md"));
  fs.symlinkSync(outside, path.join(dir, "leakdir"));
  fs.symlinkSync(dir, path.join(dir, "loop"));
  const vault = createVault(dir);
  const { notes, raw } = vault.state();
  assert.deepEqual(notes.map((n) => n.path).sort(), ["x/A.md", "x/B.md", "y/B.md"]);
  assert.deepEqual(vault.note("x/A.md").links, ["x/B.md"]);
  assert.deepEqual(vault.note("x/B.md").backlinks, ["x/A.md"]);
  assert.deepEqual(raw.map((r) => r.path), ["raw/text/r.md"]);
});

test("non-UTF-8 notes are never rewritten", (t) => {
  const dir = tempDir(t, { "latin.md": Buffer.from([0x63, 0x61, 0x66, 0xe9]) });
  assert.equal(createVault(dir).get("latin.md").readonly, true);
  const vault = createVault(dir);
  assert.throws(() => vault.patch("latin.md", { importance: 4 }), /UTF-8/);
});

test("model output is sanitised", () => {
  const out = sanitise({
    title: `a\u0000b\n${"x".repeat(300)}`,
    folder: "../..//.hidden/raw/CON/ok\\fine",
    tags: ["Big Idea", "big-idea", "C++", "", 1, 2, 3, 4, 5, 6],
    importance: 412.7,
  });
  assert.ok(out.title.length <= 120 && !/[\u0000-\u001f]/.test(out.title));
  assert.equal(out.folder, "hidden/ok/fine");
  assert.deepEqual(out.tags, ["big-idea", "c", "1", "2", "3", "4"]);
  assert.equal(out.importance, 100);
  assert.equal(sanitise({ folder: "work" }, { folders: ["Work"] }).folder, "Work");
  assert.equal(sanitise(null, { fallback: "f" }).title, "f");
});

test("html becomes text and odd files are refused", async (t) => {
  const page = htmlToText('<head><title>T &amp; U</title></head><nav>menu</nav><h2>Head</h2><ul><li>one</li></ul><p><a href="https://x.io">link</a> &#233;</p><script>bad()</script>');
  assert.equal(page.title, "T & U");
  assert.equal(page.text, "## Head\n\n- one\n\nlink (https://x.io) \u00e9");
  const dir = tempDir(t, { "b.zip": Buffer.from([80, 75, 0, 1]), "big.txt": "x".repeat(600_001), "bad.url": "" });
  await assert.rejects(extract({ path: path.join(dir, "b.zip"), kind: "file" }), /cannot read/);
  await assert.rejects(extract({ path: path.join(dir, "big.txt"), kind: "text" }), /600,000/);
  await assert.rejects(extract({ path: path.join(dir, "bad.url"), kind: "link", url: "file:///etc/passwd" }), /http/);
});

test("a rename also changes a title kept in frontmatter", (t) => {
  const vault = createVault(tempDir(t, { "Old.md": "---\ntitle: Old\n---\nx", "Plain.md": "y" }));
  assert.equal(vault.get(vault.patch("Old.md", { name: "New" })).title, "New");
  assert.equal(vault.get(vault.patch("Plain.md", { name: "Bare" })).text, "y");
});

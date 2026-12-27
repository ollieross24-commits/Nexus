import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { marked } from "marked";
import { createVault } from "../server/vault.js";
import { createTracker, redact, findSearch, cutAddresses } from "../server/tracker.js";
import { findLinks } from "../server/markdown.js";
import { tempDir, read } from "./helpers.js";

const DAY = "Activity log/2026-03-05.md";
const SCREEN = "Activity log/Screen text/2026-03-05.md";
const local = (h, m, s = 0, d = 5) => new Date(2026, 2, d, h, m, s).getTime();
const tick = () => new Promise((done) => setImmediate(done));
const editor = { app: "TextEdit", bundle: "com.apple.TextEdit", pid: 1, windowId: 7, title: "Notes", url: null, private: false, idle: 0, locked: false, permission: true };
const chrome = (url, title = "A page", extra = {}) => ({ ...editor, app: "Google Chrome", bundle: "com.google.Chrome", windowId: 9, title, url, ...extra });

function setup(t, { files = {}, start = local(14, 3), platform = "darwin", on = true, screenText = false, configDir } = {}) {
  const dir = tempDir(t, files);
  const vault = createVault(dir);
  configDir ??= tempDir(t);
  const h = { dir, vault, configDir, clock: start, children: [], reads: [], changes: 0 };
  h.tracker = createTracker({
    vault, configDir, platform,
    now: () => h.clock,
    onChange: () => h.changes++,
    spawnWatch: () => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: false });
      child.kill = () => (child.killed = true);
      h.children.push(child);
      return child;
    },
    readScreen: (windowId, signal) => new Promise((done) => h.reads.push({ windowId, signal, done })),
  });
  t.after(() => h.tracker.close());
  h.raw = (text) => h.children.at(-1).stdout.emit("data", text);
  /** One sample, then the clock moves on. */
  h.send = (sample, seconds = 5) => {
    h.raw(`${JSON.stringify(sample)}\n`);
    h.clock += seconds * 1000;
  };
  h.log = (rel = DAY) => (fs.existsSync(path.join(dir, rel)) ? read(dir, rel) : "");
  if (on) h.tracker.set({ on: true, screenText });
  return h;
}

test("off by default, and nothing is started until it is turned on", (t) => {
  const h = setup(t, { on: false });
  h.tracker.start();
  assert.deepEqual(h.tracker.state(), { supported: true, on: false, screenText: false, safariPages: false, ignore: [], permission: null, error: null, folder: "Activity log", today: null });
  assert.equal(h.children.length, 0);
  h.tracker.set({ on: true });
  assert.equal(h.children.length, 1);
  h.tracker.set({ on: false });
  assert.ok(h.children[0].killed);
  assert.ok(!fs.existsSync(path.join(h.dir, "Activity log")));
});

test("lines under hour headings, a private file, and no repeated heading after a restart", (t) => {
  const h = setup(t);
  h.send(chrome("https://user:pw@example.com/a/b?q=secret#frag", "(3) Page"));
  h.send(chrome("https://user:pw@example.com/a/b?q=secret#frag", "(4) Page"), 360);
  h.tracker.close();
  assert.ok(h.children[0].killed);
  assert.equal(h.log(), "---\ntitle: Activity 2026-03-05\ntags: [activity]\nimportance: 0\n---\n\n## 14:00\n\n- 14:03 **Google Chrome** Page <https://example.com/a/b>\n");
  assert.equal(h.log("Activity log/.gitignore"), "*\n");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(h.dir, DAY)).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(path.join(h.dir, ".nexus/history")));
  assert.equal(h.vault.note(DAY).importance, 0);

  const again = createTracker({ vault: h.vault, configDir: h.configDir, platform: "darwin", now: () => h.clock, spawnWatch: () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} }) });
  let child;
  const two = createTracker({ vault: h.vault, configDir: h.configDir, platform: "darwin", now: () => h.clock, spawnWatch: () => (child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} })) });
  assert.equal(again.state().on, true);
  two.start(); // resumes because it was saved on
  child.stdout.emit("data", `${JSON.stringify(editor)}\n`);
  h.clock += 5000;
  two.close();
  assert.equal(h.log().match(/## 14:00/g).length, 1);
  assert.match(h.log(), /\*\*TextEdit\*\* Notes\n$/);
});

test("duration is shown, and appended about once a minute", (t) => {
  const h = setup(t);
  for (let i = 0; i < 73; i++) h.send(editor); // 6 minutes
  h.send({ ...editor, app: "Mail", title: "Inbox" });
  assert.equal(h.log(), "");
  for (let i = 0; i < 12; i++) h.send({ ...editor, app: "Mail", title: "Inbox" });
  h.send({ ...editor, locked: true });
  assert.match(h.log(), /- 14:03 \*\*TextEdit\*\* Notes \(6 min\)\n/);
  assert.equal(h.tracker.state().today, DAY);
});

test("everything that must never be logged is dropped", (t) => {
  const h = setup(t);
  h.tracker.set({ ignore: ["  bank.com ", "diary"] });
  const dropped = [
    { ...editor, locked: true }, { ...editor, idle: 121 }, { ...editor, private: true },
    { ...editor, title: "x - Private Browsing" }, chrome("https://a.com", "Incognito tab"), chrome("https://a.com", "[InPrivate]"),
    { ...editor, app: "1Password 7", bundle: "x" }, { ...editor, app: "Thing", bundle: "com.bitwarden.desktop" },
    ...["LastPass", "Dashlane", "KeePassXC", "Proton Pass", "Keychain Access", "Passwords"].map((app) => ({ ...editor, app, bundle: "" })),
    { ...editor, app: "Passwords", bundle: "com.apple.Passwords" },
    chrome("https://vault.bitwarden.com/#/x", "Vault"),
    chrome("https://bank.com/x"), chrome("https://www.BANK.com./x"), chrome("https://login.bank.com/x"),
    { ...editor, title: "My Diary" }, { ...editor, app: "DiaryApp" },
  ];
  for (const sample of dropped) h.send(sample);
  h.tracker.close();
  assert.equal(h.log(), "");
});

test("a dot entry matches the host or a parent, not a substring", (t) => {
  const h = setup(t);
  h.tracker.set({ ignore: ["bank.com"] });
  h.send(chrome("https://notbank.com/", "one"));
  h.send(chrome("https://bank.com.evil.org/", "two"));
  h.send({ ...editor, title: "about bank.com" });
  h.tracker.close();
  assert.equal(h.log().match(/^- /gm).length, 3);
});

test("a browser with no address gives only its name; Firefox its title", (t) => {
  const h = setup(t, { screenText: true });
  h.send(chrome(null, "Secret title - Google Search"), 40);
  h.send({ ...editor, app: "Orion", bundle: "com.kagi.kagimacOS", title: "Secret two" }, 40);
  h.send({ ...editor, app: "Firefox", bundle: "org.mozilla.firefox", title: "cats - Google Search \u2014 Mozilla Firefox", url: "https://forged.example/" }, 40);
  h.send({ ...editor, app: "Firefox", bundle: "org.mozilla.firefox", title: "p \u2014 Private Browsing" }, 40);
  h.tracker.close();
  assert.equal(h.reads.length, 0);
  assert.doesNotMatch(h.log(), /Secret|forged|Private/);
  assert.match(h.log(), /\*\*Google Chrome\*\*\n/);
  assert.match(h.log(), /Searched Google for "cats"/);
  assert.match(h.log(), /\*\*Firefox\*\* cats - Google Search/);
});

test("Safari pages are logged only when that is turned on", (t) => {
  const h = setup(t, { screenText: true });
  const safari = (title) => chrome("https://www.google.com/search?q=quiet", title, { app: "Safari", bundle: "com.apple.Safari" });
  h.send(safari("quiet - Google Search"), 40);
  h.send(safari("quiet - Google Search"));
  h.tracker.set({ safariPages: true });
  h.send(safari("Loud page"));
  h.tracker.close();
  assert.match(h.log(), /- 14:03 \*\*Safari\*\*\n/);
  assert.match(h.log(), /Loud page <https:\/\/www\.google\.com\/search>/);
  assert.equal(h.log().match(/Google Search/g), null);
  assert.equal(h.log().match(/quiet/g).length, 1);
  assert.equal(h.reads.length, 1);
});

test("changing the ignore list also forgets what is not written yet", (t) => {
  const h = setup(t);
  h.send(chrome("https://bank.com/a", "money"));
  h.send(editor);
  h.send(chrome("https://shop.com/?q=x", "shop"));
  h.tracker.set({ ignore: ["bank.com", "shop.com"] });
  h.tracker.close();
  assert.doesNotMatch(h.log(), /money|shop/);
  assert.match(h.log(), /Notes/);
});

test("screen text is kept only when the same window is still there", async (t) => {
  const h = setup(t, { screenText: true });
  const shoot = async (next, text = "hello world", change) => {
    const before = h.reads.length;
    h.send(editor, 40);
    assert.equal(h.reads.length, before + 1);
    change?.();
    h.reads.at(-1).done(text);
    await tick();
    h.send(next, 40);
  };
  await shoot({ ...editor, windowId: 8, title: "Other" }, "changed window");
  h.reads.at(-1).done("");
  await tick();
  await shoot({ ...editor, private: true }, "turned private");
  await shoot(chrome("https://a.com"), "other app");
  h.reads.at(-1).done("");
  await tick();
  await shoot(editor, "kept line\nkept line\na.com/p?token=t0ken\nab\n````\nkey sk-abcdefghijklmnopqrstuvwx");
  h.reads.at(-1).done("kept line\nsecond line");
  await tick();
  h.reads.at(-1).done("");
  await tick();
  await shoot(editor, "turned off", () => h.tracker.set({ screenText: false }));
  h.tracker.close();
  const text = h.log(SCREEN);
  assert.doesNotMatch(text, /changed window|turned private|other app|turned off|sk-abc|t0ken|^ab$/m);
  assert.equal(text.match(/^kept line$/gm).length, 1);
  assert.match(text, /^second line$/m);
  assert.match(text, /title: Screen text 2026-03-05/);
  assert.match(text, /### 14:\d\d TextEdit, Notes\n\n`{5}text\nkept line\na\.com\/p\n````\nkey \[removed\]\n`{5}\n/);
  assert.deepEqual(findLinks(text), []);
});

test("addresses in screen text lose what follows the path", () => {
  for (const [line, kept] of [
    ["* C © 127.0.0.1:49186/public?token=abc123", "* C © 127.0.0.1:49186/public"],
    ["https://a.com/#access_token=abc more", "https://a.com/"],
    ["localhost:3000?token=abc", "localhost:3000"],
    ["a.com?token=abc", "a.com"],
    ["a.com/x ? token = abc 123", "a.com/x"],
    ["Is it at foo.com? Yes, and/or no? Maybe", "Is it at foo.com? Yes, and/or no? Maybe"],
    ["const x = user.name?.first; // C# code", "const x = user.name?.first; // C# code"],
    ["# Heading, issue #12", "# Heading, issue #12"],
  ]) assert.equal(cutAddresses(line), kept);
});

test("screen text waits 30 s, one at a time, and needs permission and the setting", async (t) => {
  const h = setup(t);
  h.send(editor, 40);
  assert.equal(h.reads.length, 0);
  h.tracker.set({ screenText: true });
  h.send({ ...editor, permission: false }, 40);
  h.send({ ...editor, windowId: null }, 40);
  assert.equal(h.reads.length, 0);
  h.send(editor, 40);
  h.send(editor, 40); // still reading
  assert.equal(h.reads.length, 1);
  h.reads[0].done("x marks");
  await tick();
  h.send(editor, 5);
  assert.equal(h.reads.length, 2);
  h.tracker.set({ on: false });
  assert.ok(h.reads[1].signal.aborted);
  h.reads[1].done("too late");
  await tick();
  assert.doesNotMatch(h.log(SCREEN), /too late/);
});

test("midnight splits a segment", (t) => {
  const h = setup(t, { start: local(23, 58) });
  for (let i = 0; i < 48; i++) h.send(editor);
  h.tracker.close();
  assert.match(h.log(), /## 23:00\n\n- 23:58 \*\*TextEdit\*\* Notes \(2 min\)\n$/);
  assert.match(h.log("Activity log/2026-03-06.md"), /## 00:00\n\n- 00:00 \*\*TextEdit\*\* Notes \(2 min\)\n$/);
});

test("sleep does not count as time spent", (t) => {
  const h = setup(t);
  for (let i = 0; i < 13; i++) h.send(editor);
  h.clock += 3600_000;
  h.send(editor);
  h.tracker.close();
  assert.match(h.log(), /14:03 \*\*TextEdit\*\* Notes \(1 min\)\n/);
});

test("titles cannot form links, images, HTML or headings", (t) => {
  const h = setup(t);
  const nasty = ["[[x]]", "![](http://a)", "[a](b.md)", "</script><img src=x>", "a\n# heading\r\n## more", "see http://evil.com www.evil.com a@evil.com mailto:a@b.co", "<https://x.y>", "&lt;b&gt; `\\", "bi\u202Edi\u0007"];
  for (const title of nasty) h.send({ ...editor, title, app: "[[App]]" });
  h.send(chrome("https://a.com/[[x]]/(y)", "path"));
  h.send(chrome("https://www.google.com/search?q=%5B%5Bq%5D%5D%0A%23+h", "g"));
  h.tracker.close();
  const text = h.log();
  assert.deepEqual(findLinks(text), []);
  assert.doesNotMatch(text, /[\u202E\u0007]/);
  const html = marked.parse(text.slice(text.indexOf("\n## ")));
  assert.equal(html.match(/<h\d/g).length, 1);
  assert.doesNotMatch(html, /<img|<script|<b>|href="(?!https:\/\/(a|www\.google)\.com)/);
  assert.match(text, /<https:\/\/a\.com\/%5B%5Bx%5D%5D\/%28y%29>/);
});

test("card numbers and keys are removed", () => {
  const secrets = [
    "4111 1111 1111 1111", "4111-1111-1111-1111", "378282246310005", "sk-ant-api03-abcdefghijklmnop", "ghp_abcdefghijklmnopqrstuvwxyz0123",
    "AKIAABCDEFGHIJKLMNOP", "xoxb-1234567890-abcdef", "eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "-----BEGIN PRIVATE KEY-----\nMIIabc", "MIIabc\n-----END PRIVATE KEY-----",
  ];
  for (const secret of secrets) assert.equal(redact(secret), "[removed]", secret);
  assert.equal(redact("card 4111 1111 1111 1111 123 ok"), "card [removed] 123 ok");
  assert.equal(redact("order 1234 5678 9012 3456"), "order 1234 5678 9012 3456");
});

test("redaction applies to titles, addresses and searches, even with hidden characters", (t) => {
  const h = setup(t);
  h.send(chrome("https://a.com/ghp_abcdefghijklmnopqrstuvwxyz0123", "sk-abcd\u200Befghijklmnopqrstuvwx"));
  h.send(chrome("https://duckduckgo.com/?q=4111111111111111", "d"));
  h.tracker.close();
  assert.doesNotMatch(h.log(), /ghp_|sk-|4111/);
});

test("searches are read from addresses and titles", () => {
  const from = (url, title = "") => findSearch(url && new URL(url), title);
  for (const [url, engine] of [
    ["https://www.google.co.uk/search?q=a+b", "Google"], ["https://www.bing.com/search?q=a+b", "Bing"], ["https://duckduckgo.com/?q=a+b", "DuckDuckGo"],
    ["https://search.yahoo.com/search?p=a+b", "Yahoo"], ["https://search.brave.com/search?q=a+b", "Brave"], ["https://www.ecosia.org/search?q=a+b", "Ecosia"],
    ["https://www.startpage.com/sp/search?query=a+b", "Startpage"], ["https://kagi.com/search?q=a+b", "Kagi"], ["https://www.youtube.com/results?search_query=a+b", "YouTube"],
    ["https://www.amazon.com/s?k=a+b", "Amazon"], ["https://github.com/search?q=a+b", "GitHub"], ["https://en.wikipedia.org/w/index.php?search=a+b", "Wikipedia"],
  ]) assert.deepEqual(from(url), { engine, query: "a b" }, url);
  assert.equal(from("https://notbing.com/search?q=a"), null);
  assert.equal(from("https://google.com.evil.org/search?q=a"), null);
  assert.equal(from("https://docs.google.com/search?q=a"), null);
  assert.deepEqual(from(null, "x - Google Search"), { engine: "Google", query: "x" });
  assert.equal(from(null, "A video - YouTube"), null);
});

test("a search is written once while it stays open", (t) => {
  const h = setup(t);
  const page = chrome("https://www.google.com/search?q=owls", "owls - Google Search");
  h.send(page);
  h.send(editor);
  h.send(page);
  h.send(chrome("https://owls.org/"));
  h.send(page);
  h.tracker.close();
  assert.equal(h.log().match(/Searched Google for "owls"/g).length, 2);
});

test("settings are per vault, private, validated, and off when unreadable", (t) => {
  const one = setup(t);
  const other = setup(t, { on: false, configDir: one.configDir });
  assert.equal(other.tracker.state().on, false);
  other.tracker.set({ ignore: ["a", " ", " b "] });
  const file = path.join(one.configDir, "tracker.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved[one.vault.root].on, true);
  assert.deepEqual(saved[other.vault.root].ignore, ["a", "b"]);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  for (const bad of [null, [], { on: "true" }, { screenText: 1 }, { ignore: "x" }, { ignore: [1] }, { ignore: ["x".repeat(101)] }, { ignore: Array(201).fill("a") }]) {
    assert.throws(() => other.tracker.set(bad), { status: 400 });
  }
  for (const broken of ["{nope", "[]", `{${JSON.stringify(one.vault.root)}:{"on":"yes"}}`]) {
    fs.writeFileSync(file, broken);
    const fresh = createTracker({ vault: one.vault, configDir: one.configDir, platform: "darwin" });
    assert.equal(fresh.state().on, false, broken);
  }
});

test("unsupported computers cannot turn it on", (t) => {
  const h = setup(t, { on: false, platform: "linux" });
  assert.equal(h.tracker.state().supported, false);
  assert.throws(() => h.tracker.set({ on: true }), { status: 422 });
  assert.throws(() => h.tracker.openSettings(), { status: 422 });
  h.tracker.start();
  assert.equal(h.children.length, 0);
});

test("the menu bar stop turns it off and saves that", (t) => {
  const h = setup(t);
  h.send(editor);
  h.send({ command: "stop" });
  assert.equal(h.tracker.state().on, false);
  assert.ok(h.children[0].killed);
  assert.match(h.log(), /TextEdit/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.configDir, "tracker.json"), "utf8"))[h.vault.root].on, false);
});

test("bad and oversized lines are ignored; permission changes are announced, samples are not", (t) => {
  const h = setup(t);
  const before = h.changes;
  h.raw("garbage\nnull\n5\n{}\n");
  h.raw("x".repeat(20000));
  h.raw(`${"x".repeat(20000)}\n`);
  const line = JSON.stringify(editor);
  h.raw(line.slice(0, 10));
  h.raw(`${line.slice(10)}\n`);
  h.send(editor);
  assert.equal(h.changes, before + 1);
  assert.equal(h.tracker.state().permission, true);
  h.tracker.close();
  assert.match(h.log(), /TextEdit/);
});

test("a crashing watcher is restarted three times, then reported", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = setup(t);
  for (let i = 0; i < 4; i++) {
    h.children.at(-1).emit("exit", 1);
    h.children.at(-1).emit("error", new Error("twice"));
    t.mock.timers.tick(10_000);
  }
  assert.equal(h.children.length, 4);
  assert.match(h.tracker.state().error, /keeps stopping/);
  h.tracker.set({ on: true });
  assert.equal(h.children.length, 5);
  assert.equal(h.tracker.state().error, null);
  h.children.at(-1).emit("exit", 1);
  h.tracker.close();
  t.mock.timers.tick(10_000);
  assert.equal(h.children.length, 5);
});

test("a write error is reported and does not throw", (t) => {
  const h = setup(t, { files: { "Activity log": "a file where the folder should be" } });
  h.send(editor);
  h.send({ ...editor, locked: true }, 90);
  h.send(editor);
  assert.match(h.tracker.state().error, /could not write/);
});

test("clear removes the log, its trash and history, and what is still in memory", async (t) => {
  const h = setup(t, { screenText: true, files: { "keep.md": "keep" } });
  h.send(editor, 90);
  h.send({ ...editor, locked: true });
  h.vault.save(DAY, `${h.log()}edited\n`, h.vault.get(DAY).version);
  h.vault.patch(DAY, { importance: 1 });
  h.vault.trash(DAY, "note");
  h.vault.save("keep.md", "kept", h.vault.get("keep.md").version);
  const other = h.vault.trash("keep.md", "note");
  h.send(editor, 40);
  h.send({ ...editor, title: "buffered" });
  h.tracker.clear();
  assert.ok(h.reads.every((r) => r.signal.aborted));
  h.reads.at(-1).done("late");
  await tick();
  h.send({ ...editor, locked: true }, 90);
  h.tracker.close();
  assert.ok(!fs.existsSync(path.join(h.dir, "Activity log")));
  assert.ok(!fs.existsSync(path.join(h.dir, ".nexus/history/Activity log")));
  assert.deepEqual(fs.readdirSync(path.join(h.dir, ".nexus/trash")), [other]);
  assert.ok(fs.existsSync(path.join(h.dir, ".nexus/history/keep.md")));
});

const link = (to, at) => fs.symlinkSync(to, at, process.platform === "win32" ? "junction" : "dir");

test("a symlinked log folder is never written through or followed", (t) => {
  const outside = tempDir(t, { "2026-03-05.md": "precious" });
  for (const target of [outside, null]) {
    const h = setup(t, { files: { "Public/2026-03-05.md": "precious" } });
    link(target ?? path.join(h.dir, "Public"), path.join(h.dir, "Activity log"));
    assert.throws(() => h.vault.appendLog(DAY, "h", "x"), { status: 400 });
    h.send(editor);
    h.tracker.set({ on: false });
    assert.match(h.tracker.state().error, /could not write/);
    h.tracker.clear();
    assert.ok(!fs.existsSync(path.join(h.dir, "Activity log")));
    assert.equal(read(h.dir, "Public/2026-03-05.md"), "precious");
  }
  assert.equal(read(outside, "2026-03-05.md"), "precious");
});

test("appendLog stays inside the log folder", (t) => {
  const vault = createVault(tempDir(t));
  for (const rel of ["a.md", "Activity log/../a.md", "Activity logx/a.md", "Activity log/a.txt", "Activity log/.hidden.md"]) {
    assert.throws(() => vault.appendLog(rel, "", "x"), { status: 400 }, rel);
  }
  assert.throws(() => vault.erase(""), { status: 400 });
});

test("search and resolver can leave notes out", (t) => {
  const files = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`hidden/owl${i}.md`, "owl owl owl"]));
  const vault = createVault(tempDir(t, { ...files, "seen.md": "owl" }));
  assert.equal(vault.search("owl").length, 100);
  assert.deepEqual(vault.search("owl", { only: (p) => !p.startsWith("hidden/") }).map((h) => h.path), ["seen.md"]);
  const resolve = vault.resolver((p) => p === "seen.md");
  assert.equal(resolve({ type: "wiki", target: "owl1" }, "seen.md"), undefined);
  assert.equal(vault.resolver()({ type: "wiki", target: "owl1" }, "seen.md"), "hidden/owl1.md");
});

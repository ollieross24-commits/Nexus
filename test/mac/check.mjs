// Runs the real Mac helpers. macOS only: node test/mac/check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  console.log("SKIPPED: this check needs macOS.");
  process.exit(0);
}

const mac = fileURLToPath(new URL("../../server/mac/", import.meta.url));
const osascript = ["/usr/bin/osascript", ["-l", "JavaScript"]];
const temp = process.env.RUNNER_TEMP ?? os.tmpdir();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, find, seconds = 40) {
  for (let i = 0; i < seconds * 4; i++) {
    const found = find();
    if (found) return found;
    await wait(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const work = fs.mkdtempSync(path.join(temp, "nexus-check-"));
const note = path.join(work, "known.txt");
fs.writeFileSync(note, "\n\n   ORANGE PELICAN SEVENTEEN\n");

const watcher = spawn(osascript[0], [...osascript[1], path.join(mac, "watch.jxa")], { stdio: ["ignore", "pipe", "inherit"] });
let output = "";
watcher.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
const samples = () => output.split("\n").slice(0, -1).map((line) => JSON.parse(line));

try {
  execFileSync("open", ["-a", "TextEdit", note]);
  const front = await until("a TextEdit sample", () => samples().findLast((s) => s.app === "TextEdit" && s.windowId));
  console.log("sample:", JSON.stringify(front));
  assert.equal(front.bundle, "com.apple.TextEdit");
  for (const key of ["pid", "windowId"]) assert.ok(Number.isInteger(front[key]), key);
  for (const key of ["private", "locked", "permission"]) assert.equal(typeof front[key], "boolean", key);
  assert.equal(typeof front.idle, "number");
  assert.equal(front.url, null);
  assert.equal(watcher.exitCode, null, "the watcher is still running");

  execFileSync("screencapture", ["-x", path.join(temp, "nexus-mac.png")]);
  console.log(`screenshot: ${path.join(temp, "nexus-mac.png")}`);

  if (front.permission) {
    const seen = execFileSync("swift", [fileURLToPath(new URL("../../mac/read-screen.swift", import.meta.url)), path.join(temp, "nexus-mac.png")], { encoding: "utf8" });
    assert.match(seen, /Nexus is recording/, "the menu bar item is on screen");
  }

  const read = (id) => {
    const folder = fs.mkdtempSync(path.join(temp, "nexus-screen-"));
    try {
      return execFileSync(osascript[0], [...osascript[1], path.join(mac, "screen-text.jxa"), String(id), folder], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
    } finally {
      assert.ok(!fs.existsSync(folder), "the picture and its folder are gone");
    }
  };
  assert.throws(() => read(999999999), "a window that does not exist fails");
  if (front.permission) {
    assert.match(front.title ?? "", /known/);
    const { text } = JSON.parse(read(front.windowId));
    console.log("read:", JSON.stringify(text));
    assert.match(text, /PELICAN/i);
  } else console.log("SKIPPED: no Screen Recording permission, so window titles and screen text were not checked.");
} finally {
  watcher.kill("SIGKILL");
  try {
    execFileSync("pkill", ["-x", "TextEdit"]);
  } catch {}
}

// The watcher must notice that the process that started it has died.
const script = `const c = require("node:child_process").spawn(${JSON.stringify(osascript[0])}, ${JSON.stringify([...osascript[1], path.join(mac, "watch.jxa")])}, { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);`;
const parent = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
let printed = "";
parent.stdout.on("data", (chunk) => (printed += chunk));
const pid = Number(await until("the helper to start", () => printed.includes("\n") && printed.trim()));
const alive = () => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
try {
  await wait(3000);
  assert.ok(alive(), "the helper is running while its parent is");
  parent.kill("SIGKILL");
  await until("the helper to exit with its parent", () => !alive(), 15);
} finally {
  parent.kill("SIGKILL");
  if (alive()) process.kill(pid, "SIGKILL");
  fs.rmSync(work, { recursive: true, force: true });
}

// The whole recorder with a real browser: pages and searches are logged, a private window is not.
const chromeApp = "/Applications/Google Chrome.app";
if (!fs.existsSync(chromeApp)) console.log("SKIPPED: Google Chrome is not installed, so page addresses were not checked.");
else {
  const { createVault } = await import("../../server/vault.js");
  const { createTracker } = await import("../../server/tracker.js");
  const dir = fs.mkdtempSync(path.join(temp, "nexus-vault-"));
  const config = fs.mkdtempSync(path.join(temp, "nexus-config-"));
  const site = http.createServer((req, res) => {
    const name = req.url.includes("secret") ? "Hidden heron" : "Public puffin";
    res.setHeader("content-type", "text/html");
    res.end(`<title>${name}</title><h1 style="font-size:60px">${name.toUpperCase()} WORDS</h1>`);
  });
  await new Promise((done) => site.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${site.address().port}`;
  const tracker = createTracker({ vault: createVault(dir), configDir: config });
  // nobody touches this machine, so move the mouse or it counts as idle
  const nudge = () => execFileSync(osascript[0], [...osascript[1], "-e", "ObjC.import('Cocoa'); for (const x of [300, 301]) $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, $.CGPointMake(x, 300), 0))"], { timeout: 20_000 });
  const chrome = (...args) => execFileSync("open", ["-na", chromeApp, "--args", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${config}/chrome`, ...args], { timeout: 60_000 });
  const step = (what) => console.log(`${new Date().toISOString().slice(11, 19)} ${what}`);
  const watch = async (seconds) => {
    for (let i = 0; i < seconds / 5; i++) {
      nudge();
      await wait(5000);
    }
  };
  try {
    step("opening Chrome");
    chrome(`${base}/public?token=abc123`);
    step("Chrome opened");
    await wait(5000);
    tracker.set({ on: true, screenText: true });
    await watch(25);
    step("opening a private window");
    chrome("--incognito", `${base}/secret`);
    await watch(20);
    step("reading the log");
    tracker.close();
    const logs = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".md")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    console.log(`log:\n${logs}`);
    assert.match(logs, /Google Chrome/);
    assert.doesNotMatch(logs, /heron|secret|abc123/i, "nothing private is logged");
    if (logs.includes(`${base}/public`)) assert.match(logs, /PUFFIN WORDS/, "the text on the page");
    else console.log("SKIPPED: macOS did not allow reading Chrome's address here.");
  } catch (error) {
    // printed here, because the clean up below can hang too; the picture shows any dialog in the way
    console.log("FAILED:", error);
    const picture = path.join(temp, "nexus-mac.png");
    execFileSync("screencapture", ["-x", picture], { timeout: 20_000 });
    console.log("on screen:", execFileSync("swift", [fileURLToPath(new URL("../../mac/read-screen.swift", import.meta.url)), picture], { encoding: "utf8", timeout: 90_000 }));
    throw error;
  } finally {
    tracker.close();
    site.close();
    site.closeAllConnections();
    try {
      execFileSync("pkill", ["-f", `${config}/chrome`]);
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
console.log("Mac helpers are fine.");

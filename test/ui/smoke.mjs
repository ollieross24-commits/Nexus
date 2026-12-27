// Drives the real page in a browser. BROWSER=chromium (default) | firefox | webkit
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { createVault } from "../../server/vault.js";
import { createApp } from "../../server/app.js";
import { createAI } from "../../server/ai.js";
import { createChats } from "../../server/chats.js";
import { createSeals } from "../../server/seals.js";

const name = process.env.BROWSER || "chromium";
setTimeout(() => { console.log("FAIL the run took over 90 s"); process.exit(1); }, 90_000).unref();

const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-ui-"))), "vault");
fs.cpSync(fileURLToPath(new URL("../../examples/vault", import.meta.url)), dir, { recursive: true });
// Digest all would fetch the example links from the internet.
fs.rmSync(path.join(dir, "raw/links"), { recursive: true, force: true });
process.on("exit", () => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

let made = 0;
const provider = {
  name: "api",
  async complete({ schema, system }) {
    if (schema?.properties.notes) return { notes: [] };
    if (system.startsWith("You answer a question")) return "It is set out in [[Weekly rhythm]].";
    return schema
      ? { title: `Smoke digest ${++made}`, folder: "Ideas", tags: ["smoke"], importance: 30 }
      : "Written by the fake provider.";
  },
};
const vault = createVault(dir);
let server;
const ai = createAI({ vault, provider, emit: (e, d) => server.broadcast(e, d) });
let cleared = 0;
const recording = { supported: true, on: false, screenText: false, safariPages: false, ignore: [], permission: false, error: null, folder: "Activity log", today: null };
const tracker = {
  state: () => ({ ...recording }),
  set: (change) => (Object.assign(recording, change), recording),
  openSettings: () => {},
  clear: () => void cleared++,
};
// An empty home, so that the real conversations of whoever runs this stay unread.
const home = path.join(path.dirname(dir), "home");
fs.mkdirSync(home);
const chats = createChats({ vault, home, configDir: path.join(home, ".nexus") });
// The public timestamp stays off, and a request to a calendar would fail the run.
let calls = 0;
const fetch = async () => { calls++; throw new Error("the smoke run has no calendars"); };
const seals = createSeals({ vault, configDir: path.join(home, ".nexus"), fetch, onChange: () => server.broadcast("state", {}) });
server = createApp({ vault, ai, tracker, chats, seals, port: 0 });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
vault.watch();
const base = `http://127.0.0.1:${server.address().port}`;

const read = (rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const has = (rel) => fs.existsSync(path.join(dir, rel));
const until = async (what, ok) => {
  const end = Date.now() + 7000;
  while (!(await ok())) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
};

const browser = await playwright[name].launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(7000);
const errors = [];
let expect409 = false; // the conflict flow makes the browser log the refused save
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() !== "error" || (expect409 && /409/.test(m.text()))) return;
  errors.push(m.text());
});

let failed = 0;
async function flow(label, run) {
  const start = Date.now();
  try {
    await run();
    console.log(`PASS ${label} (${Date.now() - start} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${label}: ${e.message}`);
    await page.reload().catch(() => {}); // drop any dialog or half-done state
  }
}

async function open(rel) {
  await page.evaluate((p) => (location.hash = "note=" + encodeURIComponent(p)), rel);
  await page.locator("#note .path", { hasText: rel }).or(page.locator("#note .editor")).first().waitFor();
  await until(`${rel} to open`, async () => (await page.textContent("#note .path")) === rel);
}
async function edit(rel) {
  await open(rel);
  await page.click('#note [data-f="edit"]');
  await page.locator(".editor").evaluate((a) => { a.focus(); a.setSelectionRange(a.value.length, a.value.length); });
}
const menuItem = async (item) => {
  await page.click('[aria-label="Note actions"]');
  await page.click(`.menu button:has-text("${item}")`);
};

const RENAMED = "Plan for 2027";
let noWebGL = false;

await flow("page loads without console errors", async () => {
  await page.goto(base);
  await page.locator("#list .vl-row").first().waitFor();
  await until("the body or its error", async () =>
    (await page.isVisible("#body-error")) || (await page.locator(".callout").count()) > 0);
  noWebGL = await page.isVisible("#body-error");
  if (noWebGL) errors.splice(0, errors.length, ...errors.filter((e) => !/webgl/i.test(e)));
  assert.deepEqual(errors, []);
});

await flow("body is drawn", async () => {
  if (noWebGL) {
    assert.match(await page.textContent("#body-error"), /could not be drawn/);
    console.log("     no WebGL in this browser: checked the error message instead");
    return;
  }
  // Overlays are hidden so that only canvas pixels can count.
  const painted = async () => {
    const shot = await page.locator("#body").screenshot({ style: "#callouts, #leaders, #views-bar, #tip, #toasts { visibility: hidden }" });
    return page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 30) n++;
      return n;
    }, "data:image/png;base64," + shot.toString("base64"));
  };
  await until("more than 500 painted pixels", async () => (await painted()) > 500);
});

await flow("open a note from the list", async () => {
  const row = page.locator("#list .vl-row:not([aria-expanded])").first();
  const title = await row.getAttribute("title");
  await row.click();
  await until("the note title", async () => (await page.textContent("#note .title h2")) === title);
});

await flow("a click survives the list redrawing under it", async () => {
  const row = page.locator("#list .vl-row:not([aria-expanded])").nth(1);
  const title = await row.getAttribute("title");
  const box = await row.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 10);
  await page.mouse.down();
  await Promise.all([page.waitForResponse("**/api/state"), server.broadcast("state", {})]);
  await new Promise((done) => setTimeout(done, 200)); // time for the redraw that must not happen yet
  await page.mouse.up();
  await until("the note title", async () => (await page.textContent("#note .title h2")) === title);
});

await flow("edit and autosave reaches disk", async () => {
  await edit("Weekly rhythm.md");
  await page.keyboard.type(" zebrafinch");
  await until("the text on disk", () => read("Weekly rhythm.md").includes("zebrafinch"));
  await until("Saved", async () => (await page.textContent("#note .saved")) === "Saved");
});

await flow("the Mac app's save writes what was just typed, before autosave would", async () => {
  await page.click('#note [data-f="edit"]'); // Done: edit() below starts from the reading view
  await edit("Weekly rhythm.md");
  await page.keyboard.type(" quokka");
  assert.equal(await page.evaluate(() => window.nexusSave()), true);
  assert.ok(read("Weekly rhythm.md").includes("quokka"), "not on disk when nexusSave resolved");
});

await flow("external change conflicts, Keep mine wins", async () => {
  await edit("Tools I keep.md");
  expect409 = true;
  await page.keyboard.type(" MINE");
  fs.appendFileSync(path.join(dir, "Tools I keep.md"), "\nfrom outside\n");
  await page.locator(".conflict").waitFor();
  assert.ok(!read("Tools I keep.md").includes("MINE"), "overwrote the outside change before asking");
  await page.click('.conflict button:has-text("Keep mine")');
  await until("my text on disk", () => read("Tools I keep.md").includes("MINE"));
  await page.locator(".conflict").waitFor({ state: "detached" });
});

await flow("add a tag", async () => {
  await open("Who helps me.md");
  await page.fill(".tag-input", "smoketag");
  await page.press(".tag-input", "Enter");
  await until("the tag on disk", () => /tags:.*smoketag/s.test(read("Who helps me.md")));
  await page.locator("#note .tag", { hasText: "smoketag" }).waitFor();
});

await flow("raising importance moves a note to the brain", async () => {
  const note = vault.state().notes.find((n) => n.region === "body" && n.folder === "Kitchen");
  await open(note.path);
  await page.locator('#note [data-f="imp"]').fill("100");
  await until("importance on disk", () => /^importance: 100$/m.test(read(note.path)));
  await until("the brain region", () => vault.note(note.path).region === "brain");
  await page.locator("#imp-words", { hasText: /^Brain, \d+(st|nd|rd|th) of \d+$/ }).waitFor();
});

await flow("rename rewrites links", async () => {
  await open("Goals for 2027.md");
  await menuItem("Rename");
  await page.fill("dialog input", RENAMED);
  await page.press("dialog input", "Enter");
  await until("the renamed file", () => has(`${RENAMED}.md`) && !has("Goals for 2027.md"));
  await until("the rewritten link", () => read("Weekly rhythm.md").includes(`[[${RENAMED}]]`));
});

await flow("delete and undo", async () => {
  await open("Year at a glance.md");
  await menuItem("Delete");
  await until("the file to go", () => !has("Year at a glance.md"));
  await page.click('.toast button:has-text("Undo")');
  await until("the file to come back", () => has("Year at a glance.md"));
});

await flow("paste a link and text into the stomach", async () => {
  await page.click("#tab-stomach");
  await page.fill("#add-text", `${base}/`); // our own page, so digesting needs no internet
  await page.press("#add-text", "Enter");
  await until("the link file", () => has("raw/links") && fs.readdirSync(path.join(dir, "raw/links"), { recursive: false }).length === 1);
  await page.evaluate(() => {
    document.activeElement.blur();
    // A plain event: not every engine lets a script fill in ClipboardEvent.clipboardData.
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", { value: { files: [], getData: () => "pasted smoke thought" } });
    document.body.dispatchEvent(e);
  });
  await until("the text file", () => has("raw/text/pasted smoke thought.txt"));
});

await flow("upload a file", async () => {
  await page.click("#tab-stomach");
  await page.setInputFiles("#file", { name: "upload.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded by the smoke test") });
  await until("the upload on disk", () => has("raw/text/upload.txt") && read("raw/text/upload.txt") === "uploaded by the smoke test");
  await page.locator('#raw-list li[data-path="raw/text/upload.txt"]').waitFor();
});

await flow("digest all makes tagged notes with a source", async () => {
  await page.click("#tab-stomach");
  await page.click("#digest-all");
  await page.click("dialog button.primary");
  await until("every raw item to be digested", () => vault.state().raw.every((r) => r.note));
  const note = vault.state().raw.find((r) => r.path === "raw/text/upload.txt").note;
  assert.match(read(note), /tags: \[\s*smoke\s*\]/);
  assert.match(read(note), /source: raw\/text\/upload\.txt/);
  assert.ok(ai.jobs().every((j) => j.status === "done"), ai.jobs().find((j) => j.error)?.error);
});

await flow("search finds text inside a note", async () => {
  await page.click("#tab-notes");
  await page.fill("#search", "zebrafinch");
  await page.locator('#list .vl-row[title="Weekly rhythm"]').waitFor();
  await page.fill("#search", "");
});

await flow("palette runs Toggle theme", async () => {
  await page.keyboard.press("Control+k");
  await page.fill(".palette input", "toggle theme");
  await page.press(".palette input", "Enter");
  await until("the light theme", async () => (await page.getAttribute("html", "data-theme")) === "light");
});

await flow("ask through the palette, open a source, go back", async () => {
  const question = "What is my weekly rhythm?";
  await page.keyboard.press("Control+k");
  await page.fill(".palette input", question);
  await page.press(".palette input", "Enter");
  await page.click("dialog button.primary"); // asking is agreed to separately
  await page.locator("#note .answer", { hasText: "It is set out in" }).waitFor();
  await until("focus on the answer", () => page.evaluate(() => document.activeElement.matches(".answer .md")));
  await page.click('#note .links button:has-text("Weekly rhythm")');
  await until("the source note", async () => (await page.textContent("#note .path")) === "Weekly rhythm.md");
  await page.click('#note [data-f="back"]');
  await page.locator("#note .answer").waitFor();
  assert.equal(await page.inputValue("#ask-input"), question);
  await page.click('#note .answer a.wiki');
  await page.locator('#note [data-f="back"]').waitFor();
  await page.goBack();
  await page.locator("#note .answer").waitFor();
  await page.click('#note button:has-text("Save as note")');
  await until("the saved note", () => has("What is my weekly rhythm.md"));
  assert.match(read("What is my weekly rhythm.md"), /tags: \[\s*answer\s*\][\s\S]*\[\[Weekly rhythm\]\]/);
  await page.click('#note [data-f="back"]');
  await page.locator("#note .answer").waitFor();
  await page.click('#note [aria-label="Close"]');
  await page.locator("#note").waitFor({ state: "hidden" });
});

const saved = () => JSON.parse(read(".nexus/access.json"));

await flow("choose what AI can read", async () => {
  await page.click("#tab-notes");
  await page.click("#access-btn");
  await page.getByRole("checkbox", { name: /^Activity log/ }).waitFor();
  assert.equal(await page.getByRole("checkbox", { name: /^Activity log/ }).isChecked(), false);
  await page.getByRole("checkbox", { name: /^Kitchen/ }).uncheck();
  await page.click('dialog button:has-text("Save")');
  await until("the saved access", () => has(".nexus/access.json") && saved().sections.Kitchen === false);
  await page.locator("#access-btn", { hasText: /AI reads \d+ of \d+ sections/ }).waitFor();
  const note = vault.state().notes.find((n) => n.folder === "Kitchen");
  await open(note.path);
  await menuItem("Sort with AI");
  await page.click('dialog button:has-text("Change access")');
  await page.click('dialog button:has-text("All")');
  await page.click('dialog button:has-text("Save")');
  await page.locator("#access-btn", { hasText: "AI reads all sections" }).waitFor();
});

await flow("bring in a ChatGPT export", async () => {
  const at = 1_700_000_000;
  const said = (id, parent, role, text, children) => [id, { parent, children, message: { author: { role }, create_time: at, content: { content_type: "text", parts: [text] } } }];
  const talk = {
    conversation_id: "smoke-1", title: "Sourdough smoke", create_time: at, current_node: "b",
    mapping: { root: { children: ["a"] }, ...Object.fromEntries([said("a", "root", "user", "How long do I proof it?", ["b"]), said("b", "a", "assistant", "Until it has grown by half.", [])]) },
  };
  await page.click("#tab-stomach");
  await page.click('#add-raw button:has-text("Bring in chats")');
  await page.getByRole("switch", { name: /^Claude Code 0 conversations found/ }).waitFor();
  const file = { name: "conversations.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify([talk])) };
  await page.setInputFiles('dialog input[type="file"]', file);
  await page.locator("dialog [role=status]", { hasText: "Added 1 chat from ChatGPT." }).waitFor();
  await page.click('dialog button:has-text("Close")');
  await until("focus back on the opener", () => page.evaluate(() => document.activeElement.textContent === "Bring in chats"));
  const note = () => vault.state().notes.find((n) => n.path.startsWith("Chats/ChatGPT/"));
  await until("the chat note", () => !!note());
  await open(note().path);
  await page.locator("#note .source", { hasText: /^Written .*2023/ }).waitFor();
  await page.locator("#note .md", { hasText: "Until it has grown by half." }).waitFor();
  // Closed while the server is still reading: the result comes as a toast.
  // Slowed on the server, because WebKit loses an uploaded file when Playwright intercepts the request.
  const { importFile } = chats;
  chats.importFile = async (file) => { await new Promise((done) => setTimeout(done, 500)); return importFile(file); };
  await page.click('#add-raw button:has-text("Bring in chats")');
  await page.setInputFiles('dialog input[type="file"]', file);
  await page.click('dialog button:has-text("Close")');
  await page.locator(".toast", { hasText: "No new chats from ChatGPT. 1 was already here." }).waitFor();
  chats.importFile = importFile;
});

await flow("open older versions and bring one back", async () => {
  await edit("Who helps me.md");
  const before = read("Who helps me.md");
  await page.keyboard.type(" numbat");
  await until("the edit on disk", () => read("Who helps me.md").includes("numbat"));
  await menuItem("Older versions");
  await page.locator("dialog .version-text").waitFor();
  await page.locator("dialog [role=status]", { hasText: "Showing the version from" }).waitFor();
  await page.click('dialog button:has-text("Bring this one back")');
  await until("the old text on disk", () => read("Who helps me.md") === before);
  await until("the old text in the editor", async () => !(await page.inputValue(".editor")).includes("numbat"));
  await until("focus back on the note menu", () => page.evaluate(() => document.activeElement.dataset.f === "more"));
});

await flow("turn assistants on and see the command", async () => {
  await page.click("#tab-notes");
  await page.keyboard.press("Control+k");
  await page.fill(".palette input", "connect an assistant");
  await page.press(".palette input", "Enter");
  await page.getByRole("checkbox", { name: "Let other assistants use Nexus" }).check();
  await page.click('dialog button:has-text("Save")');
  await page.locator("dialog pre", { hasText: "claude mcp add --scope user nexus" }).waitFor();
  assert.equal(saved().assistants, true);
  await page.locator("dialog pre", { hasText: '"mcpServers"' }).waitFor();
  await page.getByRole("button", { name: /^Copy: Claude Code/ }).click();
  await page.locator("dialog [role=status]", { hasText: /Copied|Selected/ }).waitFor();
  await page.click('dialog button:has-text("Close")');
  await page.click("#access-btn");
  await page.click('dialog button:has-text("Connect an assistant")');
  await page.locator("dialog pre").first().waitFor();
  await page.click('dialog button:has-text("Close")');
});

await flow("activity tab turns recording on and off", async () => {
  await page.click("#tab-stomach");
  await page.press("#tab-stomach", "ArrowRight");
  await page.locator("#activity-mode").waitFor();
  await page.locator("#activity-mode .notice").waitFor();
  const record = page.getByRole("switch", { name: "Record activity" });
  await record.click();
  await page.click('dialog button:has-text("Cancel")');
  assert.equal(recording.on, false);
  assert.equal(await record.isChecked(), false);
  await record.click();
  await page.click('dialog button:has-text("Start recording")');
  await until("recording", () => recording.on);
  await page.locator("#rec-btn").waitFor();
  await until("the title marker", async () => (await page.title()).startsWith("Recording"));
  await page.getByRole("switch", { name: "Text on screen" }).click();
  await page.click('dialog button:has-text("Record it")');
  await until("screen text", () => recording.screenText);
  await page.fill("#ignore", "Signal\nbank.example\n");
  await page.press("#ignore", "Tab");
  await until("the ignore list", () => recording.ignore.join() === "Signal,bank.example");
  await page.click('button:has-text("Delete the whole log")');
  await page.click('dialog button:has-text("Delete")');
  await until("the log to be cleared", () => cleared === 1);
  await page.click("#tab-notes");
  await page.click("#rec-btn");
  await page.locator("#activity-mode").waitFor();
  await record.click();
  await until("recording to stop", () => !recording.on);
  await page.locator("#rec-btn").waitFor({ state: "hidden" });
});

await flow("growth goes back to the first file, plays and gives all back", async () => {
  if (noWebGL) { // no body to grow: the command says so instead of doing nothing
    assert.equal(await page.isVisible("#growth"), false);
    await page.keyboard.press("Control+k");
    await page.fill(".palette input", "watch it grow");
    await page.press(".palette input", "Enter");
    await page.getByText("The body cannot be shown in this browser").waitFor();
    assert.equal(await page.locator("#growth-bar").count(), 0);
    return;
  }
  const total = vault.state().notes.length + vault.state().raw.filter((r) => !r.note).length;
  const counted = () => page.locator(".callout .count").evaluateAll((all) => all.reduce((n, el) => n + +el.textContent, 0));
  const text = () => page.getAttribute("#growth-bar input", "aria-valuetext");
  await page.click("#growth");
  await until("focus in the bar", () => page.evaluate(() => !!document.activeElement.closest("#growth-bar")));
  const whole = await text();
  const slider = page.getByRole("slider", { name: "Point in time" });
  await slider.press("Home");
  await until("one file", async () => / 1 file$/.test(await text()));
  await until("one dot counted", async () => (await counted()) === 1);
  await page.click('#growth-bar button:has-text("Play")');
  await until("it to move on", async () => !/ 1 file$/.test(await text()));
  await page.click('#growth-bar button:has-text("Pause")');
  // a state event must not bring the body back to the present
  const held = await text();
  fs.writeFileSync(path.join(dir, "Grown while open.md"), "New.\n");
  await until("the new file", () => vault.state().notes.some((n) => n.path === "Grown while open.md"));
  await new Promise((done) => setTimeout(done, 500));
  assert.equal((await text()).replace(/.*, /, ""), held.replace(/.*, /, ""));
  await page.keyboard.press("Escape");
  await page.locator("#growth-bar").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "growth");
  await until("all dots back", async () => (await counted()) >= total);
  await page.click("#growth");
  assert.notEqual(await text(), whole);
  await page.click('#growth-bar [aria-label="Close growth"]');
  // the command plays at once
  await page.keyboard.press("Control+k");
  await page.fill(".palette input", "watch it grow");
  await page.press(".palette input", "Enter");
  await page.locator('#growth-bar button:has-text("Pause")').waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#growth-bar").waitFor({ state: "hidden" });
});

await flow("seal, see the note sealed and check the seals", async () => {
  await open("Weekly rhythm.md");
  await page.locator("#sealed", { hasText: "Not yet" }).waitFor();
  await page.click("#sealed");
  await page.click('dialog button:has-text("Seal now")');
  await page.locator("dialog [role=status]", { hasText: "Sealed." }).waitFor();
  await page.click('dialog button:has-text("Check all seals")');
  await page.locator("dialog [role=status]", { hasText: /The seal is intact\. It covers \d+ texts\./ }).waitFor();
  assert.equal(await page.getByRole("switch", { name: "Public timestamp" }).isChecked(), false);
  await page.click('dialog button:has-text("Close")');
  await page.locator("#sealed", { hasText: /\d{4}/ }).waitFor();
  await page.click('[aria-label="Note actions"]');
  assert.equal(await page.locator('.menu button:has-text("Save proof")').count(), 0);
  await page.keyboard.press("Escape");
  assert.equal(calls, 0, "a calendar was asked while the public timestamp is off");
});

await flow("phone width sheets", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await page.click('#bar [data-go="files"]');
  await page.locator("#notes-mode").waitFor();
  await page.locator("#list .vl-row:not([aria-expanded])").first().click();
  await page.locator("#note").waitFor();
  assert.equal(Math.round((await page.locator("#note").boundingBox()).width), 390);
  await page.click('[aria-label="Close note"]');
  await page.click('#bar [data-go="stomach"]');
  await page.locator("#stomach-mode").waitFor();
  await page.click('#bar [data-go="body"]');
  await page.locator("#side").waitFor({ state: "hidden" });
  await page.keyboard.press("Control+k");
  await page.fill(".palette input", "activity");
  await page.press(".palette input", "Enter");
  await page.locator("#activity-mode").waitFor();
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, "page scrolls sideways");
});

await flow("no console errors during the run", async () => {
  assert.deepEqual(noWebGL ? errors.filter((e) => !/webgl/i.test(e)) : errors, []);
});

console.log(failed ? `${failed} flow(s) failed in ${name}` : `all flows passed in ${name}`);
await browser.close();
chats.close();
seals.close();
vault.close();
server.close();
server.closeAllConnections();
process.exitCode = failed ? 1 : 0;

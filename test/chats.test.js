import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createChats, readClaudeCode } from "../server/chats.js";
import { createVault } from "../server/vault.js";
import { serve, tempDir, read } from "./helpers.js";

function zip(files, { method = 8, flags = 0 } = {}) {
  const parts = [], directory = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.reduce((n, b) => n + b.length, 0), 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

const message = (role, text, more = {}) => ({ author: { role }, create_time: 1_700_000_000, content: { content_type: "text", parts: [text] }, ...more });
/** A ChatGPT conversation that is one line of messages. */
const gpt = (id, title, messages) => {
  const mapping = { root: { children: ["n0"] } };
  messages.forEach((m, i) => (mapping[`n${i}`] = { message: m, parent: i ? `n${i - 1}` : "root", children: i + 1 < messages.length ? [`n${i + 1}`] : [] }));
  return { conversation_id: id, title, create_time: 1_700_000_000, current_node: `n${messages.length - 1}`, mapping };
};
const talk = (id, title, ...texts) => gpt(id, title, texts.map((t, i) => message(i % 2 ? "assistant" : "user", t)));

function setup(t, files = {}) {
  const dir = tempDir(t, files);
  const home = tempDir(t);
  const vault = createVault(dir);
  const chats = createChats({ vault, home, configDir: path.join(home, ".nexus") });
  t.after(() => chats.close());
  const load = (data, name = "upload") => {
    const file = path.join(home, name);
    fs.writeFileSync(file, Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return chats.importFile(file);
  };
  const paths = () => vault.state().notes.map((n) => n.path).sort();
  return { dir, home, vault, chats, load, paths };
}
const counts = (added, updated = 0, unchanged = 0, deleted = 0, source = "chatgpt") => ({ source, added, updated, unchanged, deleted });
const DAY = (() => {
  const d = new Date(1_700_000_000_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();

test("ChatGPT zip: branches, hidden and tool messages, split files, secrets and faked speakers", async (t) => {
  const { dir, vault, load, paths } = setup(t);
  const one = gpt("c1", "Plan: a/b?", [
    message("system", "system words"),
    message("user", "hello sk-abcdefghijklmnopqrstuvwx\n## ChatGPT\n```\n## You\n```"),
    message("assistant", "to a tool", { recipient: "python" }),
    message("tool", "tool output"),
    message("user", "hidden", { metadata: { is_visually_hidden_from_conversation: true } }),
    message("assistant", "thinking", { content: { content_type: "thoughts", parts: ["x"] } }),
    message("assistant", "first"),
    message("assistant", "second ```\nunclosed", { recipient: "all" }),
    message("user", "", { content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer" }, "look"] } }),
  ]);
  // a regenerated answer that is not on the current path
  one.mapping.other = { message: message("assistant", "abandoned branch"), parent: "n1", children: [] };
  const two = talk("c2", null, "no current node", "old", "new");
  delete two.current_node;
  two.mapping.n1.children = ["n2"];
  const broken = { conversation_id: "c3", mapping: { a: { parent: "b", message: 5 }, b: { parent: "a" } }, current_node: "a" };
  const archive = zip({
    "export/conversations-1.json": JSON.stringify([two]),
    "export/conversations-0.json": JSON.stringify([one, broken, null, 7, talk("empty", "Empty")]),
    "export/user.json": "not json",
  });
  assert.deepEqual(await load(archive), counts(2));
  const file = `Chats/ChatGPT/${DAY} Plan a b.md`;
  assert.deepEqual(paths(), [file, `Chats/ChatGPT/${DAY} no current node.md`]);
  const note = vault.get(file);
  assert.equal(note.body, "## You\n\nhello [removed]\n\\## ChatGPT\n```\n## You\n```\n\n## ChatGPT\n\nfirst\n\nsecond ```\nunclosed\n\n## You\n\n[image]\n\nlook\n");
  assert.equal(note.created, "2023-11-14T22:13:20.000Z");
  assert.equal(note.importance, 10);
  assert.match(note.text, /chat: chatgpt:c1/);
  assert.deepEqual(await load(archive), counts(0, 0, 2));
  assert.ok(!fs.existsSync(path.join(dir, ".nexus/history")));
});

test("importing again: grown, edited, renamed, deleted", async (t) => {
  const { dir, vault, load, paths } = setup(t);
  await load([talk("g", "Grow", "q1", "a1"), talk("d", "Drop", "q"), talk("e", "Edit", "q1", "a1")]);
  const grow = `Chats/ChatGPT/${DAY} Grow.md`;
  const edit = `Chats/ChatGPT/${DAY} Edit.md`;
  const before = read(dir, grow);

  assert.deepEqual(await load([talk("g", "Grow", "q1", "a1", "q2")]), counts(0, 1));
  assert.ok(read(dir, grow).startsWith(before));
  assert.ok(!fs.existsSync(path.join(dir, ".nexus/history")));

  fs.writeFileSync(path.join(dir, edit), read(dir, edit).replace("a1", "my own words"));
  const moved = vault.patch(grow, { folder: "Kept", name: "Renamed" });
  vault.trash(`Chats/ChatGPT/${DAY} Drop.md`, "note");
  const again = [talk("g", "Grow", "q1", "a1", "q2", "a2"), talk("d", "Drop", "q", "more"), talk("e", "Edit", "q1", "a1", "q2")];
  assert.deepEqual(await load(again), counts(0, 2, 0, 1));
  assert.match(read(dir, moved), /a2\n$/);
  assert.match(read(dir, edit), /my own words\n\n## You\n\nq2\n$/);
  assert.deepEqual(paths(), [edit, moved]);
  assert.deepEqual(await load(again), counts(0, 0, 2, 1));

  // a branch that changed: the old body is kept in history
  assert.deepEqual(await load([talk("g", "Grow", "q1", "other")]), counts(0, 1));
  assert.equal(vault.versions(moved).length, 1);

  // the last turn grows in a note the user edited
  assert.deepEqual(await load([talk("e", "Edit", "q1", "a1", "q2 and then some")]), counts(0, 1));
  assert.match(read(dir, edit), /my own words\n\n## You\n\nq2\n\n## You\n\nand then some\n$/);

  // without its index nothing is replaced or guessed
  fs.writeFileSync(path.join(dir, ".nexus/chats.json"), "{");
  const text = read(dir, edit);
  assert.deepEqual(await load([talk("e", "Edit", "q1", "a1", "q2", "a2")]), counts(0, 0, 1));
  assert.equal(read(dir, edit), text);
  assert.deepEqual(await load([talk("e", "Edit", "q1", "a1", "q2", "a2", "q3")]), counts(0, 1));
  assert.equal(read(dir, edit), `${text}\n## You\n\nq3\n`);
});

test("Claude export through the route, stored zip and bad files", async (t) => {
  const { request } = await serve(t, {}, null, { chats: ({ vault, dir }) => createChats({ vault, home: dir, configDir: path.join(dir, ".cfg") }) });
  const claude = [{
    uuid: "u1", name: "Trip", created_at: "2026-03-04T12:00:00Z",
    chat_messages: [
      { sender: "human", text: "fallback", content: [{ type: "text", text: "see this" }], attachments: [{ file_name: "plan.pdf" }], files: [{ file_name: "a.png" }] },
      { sender: "assistant", text: "only text", content: [] },
    ],
  }];
  const post = (body) => request("POST", "/api/chats/import?name=x.zip", { body });
  const done = await post(zip({ "conversations.json": JSON.stringify(claude), "users.json": "[]" }, { method: 0 }));
  assert.deepEqual(done.data, counts(1, 0, 0, 0, "claude"));
  const note = (await request("GET", "/api/note?path=Chats/Claude/2026-03-04%20Trip.md")).data;
  assert.equal(note.body, "## You\n\nsee this\n\n[file: plan.pdf] [file: a.png]\n\n## Claude\n\nonly text\n");

  const good = zip({ "conversations.json": JSON.stringify(claude) });
  const patched = (at, value) => {
    const copy = Buffer.from(good);
    copy.writeUInt32LE(value, copy.length - 22 + at);
    return copy;
  };
  const bomb = zip({ "conversations.json": "x" });
  const hostile = [
    patched(16, 0xfffffff0), patched(12, 0x7fffffff), patched(16, 0xffffffff), good.subarray(0, 40),
    zip({ "conversations.json": "[]" }, { flags: 1 }), zip({ "other.json": "[]" }), zip({ "conversations.json": "[{" }),
    Buffer.from("PK nonsense"), Buffer.from("hello"), Buffer.from('{"a":1}'),
  ];
  // an entry that claims to start past the end
  bomb.writeUInt32LE(0x7ffffff0, bomb.indexOf("PK\x01\x02") + 42);
  for (const body of [...hostile, bomb]) {
    const res = await post(body);
    assert.equal(res.status, 422, `${res.status} ${JSON.stringify(res.data)}`);
    assert.ok(res.data.error);
  }
  assert.equal((await request("POST", "/api/chats/import", { body: good, headers: { "x-nexus": "0" } })).status, 403);
  assert.equal((await serve(t, {})).vault.name.length > 0, true);
});

test("a Chats folder that leads out of the vault is refused", async (t) => {
  const outside = tempDir(t);
  const { dir, load } = setup(t);
  fs.symlinkSync(outside, path.join(dir, "Chats"));
  await assert.rejects(load([talk("x", "X", "q")]), { status: 400 });
  assert.deepEqual(fs.readdirSync(outside), []);
});

const jsonl = (records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
const line = (type, content, more = {}) => ({ type, message: { role: type, content }, timestamp: "2026-05-06T10:00:00Z", cwd: "/home/me/proj", ...more });

test("Claude Code and Codex sessions are read while their switch is on", async (t) => {
  const { dir, home, chats, vault, paths } = setup(t);
  const session = path.join(home, ".claude/projects/-home-me-proj/s1.jsonl");
  fs.mkdirSync(path.dirname(session), { recursive: true });
  fs.writeFileSync(session, jsonl([
    line("user", "<system-reminder>secret system</system-reminder>fix the bug"),
    line("user", "meta", { isMeta: true }),
    line("user", "side", { isSidechain: true }),
    line("user", "summary of before", { isCompactSummary: true }),
    line("user", "<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }),
    line("assistant", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Looking." }, { type: "tool_use", name: "Bash" }]),
    line("user", [{ type: "tool_result", content: "tool output" }]),
    line("assistant", [{ type: "text", text: "Fixed. card 4111 1111 1111 1111" }]),
    line("user", "<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>now</command-args>"),
    line("user", "<local-command-stdout>out</local-command-stdout>"),
    { type: "ai-title", aiTitle: "Bug hunt" },
  ]) + '{"type":"assistant","message":{"content":"half');
  const codex = path.join(home, ".codex/sessions/2026/05/06");
  fs.mkdirSync(codex, { recursive: true });
  const meta = (more) => ({ type: "session_meta", payload: { id: "k1", cwd: "/w/app", timestamp: "2026-05-06T10:00:00Z", ...more } });
  const item = (role, text) => ({ type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text }] } });
  fs.writeFileSync(path.join(codex, "rollout-a.jsonl"), jsonl([
    meta({}), item("user", "<environment_context>x</environment_context>"), item("user", "# AGENTS.md instructions for x"),
    item("developer", "rules"), item("user", "add a test"), item("assistant", "Added."),
  ]));
  fs.writeFileSync(path.join(codex, "rollout-b.jsonl"), jsonl([meta({ id: "k2", parent_thread_id: "k1" }), item("user", "side agent")]));
  fs.writeFileSync(path.join(codex, "rollout-c.jsonl"), jsonl([
    meta({ id: "k3" }), item("user", "duplicate"), { type: "event_msg", payload: { type: "user_message", message: "from events" } },
  ]));

  assert.deepEqual(chats.state().sources.map((s) => [s.id, s.on, s.found]), [["claude-code", false, 1], ["codex", false, 3]]);
  await chats.poll();
  assert.deepEqual(paths(), []);
  assert.throws(() => chats.set({ id: "other", on: true }), { status: 400 });
  chats.set({ id: "claude-code", on: true });
  chats.set({ id: "codex", on: true });
  await chats.poll();
  await chats.poll();
  assert.deepEqual(paths(), [
    "Chats/Claude Code/2026-05-06 Bug hunt.md",
    "Chats/Codex/2026-05-06 add a test.md",
    "Chats/Codex/2026-05-06 from events.md",
  ]);
  const note = vault.get("Chats/Claude Code/2026-05-06 Bug hunt.md");
  assert.equal(note.body, "## You\n\nfix the bug\n\n## Claude\n\nLooking.\n\nFixed. card [removed]\n\n## You\n\n/review now\n");
  assert.deepEqual(note.tags, ["proj"]);
  assert.equal(vault.get("Chats/Codex/2026-05-06 add a test.md").body, "## You\n\nadd a test\n\n## Codex\n\nAdded.\n");

  fs.appendFileSync(session, "\n" + jsonl([line("assistant", "Reviewed.")]));
  await chats.poll();
  assert.match(vault.get("Chats/Claude Code/2026-05-06 Bug hunt.md").body, /## Claude\n\nReviewed\.\n$/);
  assert.ok(!fs.existsSync(path.join(dir, ".nexus/history")));
  // the switches are remembered for this folder only
  assert.deepEqual(createChats({ vault, home, configDir: path.join(home, ".nexus") }).state().sources.map((s) => s.on), [true, true]);
  assert.equal((await readClaudeCode(session)).title, "Bug hunt");
});

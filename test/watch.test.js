import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createVault } from "../server/vault.js";
import { tempDir } from "./helpers.js";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Linux polls every 5 s, so changes are batched: three waits in total, not one per change.
test("watch() notices outside edits, repeated replaces, new and deleted files", { timeout: 28_000 }, async (t) => {
  const dir = tempDir(t, { "a.md": "start", "gone.md": "bye" });
  const vault = createVault(dir);
  const at = (rel) => path.join(dir, rel);
  // Write a temp file and rename it over the target, the way editors save.
  const replace = (rel, text) => {
    fs.writeFileSync(at(`${rel}.tmp`), text);
    fs.renameSync(at(`${rel}.tmp`), at(rel));
  };
  // Reads state only: state() and note() never scan, so only the watcher can make these true.
  const until = async (what, ok) => {
    const end = Date.now() + 8_000;
    while (!ok()) {
      assert.ok(Date.now() < end, `watch() did not notice ${what}`);
      await sleep(50);
    }
  };
  try {
    vault.watch();
    await sleep(500); // macOS arms fs.watch asynchronously

    replace("a.md", "edit one");
    fs.writeFileSync(at("new.md"), "new file");
    fs.mkdirSync(at("sub"));
    fs.writeFileSync(at("sub/deep.md"), "deep");
    await until("the first batch", () =>
      vault.note("a.md").excerpt === "edit one" && vault.note("new.md") && vault.note("sub/deep.md"));

    replace("a.md", "edit two");
    fs.rmSync(at("gone.md"));
    await until("the second replace and the deletion", () =>
      vault.note("a.md").excerpt === "edit two" && !vault.note("gone.md"));

    replace("a.md", "edit three");
    await until("the third replace", () => vault.note("a.md").excerpt === "edit three");
  } finally {
    vault.close(); // before the temp folder is removed, which Windows needs
  }
});

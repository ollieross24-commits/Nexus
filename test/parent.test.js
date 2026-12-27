import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers.js";

const index = fileURLToPath(new URL("../server/index.js", import.meta.url));

async function start(t, env) {
  const child = spawn(process.execPath, [index, tempDir(t), "--port", "0", "--no-open"], { env: { ...process.env, NEXUS_PARENT: "", ...env } });
  t.after(() => child.kill("SIGKILL"));
  const exit = new Promise((done) => child.on("exit", (code) => done(code)));
  let out = "";
  for await (const chunk of child.stdout) if ((out += chunk).includes("http://localhost:")) break;
  return { child, exit };
}
const soon = (exit, ms) => Promise.race([exit, new Promise((done) => setTimeout(done, ms, "running").unref())]);

test("the server stops when the Mac app's end of stdin closes", async (t) => {
  const { child, exit } = await start(t, { NEXUS_PARENT: "stdin" });
  child.stdin.end();
  assert.equal(await soon(exit, 5000), 0);
});

test("without NEXUS_PARENT a closed stdin is ignored", async (t) => {
  const { child, exit } = await start(t, {});
  child.stdin.end();
  assert.equal(await soon(exit, 500), "running");
});

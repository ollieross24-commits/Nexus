import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createVault } from "../server/vault.js";
import { createApp } from "../server/app.js";
import { createAI } from "../server/ai.js";

export function tempDir(t, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  }
  return dir;
}

export const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");

export async function serve(t, files, provider = null, { tracker, chats, seals } = {}) {
  const dir = tempDir(t, files);
  const vault = createVault(dir);
  let server;
  const ai = createAI({ vault, provider, emit: (e, d) => server.broadcast(e, d) });
  server = createApp({ vault, ai, tracker, chats: chats?.({ vault, dir }), seals: seals?.({ vault, dir }), port: 0 });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    ai.cancel();
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();

  // http.request, not fetch: the tests need to forge Host and send raw paths.
  function request(method, url, { body, headers = {} } = {}) {
    const json = body !== undefined && !Buffer.isBuffer(body);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { "x-nexus": "1", ...headers } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = text;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      });
      req.on("error", reject);
      req.end(json ? JSON.stringify(body) : body);
    });
  }

  async function settle() {
    for (let i = 0; i < 500; i++) {
      const jobs = ai.jobs();
      if (jobs.every((j) => !["queued", "running"].includes(j.status))) return jobs;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error("jobs did not finish");
  }
  return { dir, vault, ai, port, request, settle };
}

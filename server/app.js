// HTTP routes, static files and server-sent events.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { fail } from "./vault.js";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, "..", "web");
const SHARED = path.join(here, "..", "shared");
const MAX_JSON = 10 * 1024 * 1024;
const MAX_UPLOAD = 100 * 1024 * 1024;
const MAX_IMPORT = 2 * 1024 * 1024 * 1024;
const ENTRY = path.join(here, "index.js");

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".bin": "application/octet-stream",
};

// Package folders are found by walking up, which also works when npx hoists dependencies
// and when a package's exports map hides the file.
function packageDir(name) {
  for (const dir of require.resolve.paths(name)) {
    const found = path.join(dir, name);
    if (fs.existsSync(path.join(found, "package.json"))) return found;
  }
  throw new Error(`Missing dependency ${name}. Run npm install.`);
}

function vendorFiles() {
  const three = packageDir("three");
  const files = {
    "three/three.module.js": path.join(three, "build/three.module.js"),
    "three/three.core.js": path.join(three, "build/three.core.js"),
    "three/addons/controls/OrbitControls.js": path.join(three, "examples/jsm/controls/OrbitControls.js"),
    "marked.esm.js": path.join(packageDir("marked"), "lib/marked.esm.js"),
    "purify.es.mjs": path.join(packageDir("dompurify"), "dist/purify.es.mjs"),
  };
  for (const [short, name] of [["newsreader", "@fontsource-variable/newsreader"], ["instrument-sans", "@fontsource-variable/instrument-sans"]]) {
    const dir = packageDir(name);
    for (const file of fs.readdirSync(dir)) if (file.endsWith(".css")) files[`fonts/${short}/${file}`] = path.join(dir, file);
    for (const file of fs.readdirSync(path.join(dir, "files"))) files[`fonts/${short}/files/${file}`] = path.join(dir, "files", file);
  }
  return new Map(Object.entries(files).map(([k, v]) => [`/vendor/${k}`, v]));
}

function csp(html) {
  const hashes = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${createHash("sha256").update(m[1].replace(/\r\n?/g, "\n")).digest("base64")}'`);
  return `default-src 'none'; script-src 'self' ${hashes.join(" ")}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

// for pasting into a shell
const quote = (word) =>
  process.platform === "win32"
    ? (/^[\w@%+=:,./\\-]+$/.test(word) ? word : `"${word}"`)
    : (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

export function createApp({ vault, ai, access = ai.access, tracker, chats, seals, port }) {
  const vendor = vendorFiles();
  const clients = new Set();
  let index = null;
  try {
    const html = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
    index = { html, csp: csp(html) };
  } catch {}

  const send = (event, data) => {
    for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  vault.onChange(() => send("state", {}));

  function json(req, res, status, data) {
    let body = JSON.stringify(data);
    const headers = { "content-type": TYPES[".json"], "cache-control": "no-store" };
    if (body.length > 10_240 && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
      body = gzipSync(body, { level: 4 });
      headers["content-encoding"] = "gzip";
    }
    res.writeHead(status, headers).end(body);
  }

  function sendFile(req, res, file, headers = {}) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw fail(404, "Not found.");
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      "content-length": stat.size,
      "cache-control": "no-cache",
      ...headers,
    });
    if (req.method === "HEAD") return res.end();
    return pipeline(fs.createReadStream(file), res).catch(() => {});
  }

  async function readJSON(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      // keep draining: leaving the loop early would destroy the socket before the answer is sent
      if (size <= MAX_JSON) chunks.push(chunk);
    }
    if (size > MAX_JSON) throw fail(413, "That is over 10 MB, which is too large to send.");
    if (!size) return {};
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw fail(400, "The request was not valid JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "The request was not valid JSON.");
    return body;
  }

  /** Streams the request body to a temporary file and hands that to `use`. */
  async function upload(req, max, tooBig, use) {
    const tmp = vault.tempFile();
    let size = 0;
    const limit = new Transform({
      transform(chunk, _, done) {
        size += chunk.length;
        done(size > max ? fail(413, tooBig) : null, chunk);
      },
    });
    try {
      // not pipeline(req): that would destroy the socket before the error could be sent
      const out = pipeline(limit, fs.createWriteStream(tmp));
      req.on("error", (error) => limit.destroy(error));
      req.pipe(limit);
      await out;
      return await use(tmp);
    } finally {
      req.unpipe();
      req.resume();
      fs.rmSync(tmp, { force: true });
    }
  }

  const list = (body, kind, items) => {
    if (!Array.isArray(body.paths) || !body.paths.length) throw fail(400, "Choose at least one file.");
    vault.scan(); // once here, not once per path: a scan of a big vault takes a while
    const known = new Set(vault.state()[items].map((item) => item.path));
    if (!body.paths.every((p) => known.has(p))) throw fail(404, "That file is not in the folder any more.");
    return { jobs: ai.enqueue(kind, body.paths) };
  };

  const recorder = () => {
    if (!tracker) throw fail(422, "Recording is not available on this computer.");
    return tracker;
  };

  const reader = () => {
    if (!chats) throw fail(422, "Importing chats is not available here.");
    return chats;
  };

  const sealer = () => {
    if (!seals) throw fail(422, "Seals are not available here.");
    return seals;
  };

  function proof(res, query) {
    const rel = query.get("path");
    const bytes = sealer().proof(rel);
    // RFC 5987: what encodeURIComponent leaves alone and must not stay
    const name = encodeURIComponent(`${path.posix.basename(rel)}.ots`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    res.writeHead(200, {
      "content-type": "application/vnd.opentimestamps.ots",
      "content-disposition": `attachment; filename="proof.ots"; filename*=UTF-8''${name}`,
      "content-length": bytes.length,
      "cache-control": "no-store",
    }).end(bytes);
  }

  const routes = {
    "GET /api/seals": () => sealer().state(),
    "PUT /api/seals": ({ body }) => sealer().set(body),
    "POST /api/seals": () => sealer().run(),
    "GET /api/seals/check": () => sealer().check(),
    "GET /api/seals/note": ({ query }) => sealer().note(query.get("path")),
    "GET /api/history": ({ query }) => vault.versions(query.get("path")),
    "GET /api/history/version": ({ query }) => vault.version(query.get("path"), query.get("id")),
    "GET /api/chats": () => reader().state(),
    "PUT /api/chats": ({ body }) => reader().set(body),
    "POST /api/chats/import": ({ req }) => {
      reader();
      return upload(req, MAX_IMPORT, "Exports can be at most 2 GB.", (tmp) => chats.importFile(tmp));
    },
    "GET /api/assistants": () => {
      const args = [ENTRY, "mcp", vault.root];
      return {
        command: `claude mcp add --scope user nexus -- ${[process.execPath, ...args].map(quote).join(" ")}`,
        config: { mcpServers: { nexus: { command: process.execPath, args } } },
      };
    },
    "GET /api/state": () => ({ vault: vault.name, ...vault.state(), jobs: ai.jobs(), ai: ai.info, access: access.get(), tracker: tracker?.state() ?? null }),
    "PUT /api/access": ({ body }) => {
      access.set(body);
      send("state", {});
      return access.get();
    },
    "PUT /api/tracker": async ({ body }) => {
      await recorder().set(body);
      return tracker.state();
    },
    "POST /api/tracker/permission": async () => (await recorder().openSettings(), {}),
    "DELETE /api/tracker/log": async () => {
      await recorder().clear();
      vault.scan();
      send("state", {});
      return {};
    },
    "GET /api/note": ({ query }) => vault.get(query.get("path")),
    "PUT /api/note": ({ body }) => vault.get(vault.save(body.path, body.text, body.version)),
    "POST /api/note": ({ body }) => {
      if (typeof body.title !== "string" || !body.title.trim()) throw fail(400, "A note needs a title.");
      if (body.importance != null && !(body.importance >= 0 && body.importance <= 100)) throw fail(400, "Importance is a number from 0 to 100.");
      if (body.tags != null && !Array.isArray(body.tags)) throw fail(400, "Tags are a list of words.");
      const created = vault.create({
        title: body.title.trim(), folder: body.folder, body: String(body.body ?? ""),
        meta: { importance: body.importance, tags: body.tags?.length ? body.tags.map(String) : null },
      });
      return [201, vault.get(created)];
    },
    "PATCH /api/note": ({ body }) => vault.get(vault.patch(body.path, body)),
    "DELETE /api/note": ({ query }) => ({ trash: vault.trash(query.get("path"), "note") }),
    "POST /api/restore": ({ body }) => ({ path: vault.restore(body.trash) }),
    "GET /api/search": ({ query }) => vault.search(query.get("q") ?? ""),
    "POST /api/raw": async ({ req, query }) => {
      if (!query.get("name")) throw fail(400, "The file needs a name.");
      const name = query.get("name");
      return [201, await upload(req, MAX_UPLOAD, "Files can be at most 100 MB.", (tmp) => vault.addRaw(name, { tmp }))];
    },
    "POST /api/raw/link": ({ body }) => {
      let url;
      try {
        url = new URL(body.url);
      } catch {}
      if (!url || !["http:", "https:"].includes(url.protocol)) throw fail(400, "Paste a link that starts with http or https.");
      const name = `${url.hostname} ${url.pathname.split("/").filter(Boolean).pop() ?? ""}`.trim().slice(0, 80);
      return [201, vault.addRaw(`${name.replace(/\./g, "-")}.url`, Buffer.from(`[InternetShortcut]\r\nURL=${url.href}\r\n`))];
    },
    "POST /api/raw/text": ({ body }) => {
      if (typeof body.text !== "string" || !body.text.trim()) throw fail(400, "There is no text to save.");
      const wanted = String(body.name || body.text.trim().split("\n")[0].replace(/^#+\s*/, "").slice(0, 60)).replace(/\./g, " ");
      const name = typeof body.name === "string" && /\.(txt|md|csv|json)$/i.test(body.name) ? body.name : `${wanted}.txt`;
      return [201, vault.addRaw(name, Buffer.from(body.text))];
    },
    "DELETE /api/raw": ({ query }) => ({ trash: vault.trash(query.get("path"), "raw") }),
    "POST /api/digest": ({ body }) => list(body, "digest", "raw"),
    "POST /api/organize": ({ body }) => list(body, body.rewrite === true ? "rewrite" : "sort", "notes"),
    "POST /api/jobs/cancel": () => (ai.cancel(), {}),
  };

  // Newline-delimited JSON: progress lines, then the answer or an error.
  async function answer(req, res) {
    const { question } = await readJSON(req);
    const controller = new AbortController();
    res.on("close", () => controller.abort()); // also fires after a finished answer, where it does nothing
    if (res.destroyed) return;
    const line = (data) => {
      if (!res.headersSent) res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
      res.write(`${JSON.stringify(data)}\n`);
    };
    try {
      line(await ai.ask(question, { signal: controller.signal, onStep: line }));
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!res.headersSent) throw error;
      line({ error: error.message });
    }
    res.end();
  }

  function events(req, res) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": hello\n\n");
    clients.add(res);
    const beat = setInterval(() => res.write(": beat\n\n"), 25_000);
    res.on("close", () => {
      clearInterval(beat);
      clients.delete(res);
    });
  }

  function guard(req) {
    const own = server.address()?.port ?? port;
    const host = req.headers.host?.toLowerCase();
    const hosts = ["localhost", "127.0.0.1", "[::1]"].flatMap((h) => (own === 80 ? [h, `${h}:80`] : [`${h}:${own}`]));
    if (!hosts.includes(host)) throw fail(403, "Nexus only answers to localhost.");
    if (req.method === "GET" || req.method === "HEAD") return;
    const origin = req.headers.origin;
    if (req.headers["x-nexus"] !== "1" || (origin !== undefined && origin !== `http://${host}`)) {
      throw fail(403, "That request did not come from the Nexus page.");
    }
  }

  function inDir(base, rel) {
    const file = path.join(base, rel);
    if (rel.includes("\0") || !file.startsWith(base + path.sep) || rel.split("/").some((s) => s.startsWith("."))) throw fail(404, "Not found.");
    return file;
  }

  async function handle(req, res) {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    guard(req);
    // split by hand: URL() would quietly resolve ".." before it could be rejected
    const [rawPath, ...rest] = req.url.split("?");
    let pathname;
    try {
      pathname = decodeURIComponent(rawPath);
    } catch {
      throw fail(400, "That address is not valid.");
    }
    const query = new URLSearchParams(rest.join("?"));

    if (pathname.startsWith("/api/")) {
      if (pathname === "/api/events" && req.method === "GET") return events(req, res);
      if (pathname === "/api/ask" && req.method === "POST") return answer(req, res);
      if (pathname === "/api/seals/proof" && req.method === "GET") return proof(res, query);
      const route = routes[`${req.method} ${pathname}`];
      if (!route) throw fail(404, "Not found.");
      const body = req.method === "GET" || req.method === "DELETE" || pathname === "/api/raw" || pathname === "/api/chats/import" ? {} : await readJSON(req);
      const out = await route({ req, query, body });
      return Array.isArray(out) && typeof out[0] === "number" ? json(req, res, ...out) : json(req, res, 200, out);
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw fail(405, "That is not allowed here.");

    if (pathname.startsWith("/raw-file/")) {
      const file = vault.safe(pathname.slice("/raw-file/".length), "raw");
      const type = TYPES[path.extname(file).toLowerCase()];
      // markup is shown as text so it can never run as this page's origin
      const headers = { "content-security-policy": "sandbox" };
      if (type && /html|svg|javascript|css/.test(type)) headers["content-type"] = TYPES[".txt"];
      return sendFile(req, res, file, headers);
    }
    if (pathname === "/" || pathname === "/index.html") {
      if (!index) throw fail(404, "The web page is missing from this install.");
      res.writeHead(200, { "content-type": TYPES[".html"], "content-security-policy": index.csp, "cache-control": "no-cache" });
      return res.end(index.html);
    }
    if (pathname.startsWith("/vendor/")) {
      const file = vendor.get(pathname);
      if (!file) throw fail(404, "Not found.");
      return sendFile(req, res, file);
    }
    if (pathname.startsWith("/shared/")) return sendFile(req, res, inDir(SHARED, pathname.slice(8)));
    return sendFile(req, res, inDir(WEB, pathname.slice(1)));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const status = error.status ?? 500;
      if (status === 500) console.error(error);
      if (res.headersSent) return res.destroy();
      req.resume();
      const message = status === 500 ? "Something went wrong. The terminal running Nexus has the details." : error.message;
      json(req, res, status, { error: message });
    });
  });
  server.broadcast = send;
  return server;
}

#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createVault } from "./vault.js";
import { createApp } from "./app.js";
import { createAI } from "./ai.js";
import { createAccess } from "./access.js";
import { createTracker } from "./tracker.js";
import { createChats } from "./chats.js";
import { createSeals } from "./seals.js";
import { serveAssistants } from "./mcp.js";

const HELP = `nexus [folder] [options]

Shows a folder of markdown files as a human body. The default folder is the current one.

  nexus mcp <folder>   let assistants search, read and add notes (they start it themselves)

  --port <n>   port to listen on (default 4177)
  --no-open    do not open the browser
  --demo       open a throwaway copy of the example vault
  --help       show this
  --version    show the version`;

const die = (message) => {
  console.error(message);
  process.exit(1);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      port: { type: "string", default: "4177" },
      open: { type: "boolean", default: true },
      demo: { type: "boolean" },
      help: { type: "boolean" },
      version: { type: "boolean" },
    },
  });
} catch (error) {
  die(`${error.message}\n\n${HELP}`);
}
const { values, positionals } = args;
const here = path.dirname(fileURLToPath(import.meta.url));
if (values.help) console.log(HELP), process.exit(0);
if (values.version) console.log(JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"))).version), process.exit(0);

// a folder that is itself called "mcp" still opens when it is given alone
const forAssistants = positionals[0] === "mcp" && positionals.length > 1;
const first = Number(values.port);
if (!Number.isInteger(first) || first < 0 || first > 65535) die("The port must be a number from 0 to 65535.");

let folder = path.resolve(positionals[forAssistants ? 1 : 0] ?? ".");
if (values.demo) {
  const demo = path.join(here, "..", "examples", "vault");
  if (!fs.existsSync(demo)) die("The example vault is missing from this install.");
  folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-")), "Demo vault");
  fs.cpSync(demo, folder, { recursive: true });
}
if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) die(`There is no folder at ${folder}`);

if (forAssistants) {
  const vault = createVault(folder, { keepTmp: true });
  serveAssistants({ vault, access: createAccess({ root: vault.root }) });
} else serve();

function serve() {
  const vault = createVault(folder);
  let server;
  const access = createAccess({ root: vault.root });
  const ai = createAI({ vault, access, emit: (event, data) => server.broadcast(event, data) });
  const tracker = createTracker({ vault, onChange: () => server.broadcast("state", {}) });
  const chats = createChats({ vault, onChange: () => server.broadcast("state", {}) });
  const seals = createSeals({ vault, onChange: () => server.broadcast("state", {}) });
  server = createApp({ vault, ai, access, tracker, chats, seals, port: first });
  process.on("exit", () => tracker.close());

  function listen(port) {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE" && port < first + 10 && port < 65535) return listen(port + 1);
      die(`Could not start on port ${port}: ${error.message}`);
    });
    server.listen(port, "127.0.0.1");
  }
  server.once("listening", () => {
    server.removeAllListeners("error");
    const url = `http://localhost:${server.address().port}`;
    console.log(`Nexus is showing ${folder}\n${url}`);
    vault.watch();
    tracker.start();
    chats.start();
    seals.start();
    const { on, supported } = tracker.state();
    if (on && supported) console.log("The activity log is on, so this computer is being recorded. Stop it in Nexus or in the menu bar.");
    if (!values.open) return;
    const [command, ...rest] =
      process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["cmd", "/c", "start", ""] : ["xdg-open"];
    spawn(command, [...rest, url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  });
  listen(first);

  // SIGHUP: a closed terminal would otherwise lose the unwritten lines
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      tracker.close();
      chats.close();
      seals.close();
      ai.cancel();
      vault.close();
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
  // The Mac app holds the other end of stdin, so its end means the app is gone, however it went.
  if (process.env.NEXUS_PARENT === "stdin") {
    const stop = () => process.emit("SIGTERM");
    process.stdin.on("end", stop).on("error", stop).resume();
  }
}

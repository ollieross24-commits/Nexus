// The activity log: settings, what may be recorded, and the writing. macOS only for now.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { fail } from "./vault.js";
import { LOG_FOLDER } from "./access.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const OSASCRIPT = ["/usr/bin/osascript", ["-l", "JavaScript"]];
const PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const MAX_LINE = 16384;
const SAMPLE = 5000;

const PRIVATE_TITLE = /private browsing|incognito|inprivate/i;
const SECRET_BUNDLE = /^(com\.1password\.|com\.agilebits\.|com\.bitwarden\.|com\.lastpass\.|com\.dashlane\.|org\.keepassxc\.|me\.proton\.pass|com\.apple\.keychainaccess$|com\.apple\.passwords$|org\.torproject\.)/i;
const SECRET_APP = /1password|bitwarden|lastpass|dashlane|keepass|proton ?pass|keychain access|^passwords$|^tor browser$/i;
// their web vaults show the same secrets as the apps
const SECRET_HOSTS = ["1password.com", "bitwarden.com", "lastpass.com", "dashlane.com", "pass.proton.me", "passwords.google.com"];
const SCRIPTED = /^(com\.apple\.safari|com\.google\.chrome|org\.chromium\.chromium|com\.microsoft\.edgemac|com\.brave\.browser|company\.thebrowser\.browser|com\.vivaldi\.vivaldi|com\.operasoftware\.opera)/i;
// says nothing about which of its windows are private, so its pages are a choice of their own
const SAFARI = /^com\.apple\.safari/i;
const FIREFOX = /^org\.mozilla\.(firefox|nightly)/i;
// no scripting and no dependable private marker: only their name is logged
const OTHER_BROWSERS = /^(com\.duckduckgo\.|com\.kagi\.|app\.zen-browser\.|io\.gitlab\.librewolf|net\.waterfox\.|net\.mullvad\.)/i;

// ---------- text

/** Card numbers and common key shapes never reach the disk. */
export function redact(text) {
  return String(text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[removed]")
    .replace(/^[\s\S]*-----END [A-Z ]*PRIVATE KEY-----/, "[removed]") // the top had scrolled away
    .replace(/\b(sk-[\w-]{16,}|[sr]k_live_\w{16,}|gh[pousr]_\w{16,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[a-z]-[\w-]{10,}|eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,})/g, "[removed]")
    .replace(/\d(?:[ -]?\d){12,}/g, cards);
}

const luhn = (digits) => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : Number(d)), 0) % 10 === 0;

// A run can hold a card and then its expiry or code, so every stretch of whole groups is tried.
function cards(run) {
  const parts = run.split(/([ -])/);
  for (let i = 0; i < parts.length; i += 2) {
    for (let j = parts.length - 1; j >= i; j -= 2) {
      const digits = parts.slice(i, j + 1).join("").replace(/\D/g, "");
      if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) {
        parts.splice(i, j - i + 1, "[removed]");
        break;
      }
    }
  }
  return parts.join("");
}

// control and invisible characters first, or they could split a key so that it is not recognised
const strip = (text) => String(text).replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\u2028\u2029]+/gu, " ");
const clean = (text, max) => redact(strip(text)).trim().slice(0, max);

/** Stops window titles and queries from forming links, images, HTML or autolinks. */
const md = (text) => text
  .replace(/[\\`[\]<>*]|&(?=#?\w+;)|@|:(?=\/\/)|(?<=mailto|xmpp):|(?<=\])\(/gi, "\\$&")
  .replace(/www(?=\.)/gi, "$&\\");

/** Addresses in text read from the screen lose their query and fragment, and the rest of the line, as the reading can put spaces in them. */
export const cutAddresses = (line) =>
  line.replace(/((?<![^\s?#])[^\s?#]*(?:\/|:\d)[^\s?#]*|(?<![\w.-])[\w-]+(?:\.[\w-]+)+(?=\s*\?\s*[\w.%-]+\s*=))\s*[?#](?=\S|\s*[\w.%-]+\s*=).*/u, "$1");

const parseUrl = (text) => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};
const hostOf = (url) => url?.hostname.toLowerCase().replace(/\.$/, "") ?? "";
const onHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/** http(s) only, without credentials, query or fragment. */
function shortUrl(url) {
  if (!url || !/^https?:$/.test(url.protocol)) return "";
  const out = redact(url.origin + url.pathname).slice(0, 500);
  return out.replace(/[[\]()<>`\\| ]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
}

const country = (name) => new RegExp(`^(www\\.|smile\\.)?${name}\\.(com|[a-z]{2}|com?\\.[a-z]{2})$`);
const ENGINES = [
  ["Google", (h) => country("google").test(h), /^\/search$/, "q"],
  ["Bing", (h) => onHost(h, "bing.com"), /\/search$/, "q"],
  ["DuckDuckGo", (h) => onHost(h, "duckduckgo.com"), /^\/(html\/?)?$/, "q"],
  ["Yahoo", (h) => onHost(h, "search.yahoo.com"), /^\/search/, "p"],
  ["Brave", (h) => h === "search.brave.com", /^\/search$/, "q"],
  ["Ecosia", (h) => onHost(h, "ecosia.org"), /^\/search$/, "q"],
  ["Startpage", (h) => onHost(h, "startpage.com"), /search/, "query", "q"],
  ["Kagi", (h) => onHost(h, "kagi.com"), /^\/search$/, "q"],
  ["YouTube", (h) => onHost(h, "youtube.com"), /^\/results$/, "search_query"],
  ["Amazon", (h) => country("amazon").test(h), /^\/s$/, "k"],
  ["GitHub", (h) => h === "github.com", /^\/search$/, "q"],
  ["Wikipedia", (h) => onHost(h, "wikipedia.org"), /./, "search"],
];
const TITLES = [
  ["Google", / - Google Search$/], ["DuckDuckGo", / at DuckDuckGo$/], ["Yahoo", / - Yahoo Search Results$/],
  ["Brave", / - Brave Search$/], ["Kagi", / - Kagi Search$/],
];

export function findSearch(url, title) {
  if (url) {
    for (const [engine, host, where, ...keys] of ENGINES) {
      if (!host(hostOf(url)) || !where.test(url.pathname)) continue;
      const query = keys.map((k) => url.searchParams.get(k)).find(Boolean);
      if (query) return { engine, query };
    }
  }
  const name = title.replace(/ [-\u2014\u2013] (Mozilla Firefox|Google Chrome|Microsoft Edge|Brave)$/, "");
  for (const [engine, end] of TITLES) {
    const match = end.exec(name);
    if (match?.index) return { engine, query: name.slice(0, match.index) };
  }
  return null;
}

function ignored(list, app, title, host) {
  return list.some((entry) => {
    const word = entry.toLowerCase();
    if (!word.includes(".")) return app.toLowerCase().includes(word) || title.toLowerCase().includes(word);
    // never a substring: bank.com must not catch notbank.com
    const domain = word.replace(/^[a-z]+:\/\//, "").split("/")[0].replace(/^www\./, "");
    return app.toLowerCase() === word || (host && onHost(host, domain));
  });
}

// ---------- what may be recorded

/** null when nothing about this sample may be recorded. */
function judge(sample, { ignore, safariPages }) {
  if (typeof sample.app !== "string" || sample.locked || sample.private || Number(sample.idle) > 120) return null;
  const bundle = typeof sample.bundle === "string" ? sample.bundle : "";
  const name = strip(sample.app).trim().slice(0, 100);
  const raw = typeof sample.title === "string" ? strip(sample.title).slice(0, 2000).replace(/^\(\d+\+?\)\s+/, "") : "";
  const url = typeof sample.url === "string" && sample.url.length <= MAX_LINE ? parseUrl(sample.url) : null;
  const host = hostOf(url);
  if (!name || SECRET_BUNDLE.test(bundle) || SECRET_APP.test(name) || PRIVATE_TITLE.test(raw)) return null;
  if (SECRET_HOSTS.some((h) => onHost(host, h)) || ignored(ignore, name, raw, host)) return null;
  const firefox = FIREFOX.test(bundle);
  const scripted = SCRIPTED.test(bundle);
  // a browser whose privacy cannot be checked gives away its name and nothing else
  const known = scripted ? !!url && (safariPages || !SAFARI.test(bundle)) : firefox ? !!raw : !OTHER_BROWSERS.test(bundle);
  const app = clean(name, 100);
  const title = known ? clean(raw, 300) : "";
  const link = known && scripted ? shortUrl(url) : "";
  const windowId = Number.isInteger(sample.windowId) && sample.windowId > 0 ? sample.windowId : 0;
  return {
    app, title, url: link, host, bundle, windowId,
    key: JSON.stringify([app, title, link]),
    search: known ? findSearch(scripted ? url : null, scripted || firefox ? raw : "") : null,
    // Firefox gives no address, so an ignored site could not be told apart
    readable: known && !firefox,
  };
}

// ---------- the Mac side

const spawnOsascript = () => spawn(OSASCRIPT[0], [...OSASCRIPT[1], path.join(here, "mac", "watch.jxa")], { stdio: ["ignore", "pipe", "ignore"] });

function readWithVision(windowId, signal) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-screen-")); // mode 0700
    const remove = () => fs.rmSync(dir, { recursive: true, force: true });
    const args = [...OSASCRIPT[1], path.join(here, "mac", "screen-text.jxa"), String(windowId), dir];
    const child = execFile(OSASCRIPT[0], args, { timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      remove();
      try {
        if (error) throw error;
        resolve(String(JSON.parse(stdout).text));
      } catch (problem) {
        reject(problem);
      }
    });
    // synchronous, so that a picture does not outlive Nexus when it closes mid-read
    signal.addEventListener("abort", () => {
      child.kill("SIGKILL");
      remove();
    });
  });
}

/** Pictures left behind when Nexus was killed outright. */
function sweep() {
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith("nexus-screen-")) continue;
    try {
      const dir = path.join(os.tmpdir(), name);
      if (Date.now() - fs.statSync(dir).mtimeMs > 60_000) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // another user's folder
    }
  }
}

// ---------- the tracker

const two = (n) => String(n).padStart(2, "0");
const dayOf = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const clock = (t) => `${two(new Date(t).getHours())}:${two(new Date(t).getMinutes())}`;
const fileOf = (day, screen) => `${LOG_FOLDER}/${screen ? "Screen text/" : ""}${day}.md`;
const headerOf = (day, screen) => `---\ntitle: ${screen ? "Screen text" : "Activity"} ${day}\ntags: [activity]\nimportance: 0\n---\n`;

export function createTracker({
  vault, onChange = () => {}, platform = process.platform,
  configDir = process.env.NEXUS_CONFIG_DIR ?? path.join(os.homedir(), ".nexus"),
  spawnWatch = spawnOsascript, readScreen = readWithVision, now = Date.now,
}) {
  const supported = platform === "darwin";
  const file = path.join(configDir, "tracker.json");
  const readAll = () => {
    try {
      const all = JSON.parse(fs.readFileSync(file, "utf8"));
      return all && typeof all === "object" && !Array.isArray(all) ? all : {};
    } catch {
      return {};
    }
  };
  const saved = readAll()[vault.root];
  let settings = {
    on: saved?.on === true,
    screenText: saved?.screenText === true,
    safariPages: saved?.safariPages === true,
    ignore: Array.isArray(saved?.ignore) ? saved.ignore.filter((e) => typeof e === "string" && e) : [],
  };

  let child = null, retry = null, restarts = 0, spawnedAt = 0, closed = false;
  let permission = null, error = null;
  let segment = null, latest = null, buffer = [], flushedAt = now();
  let reading = null, pending = null, readAt = -Infinity;
  let seen = { day: "", lines: new Set() };
  const searches = new Map();

  function setError(next) {
    if (next === error) return;
    error = next;
    onChange();
  }

  function save() {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(6).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ ...readAll(), [vault.root]: settings }, null, 2), { flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  // ---------- writing

  function flush() {
    flushedAt = now();
    if (!buffer.length) return;
    const groups = Map.groupBy(buffer, (e) => fileOf(e.day, e.screen));
    for (const [rel, entries] of groups) {
      const { day, screen } = entries[0];
      let last = -1;
      try {
        // headings only ever move forward, so none repeats after a restart or a clock change
        if (!screen) last = Number(fs.readFileSync(path.join(vault.root, rel), "utf8").match(/^## \d\d(?=:00$)/gm)?.at(-1).slice(3) ?? -1);
      } catch {
        // no file yet
      }
      let text = "";
      for (const entry of entries) {
        const hour = new Date(entry.at).getHours();
        if (!screen && hour > last) text += `\n## ${two((last = hour))}:00\n\n`;
        text += entry.text;
      }
      try {
        vault.appendLog(rel, headerOf(day, screen), text);
        buffer = buffer.filter((e) => !entries.includes(e));
        setError(null);
      } catch {
        buffer = buffer.slice(-1000); // kept for the next try
        setError("Nexus could not write the activity log. Check that the disk has space and the folder is still there.");
      }
    }
  }

  const add = (at, what, text, screen = false) =>
    buffer.push({ day: dayOf(at), at, screen, text, app: what.app, title: what.title, host: what.host, query: what.query ?? "" });

  function endSegment(at) {
    if (!segment) return;
    const { start, what } = segment;
    segment = null;
    const minutes = Math.round((at - start) / 60_000);
    const parts = [`- ${clock(start)} **${md(what.app)}**`, md(what.title), what.url && `<${what.url}>`, minutes >= 1 && `(${minutes} min)`];
    add(start, what, `${parts.filter(Boolean).join(" ")}\n`);
  }

  // a segment cannot have lasted past the sample that should have followed its last one
  const endOf = (at) => Math.min(at, segment.last + SAMPLE);

  function track(what, at) {
    if (segment && dayOf(at) !== dayOf(segment.start)) {
      const midnight = new Date(at).setHours(0, 0, 0, 0);
      const running = at - segment.last <= SAMPLE * 3 && what?.key === segment.what.key;
      endSegment(Math.min(midnight, segment.last + SAMPLE));
      if (running) segment = { start: midnight, last: at, what };
    }
    if (segment && (what?.key !== segment.what.key || at - segment.last > SAMPLE * 3)) endSegment(endOf(at));
    if (!what) return;
    if (segment) segment.last = at;
    else segment = { start: at, last: at, what };
  }

  function noteSearch(what, at) {
    const query = what.search && clean(what.search.query, 200);
    if (!query || ignored(settings.ignore, "", query, "")) return void searches.delete(what.bundle);
    const key = `${what.search.engine}\n${query}`;
    if (searches.get(what.bundle) === key) return;
    searches.set(what.bundle, key);
    add(at, { ...what, query }, `- ${clock(at)} Searched ${what.search.engine} for "${md(query)}"\n`);
  }

  // ---------- screen text

  function dropScreen() {
    reading?.abort();
    reading = pending = null;
  }

  async function startRead(what) {
    const mine = new AbortController();
    reading = mine;
    readAt = now();
    let text = null;
    try {
      text = await readScreen(what.windowId, mine.signal);
    } catch {
      // the window closed, or it took too long
    }
    if (reading !== mine) return;
    reading = null;
    // held until the next sample shows the same window: the tab may have changed under the camera
    if (text) pending = { text: String(text), id: `${what.windowId}${what.key}` };
  }

  function keepScreen(at) {
    if (!pending) return;
    const { text, id } = pending;
    pending = null;
    if (!latest || `${latest.windowId}${latest.key}` !== id) return;
    const day = dayOf(at);
    if (seen.day !== day) seen = { day, lines: new Set() };
    const lines = [];
    // redact the whole text, as a key block covers many lines
    for (const line of redact(text.replace(/\p{Cf}/gu, "")).split(/\r\n|[\r\n\u2028\u2029]/)) {
      const tidy = cutAddresses(strip(line).trim().slice(0, 500)).trim();
      if (tidy.length < 3 || seen.lines.has(tidy)) continue;
      seen.lines.add(tidy);
      if (seen.lines.size > 20_000) seen.lines.delete(seen.lines.values().next().value);
      lines.push(tidy);
      if (lines.length === 500) break;
    }
    if (!lines.length) return;
    const longest = Math.max(2, ...lines.join("\n").match(/`+/g)?.map((run) => run.length) ?? []);
    const fence = "`".repeat(longest + 1);
    const name = [latest.app, latest.title].filter(Boolean).map(md).join(", ");
    add(at, latest, `\n### ${clock(at)} ${name}\n\n${fence}text\n${lines.join("\n")}\n${fence}\n`, true);
  }

  // ---------- the watcher

  function receive(line) {
    let sample;
    try {
      sample = JSON.parse(line);
    } catch {
      return;
    }
    if (!sample || typeof sample !== "object") return;
    if (sample.command === "stop") {
      try {
        set({ on: false });
      } catch (problem) {
        setError(problem.message);
      }
      return;
    }
    if (typeof sample.app !== "string") return;
    const at = now();
    if (typeof sample.permission === "boolean" && sample.permission !== permission) {
      permission = sample.permission;
      onChange();
    }
    latest = judge(sample, settings);
    keepScreen(at);
    track(latest, at);
    if (latest) {
      noteSearch(latest, at);
      if (settings.screenText && permission === true && latest.readable && latest.windowId && !reading && at - readAt >= 30_000) startRead(latest);
    }
    if (at - flushedAt >= 60_000) flush();
  }

  function launch() {
    if (closed || child || !supported || !settings.on) return;
    let mine, rest = "", skipping = false;
    const died = () => {
      if (child !== mine) return;
      child = null;
      mine.kill?.("SIGKILL");
      halt();
      if (now() - spawnedAt > 60_000) restarts = 0;
      if (restarts >= 3) return setError("The activity recorder keeps stopping, so nothing is being recorded. Turn it off and on to try again.");
      retry = setTimeout(launch, 1000 * 2 ** restarts++);
      retry.unref?.();
    };
    spawnedAt = now();
    try {
      mine = spawnWatch();
    } catch {
      mine = { kill() {} };
      child = mine;
      return died();
    }
    child = mine;
    mine.on("error", died);
    mine.on("exit", died);
    mine.stdout.setEncoding?.("utf8");
    mine.stdout.on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        if (child !== mine) return;
        if (!skipping && line.length <= MAX_LINE) receive(line);
        skipping = false;
      }
      if (rest.length > MAX_LINE) {
        rest = "";
        skipping = true;
      }
    });
  }

  /** Writes what was recorded and forgets everything that was only being watched. */
  function halt() {
    if (segment) endSegment(endOf(now()));
    latest = null;
    dropScreen();
    searches.clear();
    flush();
  }

  function stop() {
    clearTimeout(retry);
    const old = child;
    child = null;
    old?.kill("SIGKILL");
    halt();
  }

  // ---------- the interface

  function state() {
    const today = fileOf(dayOf(now()), false);
    return {
      supported, ...settings, ignore: [...settings.ignore], permission, error, folder: LOG_FOLDER,
      today: fs.existsSync(path.join(vault.root, today)) ? today : null,
    };
  }

  function set(changes) {
    const bad = () => fail(400, "Those activity log settings are not valid.");
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw bad();
    const next = { ...settings };
    for (const key of ["on", "screenText", "safariPages"]) {
      if (changes[key] === undefined) continue;
      if (typeof changes[key] !== "boolean") throw bad();
      next[key] = changes[key];
    }
    if (changes.ignore !== undefined) {
      const list = changes.ignore;
      if (!Array.isArray(list) || list.length > 200 || list.some((e) => typeof e !== "string")) throw bad();
      next.ignore = list.map((e) => e.trim()).filter(Boolean);
      if (next.ignore.some((e) => e.length > 100)) throw bad();
    }
    if (changes.on === true && !supported) throw fail(422, "The activity log works only on macOS for now.");

    const before = settings;
    settings = next;
    if (!next.screenText || changes.ignore !== undefined || changes.safariPages === false) dropScreen();
    // what was just ignored may still be waiting to be written
    buffer = buffer.filter((e) => !ignored(next.ignore, e.app, e.title, e.host) && !(e.query && ignored(next.ignore, "", e.query, "")));
    if (segment && ignored(next.ignore, segment.what.app, segment.what.title, segment.what.host)) segment = null;
    if (!next.on) stop();
    try {
      save();
    } catch {
      if (next.on) settings = before;
      else fs.rmSync(file, { force: true }); // unreadable means off: better than resuming next time
      throw fail(500, "Nexus could not save the activity log settings.");
    }
    if (next.on && changes.on) {
      if (!before.on || error) {
        restarts = 0;
        error = null;
      }
      launch();
    }
    onChange();
    return state();
  }

  return {
    state,
    set,
    openSettings() {
      if (!supported) throw fail(422, "The activity log works only on macOS for now.");
      spawn("/usr/bin/open", [PANE], { stdio: "ignore" }).on("error", () => {});
    },
    clear() {
      buffer = [];
      segment = null;
      dropScreen();
      searches.clear();
      seen = { day: "", lines: new Set() };
      vault.erase(LOG_FOLDER);
    },
    start() {
      if (supported) sweep();
      launch();
    },
    close() {
      if (closed) return;
      closed = true;
      stop();
    },
  };
}

// Raw file or link to something a model can read.
import fs from "node:fs";
import path from "node:path";

const MAX_CHARS = 600_000;
const MAX_FETCH = 5 * 1024 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_PDF = 30 * 1024 * 1024;

const stop = (message) => new Error(message);

function imageType(buffer) {
  const head = buffer.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return null;
}

function image(buffer, title) {
  if (buffer.length > MAX_IMAGE) throw stop("That image is over 5 MB. Shrink it and try again.");
  const mediaType = imageType(buffer);
  if (!mediaType) throw stop("That file is not a PNG, JPEG, GIF or WebP image.");
  return { text: "", title, images: [{ mediaType, data: buffer.toString("base64") }] };
}

async function pdf(buffer, title) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let text, totalPages;
  try {
    // pdf.js takes ownership of the bytes, so hand it a copy
    const doc = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
    ({ text, totalPages } = await extractText(doc, { mergePages: true }));
  } catch {
    throw stop("That PDF could not be read. It may be damaged or password protected.");
  }
  if (text.replace(/\s/g, "").length >= 40 * Math.min(totalPages, 5)) return { text, title };
  if (buffer.length > MAX_PDF) throw stop("That PDF is a scan over 30 MB, which is too large to read. Split it first.");
  return { text: "", title, pdf: buffer.toString("base64") };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", euro: "\u20ac", pound: "\u00a3", deg: "\u00b0", times: "\u00d7" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, code) => {
    if (code[0] !== "#") return ENTITIES[code] ?? all;
    const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });

export function htmlToText(html) {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|nav|footer|noscript|template|svg|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/<a\b[^>]*?\shref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) =>
      /^(#|javascript:)/i.test(href) ? label : `${label} (${href})`)
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${"#".repeat(level)} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|section|article|main|header|aside|ul|ol|table|tr|blockquote|pre|br|hr|h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<\/?[a-z!][^>]*>/gi, "");
  return { title, text: decode(text).replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function plainText(buffer) {
  if (!buffer.includes(0)) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {}
  }
  throw stop("Nexus cannot read that kind of file yet. It stays in your raw folder.");
}

async function fetchLink(url, signal) {
  const httpOnly = (value) => {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw stop("That link is not a valid address.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw stop("Only http and https links can be read.");
    return parsed;
  };
  let target = httpOnly(url);
  const timeout = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    // Follow redirects by hand so every hop is checked.
    for (let hop = 0; hop < 8; hop++) {
      const res = await fetch(target, { signal: combined, redirect: "manual", headers: { "user-agent": "Nexus", accept: "text/html,application/pdf,image/*,text/*" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel();
        target = httpOnly(new URL(res.headers.get("location"), target).href);
        continue;
      }
      if (!res.ok) throw stop(`The link answered with error ${res.status}.`);
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > MAX_FETCH) throw stop("That page is over 5 MB, which is too large to read.");
        chunks.push(chunk);
      }
      return { buffer: Buffer.concat(chunks), type: res.headers.get("content-type") ?? "", url: target.href };
    }
    throw stop("That link redirects too many times.");
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw stop("The link took longer than 20 seconds to answer.");
    if (error.name === "TypeError") throw stop("The link could not be reached.");
    throw error;
  }
}

async function fromLink(url, signal) {
  const res = await fetchLink(url, signal);
  const type = res.type.split(";")[0].trim().toLowerCase();
  const title = decodeURIComponent(new URL(res.url).pathname.split("/").pop() || new URL(res.url).hostname);
  if (type === "application/pdf") return pdf(res.buffer, title);
  if (type.startsWith("image/")) return image(res.buffer, title);
  if (!/^(text\/|application\/(json|xml|xhtml)|$)/.test(type)) throw stop(`That link is a ${type} file, which Nexus cannot read.`);
  let body;
  try {
    body = new TextDecoder(/charset=["']?([\w-]+)/i.exec(res.type)?.[1] ?? "utf-8").decode(res.buffer);
  } catch {
    body = res.buffer.toString("utf8");
  }
  const page = type.includes("html") || /^\s*<(!doctype html|html)/i.test(body) ? htmlToText(body) : { title, text: body };
  return { title: page.title || title, text: page.text };
}

async function read({ path: file, kind, url, signal }) {
  if (kind === "link") {
    const out = await fromLink(url, signal);
    return { ...out, text: out.text && `Source: ${url}\n\n${out.text}` , url };
  }
  const name = path.basename(file);
  const title = name.slice(0, name.length - path.extname(name).length);
  if (fs.statSync(file).size > 100 * 1024 * 1024) throw stop("That file is over 100 MB, which is too large to read.");
  const buffer = fs.readFileSync(file);
  if (kind === "pdf") return pdf(buffer, title);
  if (kind === "image") return image(buffer, title);
  if (/\.docx$/i.test(name)) {
    const { default: mammoth } = await import("mammoth");
    try {
      return { title, text: (await mammoth.extractRawText({ buffer })).value };
    } catch {
      throw stop("That Word file could not be read. It may be damaged.");
    }
  }
  if (/\.html?$/i.test(name)) {
    const page = htmlToText(plainText(buffer));
    return { title: page.title || title, text: page.text };
  }
  return { title, text: plainText(buffer) };
}

export async function extract(input) {
  const out = await read(input);
  if (out.text.length > MAX_CHARS) {
    throw stop(`That is ${out.text.length.toLocaleString("en-US")} characters, over the limit of 600,000. Split it into smaller files.`);
  }
  if (!out.text.trim() && !out.images && !out.pdf) throw stop("There is no readable text in that file.");
  return out;
}

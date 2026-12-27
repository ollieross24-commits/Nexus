// Text-only helpers for notes: frontmatter and links.
import { Document, parseDocument, isMap } from "yaml";

const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;

export function parseNote(text) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const rest = text.slice(bom.length);
  const eol = rest.includes("\r\n") ? "\r\n" : "\n";
  const match = FRONTMATTER.exec(rest);
  const plain = { bom, eol, doc: null, meta: {}, body: rest, malformed: false };
  if (!match) return plain;
  try {
    const doc = parseDocument(match[1] ?? "");
    if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return { ...plain, malformed: true };
    return { ...plain, doc, meta: doc.toJS() ?? {}, body: rest.slice(match[0].length) };
  } catch {
    return { ...plain, malformed: true };
  }
}

/** Returns the new file text. null or undefined removes a key; `body` replaces the body. */
export function editNote(text, changes, body) {
  const note = parseNote(text);
  const entries = Object.entries(changes);
  if (entries.length && note.malformed) {
    throw Object.assign(new Error("This note's frontmatter cannot be read, so its details were left alone. Fix the block at the top of the file first."), { status: 422 });
  }
  const content = body === undefined ? note.body : body.replace(/\r?\n/g, note.eol);
  let head = text.slice(note.bom.length, text.length - note.body.length);
  if (entries.length) {
    const doc = note.doc ?? new Document({});
    if (!doc.contents) doc.contents = doc.createNode({});
    for (const [key, value] of entries) {
      if (value == null) doc.delete(key);
      else doc.set(key, key === "tags" ? doc.createNode(value, { flow: true }) : value);
    }
    const empty = !doc.contents.items.length && !doc.comment && !doc.commentBefore && !doc.contents.commentBefore;
    head = empty ? "" : `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}---\n`.replace(/\n/g, note.eol);
  }
  if (head && !head.endsWith("\n") && content) head += note.eol;
  return note.bom + head + content;
}

// Same length as the input, with code blanked, so match indexes stay valid.
function maskCode(text) {
  const blank = (s) => s.replace(/[^\r\n]/g, " ");
  let fence = null;
  return text
    .split("\n")
    .map((line) => {
      const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
        return blank(line);
      }
      if (mark) {
        fence = mark;
        return blank(line);
      }
      return line.replace(/(`+)(?:(?!\1).)+?\1/g, blank);
    })
    .join("\n");
}

const WIKI = /\[\[([^\[\]|#\n]+)((?:#[^\[\]|\n]*)?(?:\|[^\[\]\n]*)?)\]\]/g;
const MDLINK = /(\[(?:[^\[\]\n]|\[[^\[\]\n]*\])*\]\(\s*)(<[^>\n]+>|[^()\s]+(?:\([^()\s]*\)[^()\s]*)*)/g;

/** [{ type, target, start, end }] where text.slice(start, end) is the part a rename replaces. */
export function findLinks(text) {
  const masked = maskCode(text);
  const links = [];
  for (const m of masked.matchAll(WIKI)) {
    const raw = text.substr(m.index + 2, m[1].length).replace(/\\$/, ""); // `\|` inside tables
    const target = raw.trim();
    if (!target) continue;
    const start = m.index + 2 + raw.indexOf(target);
    links.push({ type: "wiki", target, start, end: start + target.length });
  }
  for (const m of masked.matchAll(MDLINK)) {
    let start = m.index + m[1].length;
    let url = text.substr(start, m[2].length);
    if (url.startsWith("<")) {
      url = url.slice(1, -1);
      start++;
    }
    const path = url.split("#")[0];
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || !/\.md$/i.test(path)) continue;
    let target = path;
    try {
      target = decodeURIComponent(path);
    } catch {}
    links.push({ type: "md", target, start, end: start + path.length, angled: text[start - 1] === "<" });
  }
  return links.sort((a, b) => a.start - b.start);
}

export const countWords = (body) => body.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

export const excerptOf = (body) =>
  body
    .slice(0, 1500)
    .replace(/^(```|~~~).*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

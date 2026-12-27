// Note body to safe DOM: marked, then DOMPurify, then link and image rewriting on the inert result.
import { marked } from "marked";
import DOMPurify from "dompurify";
import { store, emit, rawUrl, topFolder } from "./core.js";
import { h } from "./ui.js";

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

marked.use({
  gfm: true,
  extensions: [{
    name: "wikilink",
    level: "inline",
    start: (src) => src.match(/!?\[\[/)?.index,
    tokenizer(src) {
      const m = /^(!?)\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/.exec(src);
      if (m) return { type: "wikilink", raw: m[0], embed: !!m[1], target: m[2].trim(), text: (m[3] || m[2]).trim() };
    },
    renderer: (t) => t.embed && /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(t.target)
      ? `<img src="${esc(encodeURI(t.target))}" alt="${esc(t.text)}">`
      : `<a data-wiki="${esc(t.target)}">${esc(t.text)}</a>`,
  }],
});

export function resolveNote(target) {
  const want = target.split("#")[0].trim().replace(/\.md$/i, "").toLowerCase();
  if (!want) return null;
  const bare = (p) => p.slice(0, -3).toLowerCase();
  const notes = store.state.notes;
  return notes.find((n) => bare(n.path) === want)
    || notes.find((n) => bare(n.path).split("/").pop() === want)
    || notes.find((n) => n.title.toLowerCase() === want) || null;
}

function join(folder, rel) {
  const out = rel.startsWith("/") || !folder ? [] : folder.split("/");
  for (const part of rel.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}
const decode = (s) => { try { return decodeURI(s); } catch { return s; } };
const external = (a, href) => { a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; };

export function renderMarkdown(note) {
  const frag = DOMPurify.sanitize(marked.parse(note.body || ""), {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ["style", "form", "button", "textarea", "select", "audio", "video", "source", "picture"],
    FORBID_ATTR: ["style", "id", "name", "srcset", "background", "poster"],
  });
  for (const input of frag.querySelectorAll("input")) {
    if (input.type !== "checkbox") input.remove();
    else { input.disabled = true; input.setAttribute("aria-label", "Task"); }
  }
  for (const img of frag.querySelectorAll("img")) {
    const src = img.getAttribute("src") || "";
    const alt = img.alt || "image";
    if (/^(https?:)?\/\//i.test(src)) {
      const a = h("a", {}, `Remote image: ${alt}`);
      external(a, src);
      img.replaceWith(a);
      continue;
    }
    // Obsidian style: a path may be relative to the note or to the vault root.
    const rel = decode(src);
    const path = rel.startsWith("raw/") ? rel : join(note.folder, rel);
    if (/^[a-z]+:/i.test(src) || !path.startsWith("raw/")) img.replaceWith(h("span.muted", {}, `Image not shown: ${alt}`));
    else { img.src = rawUrl(path); img.loading = "lazy"; }
  }
  for (const a of frag.querySelectorAll("a")) {
    const href = a.getAttribute("href") || "";
    let wiki = a.dataset.wiki;
    if (wiki === undefined && !/^[a-z]+:|^\/\/|^#/i.test(href)) {
      const rel = decode(href.split("#")[0]);
      const path = join(note.folder, rel);
      if (/\.md$/i.test(rel)) wiki = store.byPath.has(path) ? path : rel;
      else if (path.startsWith("raw/")) external(a, rawUrl(path));
      else a.removeAttribute("href");
    } else if (wiki === undefined) {
      if (href.startsWith("#")) a.removeAttribute("href");
      else external(a, href);
    }
    if (wiki === undefined) continue;
    const found = resolveNote(wiki);
    a.className = "wiki" + (found ? "" : " missing");
    a.href = found ? "#note=" + encodeURIComponent(found.path) : "#";
    if (!found) a.title = `Create ${wiki}`;
    a.addEventListener("click", (e) => {
      e.preventDefault();
      if (found) emit("open", found.path);
      else emit("create", { title: wiki.split("#")[0].split("/").pop(), folder: wiki.includes("/") ? wiki.slice(0, wiki.lastIndexOf("/")) : note.folder });
    });
  }
  for (const table of frag.querySelectorAll("table")) {
    const wrap = h("div.scroll", { tabIndex: 0 });
    table.replaceWith(wrap);
    wrap.append(table);
  }
  return frag;
}

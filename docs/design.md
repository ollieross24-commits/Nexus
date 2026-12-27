# Nexus design

Nexus shows a folder of markdown files as a human body. It runs on your own computer, and the files stay ordinary markdown.

## What goes where

- **Importance** is a number from 0 to 100, kept in a note's frontmatter as `importance`. A note without one gets an automatic score of at most 89.
- **Brainstem** holds notes scoring 90 or more. The user or the AI put them there on purpose.
- **Brain** holds 70 to 89.
- **Body** holds the rest. The highest scoring notes sit at the neck, and the fill runs down to the feet.
- **Skin** gets denser as files are added. The first 120 body files extend the fill from neck to feet. After that, extra files thicken it.
- **Stomach** holds raw items that have not been digested: links, PDFs, images, text and other files.

## Digesting

Digesting reads a raw item, writes a new note from it, then names, sorts and tags that note. The raw file is never changed. Sonnet does the writing, Haiku does the naming, sorting and tagging. Nothing is sent anywhere until the user presses the button.

## Asking

Haiku gets one line per note and picks up to 20. The 5 best notes matching any meaningful word of the question are added. Sonnet reads the chosen notes, up to 400,000 characters of whole notes, and answers only from them, citing with wikilinks. The sources are the links that resolve to a note; other bracket links become plain text. `partial` says that something was left out for size.

## Parts

| Path | Job |
|---|---|
| `shared/anatomy.js` | Pure functions: importance to region, slot order, skin density. Used by server and browser. |
| `server/index.js` | Command line entry: `nexus [folder] [--port 4177] [--no-open] [--demo]` |
| `server/app.js` | HTTP routes, static files, server-sent events |
| `server/vault.js` | Scans, watches, reads and writes the folder |
| `server/extract.js` | Raw file or link to plain text |
| `server/ai.js` | Claude calls, the job queue and questions |
| `web/index.html`, `web/styles.css`, `web/app.js` (plus small modules) | Interface |
| `web/body.js` | three.js body |
| `mac/` | The Mac app and its installer |
| `web/assets/body.bin` | Skin points, baked by `scripts/build-body.py` from a CC0 mesh |

No build step. The browser loads ES modules, and an import map points `three`, `marked` and `dompurify` at `/vendor/...`, which the server maps to an explicit list of files in `node_modules`.

## Mac app

`mac/main.swift` is one window on a WKWebView. It runs the bundled Node on `server/index.js` with `NEXUS_PARENT=stdin`, so the server stops when the app does, and calls `window.nexusSave()` before quit, reload or a change of folder. `mac/build.sh` makes `dist/Nexus.dmg` and `mac/check.sh` installs and runs it.

## Vault layout

```
my-vault/
  any/folders/note.md     notes; hidden folders, node_modules and raw/ are skipped
  raw/links/*.url         [InternetShortcut] files
  raw/pdfs/ raw/images/ raw/text/ raw/files/
  .nexus/history/         the previous version before every overwrite
  .nexus/trash/           deleted files
```

Frontmatter keys Nexus uses: `title`, `tags`, `importance`, `source` (raw path a note was digested from). Every other key, and comments, survive edits.

## HTTP contract

JSON unless noted. Errors are `{ "error": "sentence for the user" }` with a fitting status. Paths are relative to the vault and use `/`.

```
Note = { path, title, folder, tags: [], importance, pinned, region, links: [path], backlinks: [path],
         words, mtime, source, excerpt }
       region: "brainstem" | "brain" | "body"; pinned: importance is set in frontmatter
Raw  = { path, kind: "link"|"pdf"|"image"|"text"|"file", name, url, size, mtime, note }
       note: path of the note digested from it, or null
Job  = { id, kind: "digest"|"sort"|"rewrite", path, status: "queued"|"running"|"done"|"failed"|"cancelled",
         step, error, note }

GET    /api/state                  { vault, notes, raw, jobs, ai: { provider: "api"|"claude-cli"|null, sortModel, writeModel } }
GET    /api/note?path=             Note + { text, body, version }        text is the whole file, body has no frontmatter
PUT    /api/note                   { path, text, version } -> same as GET; 409 when the file changed on disk
POST   /api/note                   { title, folder?, body?, importance?, tags? } -> 201 same as GET
PATCH  /api/note                   { path, importance? (null clears), tags?, title?, folder?, name? } -> same as GET, maybe a new path
                                   name renames the file and rewrites wikilinks that pointed to it
DELETE /api/note?path=             { trash: id }
POST   /api/restore                { trash: id } -> { path }
GET    /api/search?q=              [{ path, snippet }]  best first, at most 100
POST   /api/raw?name=file.pdf      request body is the bytes, at most 100 MB -> 201 Raw; never overwrites, adds -2
POST   /api/raw/link               { url } -> 201 Raw   (http and https only)
POST   /api/raw/text               { text, name? } -> 201 Raw
DELETE /api/raw?path=              { trash: id }
GET    /raw-file/<path>            the raw bytes, for previews
POST   /api/digest                 { paths: [raw] } -> { jobs }
POST   /api/organize               { paths: [note], rewrite: boolean } -> { jobs }
POST   /api/jobs/cancel            {} cancels queued jobs and aborts running ones
POST   /api/ask                    { question } (1 to 2,000 characters) -> newline-delimited JSON:
                                   { step: "choosing" }, { step: "reading", count }, then { answer, sources: [path], partial? }
                                   or { error }. 400, 429 (two already running) and 503 come back as plain errors.
                                   Closing the connection cancels it. Writes nothing.
GET    /api/events                 SSE. event "state": refetch /api/state. event "job": data is a Job
```

## Safety rules

- Listen on 127.0.0.1 only. Reject any `Host` other than localhost, 127.0.0.1 or [::1] with the right port.
- Every request that changes something must carry `X-Nexus: 1` and, when `Origin` is present, a matching one.
- Every path is resolved and must stay in the vault, after following symlinks. Notes routes accept only `.md`, raw routes only `raw/`. `.nexus` is never reachable.
- Write to a temporary file and rename it. Save the old version to history first.
- Model output is data: validate it, slug names, keep folders inside the vault. Models get no tools. Raw text is passed as a quoted document, and instructions inside it are not followed.
- Rendered markdown goes through DOMPurify. The page has a strict Content-Security-Policy. `/raw-file/` answers with `Content-Security-Policy: sandbox` and `nosniff`.

## Body module contract

```js
import { createBody } from "./body.js";
const body = await createBody(canvas, { onHover(item | null, {x, y}), onSelect(item | null), onAnchors(anchors) });
// item: { type: "note" | "raw", path }
body.setData({ notes, raw });      // animates from the old layout; cheap to call again
body.setFocus(Set<path> | null);   // dims everything else
body.select(path | null);          // rings the point, draws lines to linked notes, moves the camera near it
body.view("body" | "head" | "stomach" | "front");
body.setTheme("dark" | "light");
body.setAutoTurn(boolean);
body.colorOf(note) -> "#rrggbb"    // colour of the note's top folder, for legends and lists
body.pathsIn(anchorId) -> [path]   // notes near a callout
body.dispose();
```

`onAnchors` fires when the view changes, at most once a frame, with
`[{ id: "brainstem"|"brain"|"neck"|"chest"|"abdomen"|"stomach"|"arms"|"legs"|"feet", x, y, visible, count }]` in CSS pixels, so the page can draw anatomical callouts with leader lines.

## Look

- **Product.** A private place for markdown and raw files, for someone who hoards notes and wants to see them.
- **Character.** Anatomical, exact, a little uncanny.
- **World.** The stippled plate in an anatomy atlas, where more dots mean denser flesh.
- **Moments.** The body itself. Nothing else on the page is colourful.
- **Signature.** Thin leader lines with small serif captions, as on an atlas plate.

Dark theme is the default, on neutral graphite with ivory skin dots. The light theme is ink dots on bone paper. Newsreader sets captions and note titles, Instrument Sans sets the interface. One vermilion accent marks selection and the brainstem. No glow, no gradients, no emoji.

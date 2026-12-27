# Nexus design

Nexus shows a folder of markdown files as a human body. It runs on your own computer, and the files stay ordinary markdown.

## What goes where

Every dot on screen is exactly one file. Skin, brain, brainstem and stomach are drawn as faint contour surfaces, never as dots.

- **Importance** is a number from 0 to 100, kept in a note's frontmatter as `importance`. A note without one gets an automatic score of at most 89, so a hand-set 100 outranks every automatic one.
- **Rank** orders all notes by importance, highest first, ties by path. The rank alone decides the place.
- **Brain** holds the top ranks: 40 notes, or 12% of all if that is more.
- **Brainstem** holds the next 12, or 4% if that is more. So the first 52 notes stay inside the head.
- **Body** holds all others, in passes from the crown to the feet. Pass 1 has 96 places spread evenly over the skin area from top to bottom, and each later pass has twice as many as the one before. A growing vault first reaches the feet, then gets denser, again from the head down. Adding a less important note moves nobody while the room sizes stay the same.
- **Stomach** holds raw items that have not been digested: links, PDFs, images, text and other files. They are ring dots.

## Digesting

Digesting reads a raw item, writes a new note from it, then names, sorts and tags that note. The raw file is never changed. Sonnet does the writing, Haiku does the naming, sorting and tagging. Nothing is sent anywhere until the user presses the button.

## Asking

Haiku gets one line per note and picks up to 20. The 5 best notes matching any meaningful word of the question are added. Sonnet reads the chosen notes, up to 400,000 characters of whole notes, and answers only from them, citing with wikilinks. The sources are the links that resolve to a note; other bracket links become plain text. `partial` says that something was left out for size.

## AI access

AI reads only the sections the user allows. A section is a top-level folder, `""` for notes in no folder, or `raw` for the stomach.

- Stored in `.nexus/access.json` as `{ sections: { [name]: boolean }, others: boolean }`. `others` covers folders not listed, so also new and renamed ones. Names compare in lower case and NFC.
- Without the file: everything is allowed except `Activity log`. An unreadable file blocks everything until it is saved again.
- The server enforces it, in `server/ai.js`. A blocked note is never sent, and neither is its title, folder or tag. It is checked when a job is queued, again when it runs, and again just before a note is read for an answer.
- AI never files a note into a blocked section, and never sorts, rewrites or files into `Activity log`.
- It limits Nexus only. Notes are ordinary files, so other programs can still open them.

## Activity log

An optional log of what the user does on this computer, for themselves. macOS only for now.

- **Off until turned on**, in a dialog that says what is recorded and where it goes. The setting lives in `~/.nexus/tracker.json`, keyed by vault folder, so a synced vault never starts recording on another computer.
- **Visible.** While it records there is an item in the Mac menu bar with Stop recording, and a marker in the Nexus sidebar.
- **What:** the front app, its window title, the page address without query or fragment, and searches. With `screenText` on, also the text in the front window, read on this computer with Apple's Vision; addresses in it are cut the same way. The picture is deleted at once.
- **Never:** keystrokes, the clipboard, sound, private browser windows, password managers, or anything on the user's ignore list. When a browser cannot say whether a window is private, only its name is logged. Safari never says, so its pages, private ones included, are recorded only with `safariPages` on. A window is checked before the picture is taken and again before its text is kept.
- **Where:** `Activity log/2026-12-27.md` and `Activity log/Screen text/2026-12-27.md`, ordinary notes with `importance: 0`. The folder gets a `.gitignore` holding `*`.
- Nothing is sent anywhere. AI can read the log only after the user allows that section.

`server/tracker.js` owns the settings, the ignore rules and the writing. `server/mac/watch.jxa` runs for as long as recording is on, prints one JSON line per sample and shows the menu bar item. `server/mac/screen-text.jxa` reads one window and exits. Both run with macOS's own `osascript`, so there is nothing to compile.

## Parts

| Path | Job |
|---|---|
| `shared/anatomy.js` | Pure functions: rank, room in each region, a body note's pass and height. Used by server and browser. |
| `server/access.js` | Which sections AI may read |
| `server/tracker.js`, `server/mac/` | The activity log |
| `server/index.js` | Command line entry: `nexus [folder] [--port 4177] [--no-open] [--demo]` |
| `server/app.js` | HTTP routes, static files, server-sent events |
| `server/vault.js` | Scans, watches, reads and writes the folder |
| `server/extract.js` | Raw file or link to plain text |
| `server/ai.js` | Claude calls, the job queue and questions |
| `web/index.html`, `web/styles.css`, `web/app.js` (plus small modules) | Interface |
| `web/body.js` | three.js body |
| `mac/` | The Mac app and its installer |
| `web/assets/body.bin` | Skin mesh, baked by `scripts/build-body.py` from a CC0 mesh |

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
       region: "brainstem" | "brain" | "body", from the note's rank; pinned: importance is set in frontmatter
Raw  = { path, kind: "link"|"pdf"|"image"|"text"|"file", name, url, size, mtime, note }
       note: path of the note digested from it, or null
Job  = { id, kind: "digest"|"sort"|"rewrite", path, status: "queued"|"running"|"done"|"failed"|"cancelled",
         step, error, note }

GET    /api/state                  { vault, notes, raw, jobs, ai: { provider: "api"|"claude-cli"|null, sortModel, writeModel },
                                     access: { sections, others, error }, tracker: Tracker }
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
PUT    /api/access                 { sections: { [name]: boolean }, others: boolean } -> access
PUT    /api/tracker                { on?, screenText?, safariPages?, ignore?: [string] } -> Tracker. 422 when this computer is not supported
POST   /api/tracker/permission     {} opens the Screen Recording page of System Settings
DELETE /api/tracker/log            {} deletes the whole log for good, also its copies in .nexus/trash and .nexus/history
Tracker = { supported, on, screenText, safariPages, ignore: [string], permission: true|false|null, error: string|null, folder: "Activity log", today: path|null }
       permission: macOS lets Nexus see window titles; null until the first sample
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
`[{ id: "brainstem"|"brain"|"head"|"neck"|"chest"|"abdomen"|"stomach"|"arms"|"legs"|"feet", x, y, visible, count }]` in CSS pixels, so the page can draw anatomical callouts with leader lines.

## Look

- **Product.** A private place for markdown and raw files, for someone who hoards notes and wants to see them.
- **Character.** Anatomical, exact, a little uncanny.
- **World.** A plate in an anatomy atlas: a thin pencil contour, stippled with the files.
- **Moments.** The body itself. Nothing else on the page is colourful.
- **Signature.** Thin leader lines with small serif captions, as on an atlas plate.

Dark theme is the default, ivory contour on neutral graphite. The light theme is ink on bone paper. Surfaces are nearly clear face on and end in a fine line at the silhouette, with only the nearest surface of each layer showing. Dots carry the picture: folder colours, large when files are few, small and separate at thousands, faint on the far side. Newsreader sets captions and note titles, Instrument Sans sets the interface. One vermilion accent marks selection and the brainstem. No glow, no gradients, no emoji.

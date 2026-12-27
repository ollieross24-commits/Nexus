# Nexus design

Nexus shows a folder of markdown files as a human body. It runs on your own computer, and the files stay ordinary markdown.

## What goes where

Every dot on screen is exactly one file. Skin, brain, brainstem and stomach are drawn as solid surfaces, never as dots.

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

## Chats

Conversations with AI assistants become ordinary notes, one note per conversation, in `Chats/<Source>/2026-12-27 Title.md` (local date it began).

- **From a file:** the export of ChatGPT or Claude, as the `.zip` they send or the JSON inside it. ChatGPT may split it into `conversations-0.json`, `conversations-1.json` and so on.
- **From this computer:** Claude Code (`~/.claude/projects/*/*.jsonl`) and Codex (`~/.codex/sessions/**/*.jsonl`), each with its own switch, off until turned on. While one is on, new messages arrive within seconds. The switches live in `~/.nexus/chats.json`, keyed by vault folder, so a synced vault never starts reading another computer.
- **Whose words:** every turn starts with a heading, `## You` or `## ChatGPT` and so on, so the two never mix. Only what was said is kept: no thinking, tool calls, tool results, system text or side agents.
- **Kept out:** `redact()` removes keys and card numbers before anything is written.
- **Frontmatter:** `created` (when it began), `chat` (`<source>:<id>`, which finds the note again after a rename or a move), `importance: 10` so chats fill the body and not the brain, `tags` with the project folder's name for Claude Code and Codex.
- **Again:** importing twice adds only what is new. `.nexus/chats.json` holds, for each chat id, how many turns were written and a hash of the body. A body that Nexus wrote is replaced; when the old body is not simply the start of the new one, it goes to history first. A body the user edited is never rewritten: new turns are added at its end. A chat whose note was deleted stays deleted.

`server/chats.js` reads the formats and keeps the switches.

## Older versions

`.nexus/history/<path>/` already holds the text before every overwrite. The page lists those versions, shows one, and brings one back by saving it as the newest text, so nothing is lost. History follows a note that is renamed or moved, except out of the activity log.

## Assistants

`nexus mcp <folder>` is a Model Context Protocol server on standard input and output, so Claude Code, Codex, Cursor and others can use the notes. The assistant starts it; Nexus itself need not be open.

- **Off until turned on:** `assistants` in `.nexus/access.json`, a boolean. Missing or unreadable means off. It is checked on every call, so turning it off works at once.
- **Sections:** the same rule as for AI. A blocked note is never named: not in results, not as a link target.
- **Tools:** `search_notes { query }`, `recent_notes { days }`, `read_note { path, offset? }`, `save_note { title, text, tags? }`. Saving always makes a new note in `From assistants/`, with `created` and `by` (the client's name), and never changes one.
- What an assistant reads goes to that assistant's provider. The page says so next to the switch.

## Seals

A seal says: these exact files existed at this time. It is made from fingerprints (SHA-256) and holds no words.

- **When:** a minute after the first unsealed change, then at most once an hour while Nexus runs, and on request. It covers every note and every file in `.nexus/history/` whose fingerprint is not in an earlier seal. The activity log is left out, so that erasing it leaves nothing behind.
- **Where:** `.nexus/seals/<stamp>.json`: `{ at, previous, items: [{ path, hash, nonce }], root, stamps: [{ calendar, proof, block }] }`. `previous` is the root of the seal before, so a changed or missing seal shows. Seals are never rewritten, except to fill in `stamps`.
- **Root:** each leaf is `sha256(hash + nonce)`, with a random 16-byte nonce, so that the proof of one note tells nothing about the others. The first leaf is `sha256(JSON.stringify([at, previous, paths]))`, so the time and the names are sealed too. Pairs are joined as `sha256(left + right)`, and an odd one moves up as it is.
- **Public timestamp:** off until the user turns it on, since it is the one thing Nexus sends by itself. It sends `sha256(root + nonce)`, 32 bytes that say nothing about the notes, to the public OpenTimestamps calendars, which put it in the Bitcoin chain within hours or a day. Seals wait and are sent again when there was no network. The setting is per computer, in `~/.nexus/seals.json`.
- **Proof of a note:** the note and a standard `.ots` file, which anyone can check with OpenTimestamps' own tools and without Nexus. Nexus reads the block number out of a proof but does not check it against the Bitcoin chain, and says so.
- **Checking:** the whole chain is recomputed on request. A sealed text that is neither the note nor one of its older versions any more is counted, not called tampering: files can be edited outside Nexus.

`server/seals.js` makes and checks seals. `server/ots.js` reads and writes the OpenTimestamps format.

## Parts

| Path | Job |
|---|---|
| `shared/anatomy.js` | Pure functions: rank, room in each region, a body note's pass and height. Used by server and browser. |
| `server/access.js` | Which sections AI may read |
| `server/tracker.js`, `server/mac/` | The activity log |
| `server/chats.js` | Turns AI conversations into notes |
| `server/mcp.js` | Lets assistants search, read and add notes |
| `server/seals.js`, `server/ots.js` | Seals and public timestamps |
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

Frontmatter keys Nexus uses: `title`, `tags`, `importance`, `source` (raw path a note was digested from), `created` (ISO time), `chat` and `by`. Every other key, and comments, survive edits.

## HTTP contract

JSON unless noted. Errors are `{ "error": "sentence for the user" }` with a fitting status. Paths are relative to the vault and use `/`.

```
Note = { path, title, folder, tags: [], importance, pinned, region, links: [path], backlinks: [path],
         words, mtime, created, source, excerpt }
       created: ISO time from frontmatter, or null
       region: "brainstem" | "brain" | "body", from the note's rank; pinned: importance is set in frontmatter
Raw  = { path, kind: "link"|"pdf"|"image"|"text"|"file", name, url, size, mtime, note }
       note: path of the note digested from it, or null
Job  = { id, kind: "digest"|"sort"|"rewrite", path, status: "queued"|"running"|"done"|"failed"|"cancelled",
         step, error, note }

GET    /api/state                  { vault, notes, raw, jobs, ai: { provider: "api"|"claude-cli"|null, sortModel, writeModel },
                                     access: { sections, others, assistants, error }, tracker: Tracker }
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
PUT    /api/access                 { sections: { [name]: boolean }, others: boolean, assistants?: boolean } -> access; assistants keeps its value when left out
GET    /api/history?path=          [{ id, at, size }] older versions of a note, newest first. at is an ISO time
GET    /api/history/version?path=&id=  { text }
GET    /api/chats                  { sources: [{ id: "claude-code"|"codex", label, on, found }] }   found: conversations on this computer
PUT    /api/chats                  { id, on } -> same as GET. The first read goes on after the answer; notes arrive as state events
POST   /api/chats/import?name=     request body is the bytes, at most 2 GB -> { source, added, updated, unchanged, deleted }
                                   deleted: left out because the user deleted that note. 422 when it is not an export Nexus knows
GET    /api/assistants             { command, config } the shell line for Claude Code, and the JSON other assistants take
GET    /api/seals                  { public: boolean, last: ISO time|null, count, waiting, error }   waiting: seals not in Bitcoin yet
PUT    /api/seals                  { public } -> same as GET
POST   /api/seals                  {} seals now -> same as GET
GET    /api/seals/check            { ok, seals, files, changed, problem }   problem: a sentence, when the chain is broken
GET    /api/seals/note?path=       { at, block, waiting } of the note as it is now, or { at: null }
GET    /api/seals/proof?path=      the .ots file, also while it waits for Bitcoin; 409 when no calendar has the note as it is now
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
body.setData({ notes, raw }, { pace });  // animates from the old layout; cheap to call again. pace: seconds over which new files set out (1.8)
body.setFocus(Set<path> | null);   // dims everything else
body.select(path | null);          // rings the point, draws lines to linked notes, moves the camera near it
body.view("body" | "head" | "stomach" | "front");
body.setTheme("dark" | "light");
body.setAutoTurn(boolean);
body.pathsIn(anchorId) -> [path]   // notes near a callout
body.dispose();
```

`onAnchors` fires when the view changes, at most once a frame, with
`[{ id: "brainstem"|"brain"|"head"|"neck"|"chest"|"abdomen"|"stomach"|"arms"|"legs"|"feet", x, y, visible, count }]` in CSS pixels, so the page can draw anatomical callouts with leader lines.

## Look

- **Product.** A private place for markdown and raw files, for someone who hoards notes and wants to see them.
- **Character.** Precise, quiet, luxurious.
- **World.** A museum piece in a dark room: smoked glass, polished metal, one soft light.
- **Moments.** The body itself. Everything around it is quiet.
- **Signature.** Hairline callouts with a part's name and its count.

The skin is smoked glass and the brain is dark platinum. Every file is one small platinum bead, the same colour for all; raw items are open rings. Champagne marks what is chosen, found or lit, and nothing else. Choosing a folder in the Folders view lights its files on the body.

The dark theme is the default. In both themes the sidebar, the body and its controls share one page colour, and only an open note sits on its own sheet. Mona Sans sets everything, wide and light at large sizes. No other hues, no glow, no emoji.

The Mac window hides its title bar and sets the class `mac` on `<html>`, so the page can leave room for the window buttons.

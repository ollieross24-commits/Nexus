# Nexus

Your markdown files as a human body. It is open source and runs on your own computer.

![A dark glass body holding one platinum bead for every note](docs/images/body.jpg)

- **Every dot is one file.** There are no decorative dots.
- **The brain** fills first, with your most important notes, and then **the brainstem**.
- **The body** holds everything else, filled from the top of the head down to the feet. As you add more, it fills again from the head, finer each time.
- **The stomach** holds raw links, PDFs, images and files until Claude reads them and turns them into tagged, sorted notes.

![The head up close, with the brain and brainstem](docs/images/brain.jpg)

## Run it

### Install on a Mac

You need macOS 13.5 or newer. Node is included.

1. Download [Nexus.dmg](https://github.com/ollieross24-commits/nexus/releases/latest/download/Nexus.dmg) and open it.
2. Drag Nexus to Applications.
3. Open Nexus from Applications.

Nexus is not notarized by Apple, so the first time macOS says it could not verify that Nexus is free of malware. Click **Done**, not Move to Trash. Open **System Settings**, choose **Privacy & Security**, scroll down to Security and click **Open Anyway** (the button stays for about an hour). Confirm with your password. After that Nexus opens normally.

### Run from source

You need [Node.js](https://nodejs.org) 22 or newer.

```
git clone https://github.com/ollieross24-commits/Nexus.git
cd Nexus
npm install
npm run demo
```

The demo opens a throwaway copy of 140 example notes. To open your own folder, such as an Obsidian vault:

```
npm start -- ~/path/to/your/notes
```

Add `--port 5000` to choose a port, or `--no-open` to keep the browser closed.

## Turn on the AI

Everything except digesting, sorting, rewriting and asking works without AI. For those, use either one:

- **Claude Code:** install it and sign in. Nexus finds the `claude` command by itself.
- **An Anthropic API key:** set `ANTHROPIC_API_KEY` before you start Nexus. Usage is billed to that key.

- **Ask your notes:** press `?` and ask a question. The answer comes only from your notes and links to them. It sends a short list of all your notes, then the ones that may hold the answer.

Claude Haiku names, sorts, tags and picks notes. Claude Sonnet writes. Change them with `NEXUS_SORT_MODEL` and `NEXUS_WRITE_MODEL`, or turn AI off with `NEXUS_AI=off`.

## Your files

- Notes stay ordinary `.md` files. Nexus keeps importance, tags and source in the frontmatter at the top of a note, and leaves any other keys alone.
- Raw files go in `raw/` and are never changed. Digesting one writes a new note that links back to it.
- Before Nexus changes a note, it saves the old version in `.nexus/history/`. Deleted files go to `.nexus/trash/`.
- Notes and raw items go to Anthropic only when you press an AI button, and Nexus asks the first time. Most files are sent as text. Images and scanned PDFs are sent whole.
- When you digest a link, your computer fetches that page.
- The server only answers to your own computer.

## How importance works

Every note scores 0 to 100. Set it with the slider in a note, or let Nexus work it out from how many notes link to it. Automatic scores stop at 89, so a note you set to 100 comes first.

The score only ranks your notes against each other. The place follows from the rank:

| Rank, highest first | Place |
|---|---|
| The first 40, or 12% of your notes if that is more | Brain |
| The next 12, or 4% if that is more | Brainstem |
| All others | Body, from the top of the head down to the feet |

## Work on it

`npm test` runs the tests. There is no build step. [docs/design.md](docs/design.md) explains how the parts fit together.

The body's surface comes from the MakeHuman base mesh, which is released under CC0. Nexus itself is under the [MIT license](LICENSE).

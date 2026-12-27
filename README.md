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

- **Ask your notes:** press `?` and ask a question. The answer comes only from your notes and links to them. It sends a short list of the notes in the sections you allow, then the ones that may hold the answer.

Claude Haiku names, sorts, tags and picks notes. Claude Sonnet writes. Change them with `NEXUS_SORT_MODEL` and `NEXUS_WRITE_MODEL`, or turn AI off with `NEXUS_AI=off`.

### Choose what AI can read

Press the "AI reads" line at the bottom of the sidebar and tick the sections AI may read. A section is a top-level folder, the notes in no folder, or the stomach. Nexus never sends anything from the other sections, not even a title. A note you do allow can still mention one you don't.

This limits Nexus only. Your notes are ordinary files, so other programs on your computer can still open them.

## Log what you do (Mac only)

The Activity tab can keep a log of what you do on your computer. It is off until you turn it on, and only for a computer that is yours to record.

- **Recorded:** the app in front, window titles, page addresses and searches. Turn on **Text on screen** to also keep the text in the front window. What follows `?` or `#` in an address is left out of both.
- **Not recorded:** keystrokes, the clipboard, private windows and password managers. Add any app or site to **Never record**. Browsers that can't tell Nexus which windows are private get only their name logged. Safari is one of them, so its pages have their own switch.
- **Where it goes:** one note a day in `Activity log/`, on your computer. If your notes folder syncs to iCloud or Dropbox, the log syncs too.
- **AI** can't read the log until you allow that section.
- While it records, "Nexus is recording" shows in the menu bar, with **Stop recording** under it.

macOS asks for Screen Recording, and once for each browser. Card numbers and common kinds of keys are removed from the log, but other private text on your screen can end up in it.

## Bring in your AI chats

Open the stomach and press **Bring in chats**. Every conversation becomes one dated note in the `Chats` folder, with your words and the assistant's under separate headings.

- **ChatGPT and Claude:** ask for a data export in their settings, then choose the `.zip` they send you. Importing a newer export adds only what is new.
- **Claude Code and Codex:** turn on the switch, and sessions on this computer are added as you talk. Both switches start off.

Known kinds of keys and card numbers are removed first. Other secrets you typed into a chat are not recognised, so check before you share these notes.

## Let other assistants use your notes

Claude Code, Codex, Cursor and other assistants that support the Model Context Protocol can search and read your notes, and save new ones in `From assistants`. It is off until you turn it on under **AI reads all sections** at the bottom of the sidebar. **Connect an assistant** then shows the command to run.

They only get the sections you allow, and links to other notes are hidden. A note that mentions a private one in plain words still says so. What an assistant reads goes to the company behind it.

## Watch it grow

Press **Growth** under the body, or choose **Watch it grow** from the commands (Ctrl or Cmd K). Drag the slider to any point in time, or press play to see the body build itself from the first file to now in about 14 seconds. Each note is ranked among the files that existed at that moment, so the brain fills first.

The time of a note is `created` in its frontmatter, or else when the file last changed. Each step of the slider adds about as many files as the one before, so long quiet stretches are skipped. It only changes what the body shows. Nothing is written or sent.

## Seals

A seal records that these exact texts existed at a certain time. Seals start by themselves: Nexus makes one shortly after a change, then at most once an hour, from fingerprints of your notes and their older versions. The activity log is left out. Each note shows when it was sealed, and **Seals and timestamps** in the commands seals now or checks every seal.

Seals stay on your computer, in `.nexus/seals/`, until you turn on **Public timestamp**. Nexus then sends a 32-byte fingerprint to the public [OpenTimestamps](https://opentimestamps.org) calendars, which record it in Bitcoin. It holds none of your words, titles or file names, but the calendars see your internet address. Once it is on, **Save proof** in a note's menu downloads the note and its `.ots` file, which anyone can check with OpenTimestamps' free tools. Nexus shows the block number it was given and does not check it itself.

A seal proves that a text existed by a certain time, not who wrote it.

## Your files

- Notes stay ordinary `.md` files. Nexus keeps importance, tags and source in the frontmatter at the top of a note, and leaves any other keys alone.
- Raw files go in `raw/` and are never changed. Digesting one writes a new note that links back to it.
- Before Nexus changes a note, it saves the old version in `.nexus/history/`. **Older versions** in a note's menu shows them and brings one back. Deleted files go to `.nexus/trash/`.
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

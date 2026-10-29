<p align="center"><img src="assets/brand/png/lockup.png" alt="Scriptwright: Screenwriting, with a co-writer." width="560"></p>

# Scriptwright

An industry-standard screenwriting app built to be co-written with an LLM:
a desktop editor, a pagination engine, and an MCP server that lets ChatGPT
or Claude work on the script you have open.

## Getting started (for writers)

1. Run `Scriptwright-Setup-<version>.exe`. If Windows warns about an unknown
   publisher, choose **More info › Run anyway**.
2. Scriptwright opens with a welcome: pick **ChatGPT** or **Claude** and sign
   in with your account in the browser window that opens. ChatGPT works
   through [Codex](https://developers.openai.com/codex) and Claude through
   [Claude Code](https://claude.ai/code); Scriptwright finds the one you have
   installed.
3. Write. To get help, select some lines and click **Ask ChatGPT** in the
   toolbar (or press Ctrl+K), then type what you want ("tighten this", "make
   her angrier") or pick a suggestion. The AI's changes show up highlighted;
   accept or reject each one.

The AI button at the top right shows which AI you use. Click it to switch or
sign in again.

## Install

```bash
npm install
npm run dist
```

This builds `release/Scriptwright-Setup-<version>.exe`. The installer is
per-user (no admin needed). It adds Start menu and desktop shortcuts and
opens `.fountain` files in Scriptwright. Uninstall it from Windows Settings ›
Apps. The installer isn't code-signed, so SmartScreen asks first: choose
**More info › Run anyway**.

Opening a script from Explorer while Scriptwright is running opens it in the
existing window.

**Updates.** Each `npm run dist` bumps the version and records the build in
`release/latest.json`. The installed app watches that folder: when a newer
build appears, an **Update to x.y.z** button shows in the toolbar, and
clicking it installs silently and restarts. The installer only runs if its
SHA-512 matches the one the build recorded. Help › Check for Updates checks at
once.

## The editor

To run from source without installing:

```bash
npm install
npm run app
```

- **Page-accurate.** Courier 12pt at true size, with element margins from the
  engine's format table and page breaks from the real paginator. What you see
  is what prints.
- **Screenwriter keys.** Enter moves to the next logical element (cue →
  dialogue → action) and splits mid-text. Tab at the end of a cue opens a
  `()` parenthetical; Tab in an empty element cycles Action → Character →
  Transition → Scene Heading. Shift+Enter gives a line break inside an
  element, and Ctrl+1–9 sets the element type.
- **Dual dialogue** sits side by side, exactly as it prints. Ctrl+D in either
  of two neighbouring speeches pairs them (again to unpair); on a lone speech
  it opens an empty second column. Enter at the end of the left column moves
  to the right one, and Enter at the end of the right column carries on below.
- **Formatting.** Ctrl+B, Ctrl+I and Ctrl+U bold, italicize or underline the
  selection (or what you type next). It shows as real formatting and is saved
  as Fountain `**bold**`, `*italic*` and `_underline_`, so Claude reads and
  writes it too. Copy and paste within the script keeps it.
- **Autocomplete** for character names, `INT./EXT.` prefixes, locations, times of
  day and transitions. Typing `INT.` in action turns it into a scene heading.
- **Navigator.** Scenes with page and eighths (drag one to move it),
  characters, notes, and an edit history that shows who made each change
  (you or Claude).
- **Notes.** Type `[[a note]]` inside any line, or add a note line (Script ›
  Insert Note, Ctrl+Shift+M). Notes never print. The Notes tab lists them all,
  jumps to each and resolves them.
- **Revisions.** Script › Revision Mode › Blue, Pink, Yellow… marks every change
  with `*` in that revision's colour. Exported PDFs print each revised page on
  its revision's colour with a "Blue Rev. 10/29/26" header (turn the tint off
  under Revision Mode). Clear Revision Marks starts clean for the next draft.
- **Claude, live.** The app serves the open script over MCP at
  `http://127.0.0.1:7331/mcp`. Claude's edits appear immediately as
  suggestions to review:
  - The words Claude changed are highlighted, and lines it removed show as a
    marker you can click.
  - With the cursor in Claude's line, a card shows what it changed and why,
    with Accept, Reject and an optional "why?" for Claude. F8 goes to the next
    change, and Ctrl+Shift+Y / Ctrl+Shift+N accept or reject it.
  - The Review tab lists every change, with Accept all and Reject all.
  - Editing Claude's line yourself accepts it with your changes. Rejecting
    restores the original exactly, and Ctrl+Z still undoes either.
  - Claude calls `review_feedback` to see what you kept, rejected and why.

  Claude can also ask what's under your cursor (`editor_context`) and point
  you somewhere (`reveal`).
- **Ask ChatGPT or Claude.** Select lines (or put the cursor in one) and
  click **Ask** in the toolbar, press Ctrl+K, or right-click › Ask. Type a
  request ("tighten this") or pick a preset (Tighten, Punch up dialogue, More
  visual, Fix formatting). The edits arrive as suggestions to review like any
  other, and the toolbar shows what the AI is doing, with Stop.
  - **ChatGPT** runs through the Codex already on the computer, signed in
    with a ChatGPT account. Scriptwright finds it whether it came from
    OpenAI's installer, winget, npm or the VS Code extension (or use
    **Locate Codex…** in the AI dialog). It runs with Scriptwright's tools
    only, in a read-only sandbox, ignoring the writer's own Codex settings.
  - **Claude** runs through [Claude Code](https://claude.ai/code), installed
    separately, with only Scriptwright's tools and Claude Opus 5.5 (set
    `SCRIPTWRIGHT_CLAUDE_MODEL` to change it).
  - Choose and sign in from the AI button in the toolbar (AI › Sign In and
    Choose AI). Sign-in happens in the browser; nothing is typed into
    Scriptwright.
- **Script library.** File › Script Library › Choose Folder points
  Scriptwright at a folder of produced screenplays (PDF, Fountain, Final
  Draft or Fade In). It imports them once (about a minute for 300 PDFs) and
  caches them in your user data; the folder itself is only read. The AI uses
  it for reference: examples of montages, intercuts, phone calls,
  voice-over, pre-laps and more, a search across every script, and any scene.
  It's told not to copy library text into your script.
- **Drafts.** File › Save Draft (Ctrl+Shift+D) keeps a named copy of the
  script ("Draft 2", "Before the rewrite"). The Drafts tab lists them.
  Click one to see what changed since, scene by scene and word by word, and
  Restore it as one undoable step. Scriptwright saves a draft by itself before
  each Ask Claude request, when Claude starts a new round of edits over MCP
  (the first in ten minutes), and before restoring (it keeps the last 20 automatic ones). Drafts are plain
  `.fountain` files in a "‹Script› Drafts" folder next to the script, so any
  Fountain app can open them.

  ```bash
  claude mcp add --transport http scriptwright-live http://127.0.0.1:7331/mcp
  ```

- **Files.** `.fountain` saves automatically. Opening a `.fadein`, `.fdx` or `.pdf`
  imports it, and Save offers Fountain (lossless) or an explicit overwrite.
  Export to PDF, Final Draft, Fade In or Fountain. Revision mode, scene
  numbers, auto `(CONT'D)` and A4 paper are under the Script menu, and they
  are saved with the script. Fountain has no syntax for them, so they go in a
  comment at the end of the file that other Fountain apps ignore. `.fadein`
  files are written in Fade In 5's format (checked by opening them in Fade In:
  dual dialogue, page breaks, formatting and the title page come through).
- Edits made to the file by another app (or the stdio MCP server) are picked up
  automatically.

## What's in it

- **Fountain-native.** Scripts are plain text that LLMs read and write fluently.
  Element ids keep AI edits precise, and they survive reloads.
- **Industry pagination.** Courier 12, 55 lines per page, standard margins.
  The page-break rules come from Fade In's paginator (in its order: orphan →
  sentence break → widow → keep-with-next) and Trelby's: 2-line minimums,
  a line reserved for `(MORE)`, `NAME (CONT'D)` on the next page, and no scene
  heading or cue left at the bottom of a page. Dual dialogue, forced page breaks,
  auto `(CONT'D)` and optional `CONTINUED` work too.
- **Formats.** Fountain, Fade In (`.fadein`), Final Draft (`.fdx`), and PDF
  (export, plus import that reconstructs elements from indentation).
- **One command layer.** Every edit, human or AI, is an undoable transaction
  with attribution. Revision mode marks changes with `*`.
- **Reports.** Scene list with page lengths in eighths, characters, locations,
  and formatting checks.
- **Names.** 200k character names from Trelby, filtered by gender and origin.

## Use with Claude without the editor

The stdio server works on files directly; build once:

```bash
npm install
npm run build
```

Claude Code:

```bash
claude mcp add scriptwright -- node C:/path/to/Scriptwright/dist/mcp/server.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "scriptwright": {
      "command": "node",
      "args": ["C:/path/to/Scriptwright/dist/mcp/server.js", "C:/path/to/my-script.fountain"]
    }
  }
}
```

The optional path argument opens a script at startup. Otherwise ask Claude to
`open_script` a file. Set `SCRIPTWRIGHT_LIBRARY` to a folder of screenplays
to turn on the library tools.

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.scriptwright]
command = "node"
args = ["C:/path/to/Scriptwright/dist/mcp/server.js"]
```

### Instructions for agents

[`AGENTS.md`](AGENTS.md) tells any agent (Codex, Claude Code, others) how to
work in Scriptwright and how to format screenplay pages. The same guide is
served over MCP (`formatting_guide`), and Scriptwright puts it beside the AI
when you use Ask. For Claude Code there's also a skill:
[`skills/scriptwright/SKILL.md`](skills/scriptwright/SKILL.md), which AI ›
Install Skill for Claude Code copies to `~/.claude/skills`. Both files are
generated from `src/guide.ts` by `npm run build`.

### Tools

| Tool | Purpose |
|---|---|
| `open_script` | Open `.fountain` / `.fadein` / `.fdx` / `.pdf`, or create a new `.fountain` |
| `script_overview` | Pages, scenes (number, page, eighths, id), characters |
| `read_script` | `[id] TYPE: text` lines or Fountain, whole script or by scene range |
| `read_pages` | Pages exactly as printed, with `(MORE)` / `(CONT'D)` |
| `find` | Search text, by element type or character |
| `insert` | Add Fountain after/before an element or at the end of a scene |
| `replace` | Rewrite a scene or an element range with Fountain |
| `update_element` / `delete` / `move_scene` | Targeted edits |
| `rename_character` | Cues only, or everywhere |
| `report` | Scenes, characters or locations |
| `check_script` | Formatting problems |
| `undo` / `redo` / `history` | Every edit is reversible and attributed |
| `formatting_guide` | Screenplay format and workflow for agents (also `guide://scriptwright`) |
| `review_feedback` | (Editor) What the writer accepted or rejected, and why |
| `save_draft` / `list_drafts` | Keep a named copy before a big rewrite; list drafts |
| `compare_draft` / `restore_draft` | What changed since a draft; go back to it |
| `library_examples` | Short examples of a construct (montage, intercut, phone, pre-lap…) from the library |
| `library_search` / `library_read` / `library_list` | Search the library; read one scene; list scripts |
| `save` / `export` | Save, or export a copy as pdf / fdx / fadein / fountain |
| `settings` / `title_page` | Auto `(CONT'D)`, scene numbers, revision mode, paper size… |
| `suggest_names` | Character names by gender and origin |

Each edit's result reports which pages it touched and how the page count changed.

### Safety

- `.fountain` files autosave after each edit. A `.bak` is written before the
  first overwrite.
- `.fadein` / `.fdx` / `.pdf` sources are never overwritten unless you pass
  `overwrite: true`, because those files hold data Scriptwright doesn't model.
- If the file changes on disk (for example, you edit it in Fade In), the next
  tool call reloads it and keeps element ids for unchanged content.

## CLI

```bash
node dist/cli.js info script.fountain
node dist/cli.js pages script.fountain 1 3
node dist/cli.js convert script.fdx script.fountain
node dist/cli.js bench <folder-of-pdfs>
```

`bench` imports each PDF, re-paginates it and compares page counts with the
original: a regression check for the paginator against real scripts.

## Development

```bash
npm test
npm run typecheck
npm run e2e
```

`npm run e2e` drives the real app through every menu item, button and key
flow. Add `--packaged release/win-unpacked/Scriptwright.exe` (after
`npm run dist`) to run the same checks against the packaged build.
`npm run e2e:keys` presses the keyboard shortcuts as real Windows key
presses, so menu accelerators are tested the way a writer uses them. Its
test window comes to the front while it runs.

`scripts/drive-app.mjs` drives a running editor (started with
`--remote-debugging-port`) through the DevTools protocol, and
`scripts/live-client.mjs` acts as Claude against the live endpoint. Both are
for smoke tests. `reference/` holds the Fade In pagination notes the engine's
rules were derived from.

## License

GPL-2.0-or-later. Scriptwright includes Trelby's name database and follows
Trelby's pagination rules (Trelby is GPL-2.0).

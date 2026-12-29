# The editor

[← Back to the README](../README.md)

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
  as Fountain `**bold**`, `*italic*` and `_underline_`, so it stays
  readable in any Fountain app. Copy and paste within the script keeps it.
- **Autocomplete** for character names, `INT./EXT.` prefixes, locations, times of
  day and transitions. Typing `INT.` in action turns it into a scene heading.
- **Navigator.** Scenes with page and eighths (drag one to move it),
  characters, notes, and an edit history that shows who made each change
  (you, or an AI app if you use one).
- **Notes.** Type `[[a note]]` inside any line, or add a note line (Script ›
  Insert Note, Ctrl+Shift+M). Notes never print. The Notes tab lists them all,
  jumps to each and resolves them.
- **Revisions.** Script › Revision Mode › Blue, Pink, Yellow… marks every change
  with `*` in that revision's colour. Exported PDFs print each revised page on
  its revision's colour with a "Blue Rev. 10/29/26" header (turn the tint off
  under Revision Mode). Clear Revision Marks starts clean for the next draft.
- **Drafts.** File › Save Draft (Ctrl+Shift+D) keeps a named copy of the
  script ("Draft 2", "Before the rewrite"). The Drafts tab lists them.
  Click one to see what changed since, scene by scene and word by word, and
  Restore it as one undoable step. Scriptwright also saves a draft by itself
  before restoring one, and before AI edits if you use AI: each Ask request, and
  each new round of edits from a connected app (the first in ten minutes). It
  keeps the last 20 automatic ones. Drafts are plain
  `.fountain` files in a "‹Script› Drafts" folder next to the script, so any
  Fountain app can open them.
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

## Under the hood

- **Fountain-native.** Scripts are plain text. Every element also has an id that
  survives reloads, which keeps edits from other apps precise.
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

## With AI (optional)

None of this is needed to write. [Using AI](ai.md) covers setup.

- **Reports.** Connected AI apps can list scenes with page lengths in eighths,
  characters and locations, and run formatting checks.
- **Names.** They can also suggest from 200k character names from Trelby,
  filtered by gender and origin.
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

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="assets/brand/png/lockup.png" alt="Scriptwright: Screenwriting, with a co-writer." width="560">
  </picture>
</p>

<p align="center">
  A screenplay editor where ChatGPT or Claude can work on the page with you.<br>
  Every AI edit is a suggestion. You decide what stays.
</p>

<p align="center">
  <a href="https://github.com/Clawdrave/Scriptwright/releases/latest"><img src="https://img.shields.io/badge/Download-Windows%2010%20%2F%2011-2A2F57" alt="Download for Windows 10 or 11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--2.0--or--later-2A2F57" alt="License: GPL-2.0-or-later"></a>
  <a href="docs/ai.md"><img src="https://img.shields.io/badge/MCP-server%20built%20in-7C5CFF" alt="MCP server built in"></a>
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="docs/editor.md">Editor guide</a> ·
  <a href="docs/ai.md">Connect an AI</a> ·
  <a href="docs/development.md">Build it yourself</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png"><img src="docs/images/hero-light.png" alt="The Scriptwright editor: a screenplay page with four edits from Claude highlighted, and a sidebar listing each one with its reason and buttons to accept or reject it."></picture>
</p>

## Write together, keep control

<table>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/ask-dark.png"><img src="docs/images/ask-light.png" alt="The Ask box under a selected line of dialogue, with the request: shorter, and more afraid."></picture>
      <h3>Ask about any line</h3>
      <p>Select it, press <kbd>Ctrl</kbd>+<kbd>K</kbd> and say what you want. Or pick a preset like Tighten or Punch up dialogue.</p>
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png"><img src="docs/images/review-light.png" alt="A review card showing the old words struck out, the new words, the reason for the change, and Accept and Reject buttons."></picture>
      <h3>See what changed, and why</h3>
      <p>Each suggestion shows the old words, the new words and a reason. Reject one and the original comes back exactly.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/drafts-dark.png"><img src="docs/images/drafts-light.png" alt="A saved draft compared with the script, word by word, with a button to restore the draft."></picture>
      <h3>Go back to any draft</h3>
      <p>Save named drafts and compare them word by word. Scriptwright also saves one before each AI pass.</p>
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/pages-dark.png"><img src="docs/images/pages-light.png" alt="A script page with scene numbers, side-by-side dual dialogue, a highlighted note and a page break."></picture>
      <h3>Pages that match the printout</h3>
      <p>Courier 12, standard margins and real page breaks, with dual dialogue, scene numbers and revision marks.</p>
    </td>
  </tr>
</table>

## Get started

1. **[Download the latest installer](https://github.com/Clawdrave/Scriptwright/releases/latest)** and run it. It's for Windows 10
   and 11, and doesn't need admin rights.
2. **Pick ChatGPT or Claude** and sign in from your browser. ChatGPT works
   through [Codex](https://developers.openai.com/codex) and Claude through
   [Claude Code](https://claude.ai/code). Scriptwright finds the one you have
   installed.
3. **Write.** When you want help, select some lines and press
   <kbd>Ctrl</kbd>+<kbd>K</kbd>.

> [!NOTE]
> The installer isn't code-signed yet, so Windows may warn about an unknown
> publisher. Choose **More info › Run anyway**.

## Your script, your files, your choice of AI

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.png"><img src="docs/images/how-it-works-light.png" alt="ChatGPT, Claude and other MCP apps connect to Scriptwright, where you accept or reject their edits. Scripts are saved as Fountain, and can be imported from and exported to Final Draft, Fade In and PDF."></picture>
</p>

- **Plain-text scripts.** Scripts are saved as
  [Fountain](https://fountain.io), so any Fountain app can open them.
- **Works with your other tools.** Import and export Final Draft (`.fdx`),
  Fade In (`.fadein`) and PDF.
- **Keys screenwriters expect.** Enter and Tab move between elements, and names,
  locations and times of day autocomplete.
- **Ready for production drafts.** Coloured revisions, scene numbers,
  `(MORE)` and `(CONT'D)`, and scene lengths in eighths.
- **A reference shelf.** Point it at a folder of screenplays and the AI can look
  up how they format a montage, an intercut or a phone call.
- **Open to agents.** The built-in MCP server lets other AI apps read and
  edit the script, with or without the editor open.

## Documentation

| Guide | What's in it |
|---|---|
| [The editor](docs/editor.md) | Keys, formatting, notes, revisions, AI review, drafts and file formats |
| [Connecting AI apps](docs/ai.md) | MCP setup for Claude Code, Claude Desktop and Codex, with every tool listed |
| [Building and development](docs/development.md) | Run from source, build the installer, use the command line |
| [Agent instructions](AGENTS.md) | How AI agents should work on a script, and how to format a page |

## License

Scriptwright is free software under [GPL-2.0-or-later](LICENSE). It includes the
name database from [Trelby](https://github.com/trelby/trelby) and follows
Trelby's pagination rules (Trelby is GPL-2.0).

The script in the screenshots was written for this page, and its AI suggestions are examples.

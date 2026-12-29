<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="assets/brand/png/lockup.png" alt="Scriptwright: Screenwriting, with a co-writer." width="560">
  </picture>
</p>

<p align="center">
  <b>A free, open source screenwriting app for Windows.</b><br>
  Industry-standard pages, plain-text scripts, and no account or subscription.
</p>

<p align="center">
  <a href="https://github.com/Clawdrave/Scriptwright/releases/latest"><img src="https://img.shields.io/badge/Download-Windows%2010%20%2F%2011-2A2F57" alt="Download for Windows 10 or 11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--2.0--or--later-2A2F57" alt="License: GPL-2.0-or-later"></a>
  <a href="docs/editor.md"><img src="https://img.shields.io/badge/Formats-Fountain%20%C2%B7%20FDX%20%C2%B7%20Fade%20In%20%C2%B7%20PDF-2A2F57" alt="Formats: Fountain, FDX, Fade In and PDF"></a>
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="docs/editor.md">Editor guide</a> ·
  <a href="docs/development.md">Build it yourself</a> ·
  <a href="#optional-write-with-ai">Optional AI</a>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png"><img src="docs/images/hero-light.png" alt="The Scriptwright editor: a list of numbered scenes with their page and length, beside a screenplay page with dual dialogue, a highlighted note and a page break."></picture>
</p>

## Made for writing screenplays

<table>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/pages-dark.png"><img src="docs/images/pages-light.png" alt="A script page with scene numbers, side-by-side dual dialogue, a highlighted note and a page break."></picture>
      <h3>Pages that match the printout</h3>
      <p>Courier 12, standard margins and real page breaks. What you see while writing is what prints.</p>
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/autocomplete-dark.png"><img src="docs/images/autocomplete-light.png" alt="Typing INT. FE in a new scene heading brings up a list of matching locations from the script."></picture>
      <h3>Keep your hands on the keys</h3>
      <p>Enter and Tab move from cue to dialogue to action. Names, locations and times of day autocomplete.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/drafts-dark.png"><img src="docs/images/drafts-light.png" alt="A saved draft compared with the script, word by word, with a button to restore the draft."></picture>
      <h3>Go back to any draft</h3>
      <p>Save named drafts, see what changed word by word, and restore one in a single step you can undo.</p>
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/revisions-dark.png"><img src="docs/images/revisions-light.png" alt="A script page in blue revision mode, with a blue asterisk in the margin beside each changed line."></picture>
      <h3>Ready for production</h3>
      <p>Coloured revision marks and pages, scene numbers, <code>(MORE)</code> and <code>(CONT&#39;D)</code>, and scene lengths in eighths.</p>
    </td>
  </tr>
</table>

You also get dual dialogue, notes that never print, a scene list you can drag to
reorder, an edit history, US Letter or A4 pages, and a dark theme.

## Your scripts stay yours

Scripts are saved as [Fountain](https://fountain.io), a plain-text format you can
open in any text editor. Bring in work from other apps, and take it back out:

| Format | Open | Export |
|---|:---:|:---:|
| Fountain (`.fountain`) | ✓ | ✓ |
| Final Draft (`.fdx`) | ✓ | ✓ |
| Fade In (`.fadein`) | ✓ | ✓ |
| PDF | ✓ | ✓ |

## Get started

1. **[Download the latest installer](https://github.com/Clawdrave/Scriptwright/releases/latest)** and run it. It's for Windows 10
   and 11, and doesn't need admin rights.
2. **Click Done** on the AI setup window that opens the first time. You don't
   need it to write, and you can come back to it later.
3. **Start a script** with **File › New**, or open one you already have.

> [!NOTE]
> The installer isn't code-signed yet, so Windows may warn about an unknown
> publisher. Choose **More info › Run anyway**.

## Optional: write with AI

Scriptwright is a complete editor without AI. If you want a second pair of eyes,
connect your own ChatGPT or Claude account. Select a line, say what you want, and
the edit comes back as a suggestion to accept or reject.

<table>
  <tr>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/ask-dark.png"><img src="docs/images/ask-light.png" alt="The Ask box under a selected line of dialogue, with the request: shorter, and more afraid."></picture>
      <h3>Ask about a line</h3>
      <p>Select it and press <kbd>Ctrl</kbd>+<kbd>K</kbd>.</p>
    </td>
    <td width="50%" valign="top">
      <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png"><img src="docs/images/review-light.png" alt="A review card showing the old words struck out, the new words, the reason for the change, and Accept and Reject buttons."></picture>
      <h3>You decide what stays</h3>
      <p>See the old words, the new words and the reason.</p>
    </td>
  </tr>
</table>

It works through [Codex](https://developers.openai.com/codex) or
[Claude Code](https://claude.ai/code), and other AI apps can connect over MCP. See
[Using AI](docs/ai.md) to set it up.

## Documentation

| Guide | What's in it |
|---|---|
| [The editor](docs/editor.md) | Keys, formatting, notes, revisions, drafts and file formats |
| [Building and development](docs/development.md) | Run from source, build the installer, use the command line |
| [Using AI](docs/ai.md) | Optional setup for ChatGPT, Claude and other AI apps |

## License

Scriptwright is free software under [GPL-2.0-or-later](LICENSE). It includes the
name database from [Trelby](https://github.com/trelby/trelby) and follows
Trelby's pagination rules (Trelby is GPL-2.0).

The script in the screenshots was written for this page, and its AI suggestions are examples.

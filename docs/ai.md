# Using AI (optional)

[← Back to the README](../README.md)

Scriptwright works fully without AI. If you want to use it, bring your own
ChatGPT or Claude account, or connect another AI app. Every edit an AI makes
in the editor is a suggestion for you to accept or reject.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/how-it-works-dark.png"><img src="images/how-it-works-light.png" alt="ChatGPT, Claude and other MCP apps connect to Scriptwright, where you accept or reject their edits. Scripts are saved as Fountain, and can be imported from and exported to Final Draft, Fade In and PDF."></picture>

## With the editor open

ChatGPT and Claude are built in: choose one from the AI button in the toolbar.
Any other app that supports MCP can work on the open script too. While
Scriptwright is running it serves the script at `http://127.0.0.1:7331/mcp`
(AI › Connect an AI App shows the address).

```bash
claude mcp add --transport http scriptwright-live http://127.0.0.1:7331/mcp
```

Edits arrive as suggestions to accept or reject. See
[the editor guide](editor.md) for how review works.

## Without the editor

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

## Instructions for agents

[`AGENTS.md`](../AGENTS.md) tells any agent (Codex, Claude Code, others) how to
work in Scriptwright and how to format screenplay pages. The same guide is
served over MCP (`formatting_guide`), and Scriptwright puts it beside the AI
when you use Ask. For Claude Code there's also a skill:
[`skills/scriptwright/SKILL.md`](../skills/scriptwright/SKILL.md), which AI ›
Install Skill for Claude Code copies to `~/.claude/skills`. Both files are
generated from `src/guide.ts` by `npm run build`.

## Tools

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

## Safety

- `.fountain` files autosave after each edit. A `.bak` is written before the
  first overwrite.
- `.fadein` / `.fdx` / `.pdf` sources are never overwritten unless you pass
  `overwrite: true`, because those files hold data Scriptwright doesn't model.
- If the file changes on disk (for example, you edit it in Fade In), the next
  tool call reloads it and keeps element ids for unchanged content.

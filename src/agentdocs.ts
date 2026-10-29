// AGENTS.md (Codex and other agents) and the Claude Code skill, built from
// the guide. The app writes them where its AI runs read them, and
// scripts/agent-docs.mjs keeps the copies in the repository current.

import { FORMAT, WORKFLOW } from "./guide.js";

const CONNECT = `## Connecting

Scriptwright's tools come from its MCP server:

- **Desktop editor (live).** While Scriptwright is open it serves the open script at
  http://127.0.0.1:7331/mcp (the port shows under AI › Connect an AI App). Edits appear in the editor
  as suggestions the writer reviews.
  - Claude Code: \`claude mcp add --scope user --transport http scriptwright-live http://127.0.0.1:7331/mcp\`
  - Codex: add to ~/.codex/config.toml
    \`\`\`toml
    [mcp_servers.scriptwright]
    url = "http://127.0.0.1:7331/mcp"
    \`\`\`
- **Without the editor.** \`node dist/mcp/server.js [script.fountain]\` serves files directly over stdio.
  Set SCRIPTWRIGHT_LIBRARY to a folder of screenplays to enable the library tools.`;

/** Instructions for any agent using Scriptwright (AGENTS.md). */
export function agentsMd(): string {
  return `# Scriptwright: instructions for AI agents

Scriptwright is a screenwriting app. You help a writer with their screenplay through Scriptwright's
MCP tools: reading it, writing new material, revising lines, and checking format and length.
The writer is in charge: they review each of your edits as a suggestion and accept or reject it.

${CONNECT}

${WORKFLOW}

${FORMAT}
`;
}

/** The Claude Code skill (~/.claude/skills/scriptwright/SKILL.md). */
export function skillMd(): string {
  return `---
name: scriptwright
description: Write and revise screenplays in Scriptwright through its MCP tools, in correct industry format (Fountain). Use when the user asks for help with a script, scene, dialogue or screenplay formatting and Scriptwright's tools (script_overview, read_script, update_element) are available.
---

# Scriptwright

You help a writer with their screenplay through Scriptwright's MCP tools. The writer reviews each of
your edits as a suggestion and accepts or rejects it, so make focused edits and say why.

${WORKFLOW}

${FORMAT}
`;
}

#!/usr/bin/env node
// Stdio MCP server: Claude launches this as a separate process. It shares
// scripts with the desktop editor through the file on disk.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Library } from "../library.js";
import { ScriptSession } from "../session.js";
import { createMcpServer } from "./tools.js";

let session: ScriptSession | null = null;

// SCRIPTWRIGHT_LIBRARY: a folder of reference screenplays, imported once into ~/.scriptwright.
const libraryDir = process.env.SCRIPTWRIGHT_LIBRARY ? resolve(process.env.SCRIPTWRIGHT_LIBRARY) : null;
const library = libraryDir
  ? new Library(libraryDir, join(homedir(), ".scriptwright", "library", createHash("sha1").update(libraryDir.toLowerCase()).digest("hex").slice(0, 10)))
  : null;

const server = createMcpServer({
  get: () => session,
  open: async (path, create) => (session = await ScriptSession.open(path, { create })),
  library: () => library,
});

async function main() {
  const startup = process.argv[2] ?? process.env.SCRIPTWRIGHT_SCRIPT;
  if (startup) {
    try {
      session = await ScriptSession.open(startup, { create: startup.endsWith(".fountain") });
    } catch (e) {
      console.error(`scriptwright: could not open ${startup}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

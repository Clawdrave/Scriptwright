// Writes AGENTS.md and skills/scriptwright/SKILL.md from src/guide.ts (run after tsc).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentsMd, skillMd } from "../dist/agentdocs.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
writeFileSync(join(root, "AGENTS.md"), agentsMd());
mkdirSync(join(root, "skills", "scriptwright"), { recursive: true });
writeFileSync(join(root, "skills", "scriptwright", "SKILL.md"), skillMd());

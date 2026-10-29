// Ask an AI from the editor: the writer selects lines and types a request
// ("tighten this"). ChatGPT (through Codex, which ships with Scriptwright) or
// Claude (through Claude Code) runs headless with only Scriptwright's live
// MCP tools, so its edits land in the open script as review suggestions,
// exactly like edits from a chat connected to the editor.

import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentsMd } from "../agentdocs.js";
import type { ScriptDocument } from "../document.js";
import { describeElements, resolveScene } from "../edits.js";
import { formatEighths } from "../reports.js";

export type Provider = "chatgpt" | "claude";

export const PROVIDERS: Record<Provider, { name: string; app: string }> = {
  chatgpt: { name: "ChatGPT", app: "Codex" },
  claude: { name: "Claude", app: "Claude Code" },
};

export interface AskRequest {
  instruction: string;
  /** The selected elements, first to last (one id: just that line). */
  ids: string[];
}

export interface AskStatus {
  id: number;
  provider: Provider;
  instruction: string;
  state: "running" | "done" | "failed" | "stopped";
  /** What the AI is doing, its closing summary, or the error. */
  detail: string;
  /** Element ids the request covers (for marking them in the editor). */
  ids: string[];
}

const here = dirname(fileURLToPath(import.meta.url));

/** Every match on PATH, in PATH order. */
function allOnPath(name: string): string[] {
  try {
    const [cmd, args] = process.platform === "win32" ? ["where.exe", [name]] : ["which", ["-a", name]];
    const out = execFileSync(cmd, args, { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** An npm-installed CLI's JavaScript entry point, next to the .cmd launcher npm puts on PATH. */
function npmEntry(dir: string, pkg: string, entry: string): string | null {
  const js = join(dir, "node_modules", ...pkg.split("/"), entry);
  return existsSync(js) ? js : null;
}

/** Codex as the writer installed it: the official installer or winget (codex.exe), npm, or the VS Code extension. */
function findCodex(): string | null {
  for (const hit of allOnPath("codex")) {
    if (/\.exe$/i.test(hit) || (process.platform !== "win32" && existsSync(hit))) return hit;
    // npm's codex.cmd: run the package's own launcher instead of the .cmd.
    const js = npmEntry(dirname(hit), "@openai/codex", join("bin", "codex.js"));
    if (js) return js;
  }
  const appData = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  const npm = npmEntry(join(appData, "npm"), "@openai/codex", join("bin", "codex.js"));
  if (npm) return npm;
  // The ChatGPT/Codex extension for VS Code (and its forks) carries its own codex.exe.
  for (const editor of [".vscode", ".vscode-insiders", ".cursor", ".windsurf"]) {
    const ext = join(homedir(), editor, "extensions");
    if (!existsSync(ext)) continue;
    const dirs = readdirSync(ext).filter((d) => d.startsWith("openai.chatgpt-")).sort().reverse();
    for (const d of dirs) {
      const exe = join(ext, d, "bin", "windows-x86_64", "codex.exe");
      if (existsSync(exe)) return exe;
    }
  }
  // Developing Scriptwright: the copy in node_modules.
  const dev = join(here, "..", "..", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
  return existsSync(dev) ? dev : null;
}

/**
 * The command that runs a provider: one the writer located (`chosen`), else
 * an installed Codex / Claude Code. Tests set SCRIPTWRIGHT_CODEX /
 * SCRIPTWRIGHT_CLAUDE.
 */
export function findCommand(p: Provider, chosen?: string): string | null {
  const env = process.env[p === "chatgpt" ? "SCRIPTWRIGHT_CODEX" : "SCRIPTWRIGHT_CLAUDE"];
  if (env) return existsSync(env) ? env : null;
  if (chosen && existsSync(chosen)) return chosen;
  if (p === "chatgpt") return findCodex();
  const local = join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  for (const hit of allOnPath("claude")) {
    if (/\.exe$/i.test(hit) || process.platform !== "win32") return hit;
    const js = npmEntry(dirname(hit), "@anthropic-ai/claude-code", "cli.js");
    if (js) return js;
  }
  return existsSync(local) ? local : null;
}

/** A located program: .cmd launchers from npm become their JavaScript entry point. */
export function resolveLocated(p: Provider, file: string): string | null {
  if (/\.(exe|js|mjs)$/i.test(file) || process.platform !== "win32") return existsSync(file) ? file : null;
  return p === "chatgpt" ? npmEntry(dirname(file), "@openai/codex", join("bin", "codex.js")) : npmEntry(dirname(file), "@anthropic-ai/claude-code", "cli.js");
}

/** Tests point the command at a .mjs stand-in; run it with this runtime as Node. */
function launch(command: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const script = /\.m?js$/i.test(command);
  return spawn(script ? process.execPath : command, script ? [command, ...args] : args, {
    cwd: opts.cwd,
    env: { ...(opts.env ?? childEnv()), ...(script ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** Whether the provider is signed in (Claude Code: `claude auth status`; Codex: `codex login status`). */
export function signedIn(p: Provider, command: string): Promise<boolean> {
  return new Promise((resolve) => {
    const args = p === "chatgpt" ? ["login", "status"] : ["auth", "status"];
    const script = /\.m?js$/i.test(command);
    execFile(script ? process.execPath : command, script ? [command, ...args] : args, { env: { ...childEnv(), ...(script ? { ELECTRON_RUN_AS_NODE: "1" } : {}) }, windowsHide: true, timeout: 20_000 }, (err, stdout) => {
      if (p === "chatgpt") return resolve(!err);
      try {
        resolve(!!JSON.parse(stdout).loggedIn);
      } catch {
        resolve(false);
      }
    });
  });
}

/**
 * Sign in through the browser. The CLI opens the sign-in page itself; any
 * link it prints goes to onUrl too, in case no browser opened. Resolves true
 * once signed in.
 */
export function signIn(p: Provider, command: string, onUrl: (url: string) => void): { done: Promise<boolean>; cancel: () => void } {
  const child = launch(command, p === "chatgpt" ? ["login"] : ["auth", "login", "--claudeai"]);
  let seen = false;
  const watch = (chunk: Buffer) => {
    const url = /https:\/\/\S+/.exec(chunk.toString("utf8"))?.[0];
    if (url && !seen) {
      seen = true;
      onUrl(url);
    }
  };
  child.stdout!.on("data", watch);
  child.stderr!.on("data", watch);
  child.stdin!.end();
  const done = new Promise<boolean>((resolve) => {
    child.on("error", () => resolve(false));
    child.on("close", async () => resolve(await signedIn(p, command)));
  });
  return { done, cancel: () => child.kill() };
}

/** The element index range a request covers, first to last selected element. */
function range(doc: ScriptDocument, ids: string[]): [number, number] {
  const idx = ids.map((id) => doc.indexOf(id)).filter((i) => i >= 0);
  if (!idx.length) throw new Error("The selected lines are no longer in the script.");
  return [Math.min(...idx), Math.max(...idx) + 1];
}

/** What the AI is told: the request, the selected lines with their ids, and where they sit. */
export function askPrompt(doc: ScriptDocument, req: AskRequest): string {
  const [start, end] = range(doc, req.ids);
  const first = doc.script.elements[start];
  let where = "before the first scene";
  let sceneRef = "";
  try {
    const sc = resolveScene(doc, first.id);
    where = `scene ${sc.number}, ${sc.heading} (p.${sc.page}, ${formatEighths(sc.eighths)} pages)`;
    sceneRef = sc.number;
  } catch {
    /* before the first scene */
  }
  const count = end - start;
  return [
    `The writer selected ${count === 1 ? "a line" : `${count} lines`} in the Scriptwright editor (${where}) and asked:`,
    "",
    `"${req.instruction.trim()}"`,
    "",
    "Selected:",
    describeElements(doc, start, end),
    "",
    "The script is already open in the editor. Make the change with the scriptwright tools (update_element, replace, insert, delete), addressing the ids above.",
    `Change only the selected lines; you may read around them for context${sceneRef ? ` (read_script with scene: "${sceneRef}")` : ""}.`,
    "Write in correct screenplay format; formatting_guide has the rules if you need them.",
    "Pass why with every edit, one short line. The writer reviews each edit as a suggestion, so don't ask questions: if the request can't be done, make no edits and say why.",
    "Finish with one short sentence saying what you changed.",
  ].join("\n");
}

/** Progress shown while the AI works, from the tool it just called. */
function progress(tool: string): string {
  const name = tool.replace(/^mcp__scriptwright__/, "");
  if (["read_script", "read_pages", "script_overview", "editor_context", "report", "check_script", "list_drafts", "compare_draft", "formatting_guide"].includes(name)) return "Reading the script…";
  if (name.startsWith("library_")) return "Looking at reference scripts…";
  if (["update_element", "replace", "insert", "delete", "move_scene", "rename_character", "restore_draft"].includes(name)) return "Editing…";
  return "Working…";
}

/**
 * Claude's model for editor requests. Passed explicitly so a different default
 * in the writer's own Claude Code settings doesn't apply here. ChatGPT uses
 * the default for the writer's ChatGPT plan.
 */
export const ASK_MODEL = process.env.SCRIPTWRIGHT_CLAUDE_MODEL || "claude-opus-5-5";

/** A failure that signing in fixes. */
export const isSignInError = (detail: string) => /not logged in|\/login|codex login|invalid api key|authenticat|unauthori[sz]ed|401|sign in/i.test(detail);

/**
 * The environment for the CLIs. When Scriptwright itself was started from
 * inside a Claude Code session, drop that session's variables so the child
 * runs as a separate session; the writer's own sign-in settings stay.
 */
function childEnv(): NodeJS.ProcessEnv {
  if (process.env.CLAUDECODE !== "1") return process.env;
  const keep = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]);
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => keep.has(k) || !/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID$)/.test(k)));
}

/** Tools the AI may not use for an editor request: it works on the open script only. */
const BLOCKED = ["open_script", "save", "export", "settings", "title_page"];

/** Command-line arguments for one request. */
function argsFor(p: Provider, opts: { mcpUrl: string; workDir: string; model?: string }): string[] {
  if (p === "claude") {
    return [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--mcp-config", join(opts.workDir, "mcp.json"),
      "--strict-mcp-config",
      "--tools", "",
      "--allowedTools", "mcp__scriptwright",
      "--disallowedTools", ...BLOCKED.map((t) => `mcp__scriptwright__${t}`),
      "--permission-mode", "dontAsk",
      "--no-session-persistence",
      "--model", opts.model ?? ASK_MODEL,
    ];
  }
  // Codex: the writer's own Codex settings are ignored (sign-in still applies),
  // nothing can write to disk, and Scriptwright's tools run without asking.
  return [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox", "read-only",
    "--cd", opts.workDir,
    "-c", `mcp_servers.scriptwright.url=${JSON.stringify(opts.mcpUrl)}`,
    "-c", "mcp_servers.scriptwright.required=true",
    "-c", 'mcp_servers.scriptwright.default_tools_approval_mode="approve"',
    "-c", `mcp_servers.scriptwright.disabled_tools=${JSON.stringify(BLOCKED)}`,
    ...(opts.model ? ["--model", opts.model] : []),
    "-",
  ];
}

type Event = {
  type?: string;
  // Claude Code (stream-json)
  subtype?: string;
  result?: string;
  is_error?: boolean;
  message?: string | { content?: Array<{ type: string; name?: string; text?: string }> };
  // Codex (--json)
  item?: { type?: string; tool?: string; text?: string; message?: string; status?: string; error?: { message?: string } };
  error?: { message?: string };
};

/**
 * One request at a time. The writer can stop it; it stops by itself after
 * ten minutes.
 */
export class AskRunner {
  private child: ChildProcess | null = null;
  private seq = 0;
  status: AskStatus | null = null;
  onStatus: (s: AskStatus) => void = () => {};

  get busy(): boolean {
    return !!this.child;
  }

  private set(patch: Partial<AskStatus>) {
    if (!this.status) return;
    this.status = { ...this.status, ...patch };
    this.onStatus(this.status);
  }

  /**
   * Start a request. `workDir` is the AI's working directory: empty but for
   * its MCP config and the agent guide (AGENTS.md / CLAUDE.md), so no project
   * settings or files come along.
   */
  async start(opts: { provider: Provider; command: string; prompt: string; instruction: string; ids: string[]; mcpUrl: string; workDir: string; model?: string }): Promise<void> {
    const name = PROVIDERS[opts.provider].name;
    if (this.child) throw new Error(`${name} is still working on the last request.`);
    await mkdir(opts.workDir, { recursive: true });
    await writeFile(join(opts.workDir, "mcp.json"), JSON.stringify({ mcpServers: { scriptwright: { type: "http", url: opts.mcpUrl } } }, null, 2));
    await writeFile(join(opts.workDir, opts.provider === "chatgpt" ? "AGENTS.md" : "CLAUDE.md"), agentsMd());
    const child = launch(opts.command, argsFor(opts.provider, opts), { cwd: opts.workDir });
    this.child = child;
    this.status = { id: ++this.seq, provider: opts.provider, instruction: opts.instruction, state: "running", detail: `Starting ${name}…`, ids: opts.ids };
    this.onStatus(this.status);

    let summary = "";
    let failed = "";
    let lastError = "";
    let finished = false;
    let stderr = "";
    let buffer = "";
    const handle = (ev: Event) => {
      // Claude Code
      if (ev.type === "assistant" && typeof ev.message === "object") {
        for (const block of ev.message.content ?? []) {
          if (block.type === "tool_use" && block.name) this.set({ detail: progress(block.name) });
          if (block.type === "text" && block.text?.trim()) summary = block.text.trim();
        }
      } else if (ev.type === "result") {
        finished = true;
        if (ev.is_error || (ev.subtype && ev.subtype !== "success")) failed = ev.result || ev.subtype || `${name} stopped with an error`;
        else if (ev.result?.trim()) summary = ev.result.trim();
      }
      // Codex
      else if ((ev.type === "item.started" || ev.type === "item.completed") && ev.item) {
        const it = ev.item;
        if (it.type === "mcp_tool_call" && it.tool && ev.type === "item.started") this.set({ detail: progress(it.tool) });
        if (it.type === "agent_message" && ev.type === "item.completed" && it.text?.trim()) summary = it.text.trim();
        if (it.type === "error" && it.message) lastError = it.message;
      } else if (ev.type === "turn.completed") finished = true;
      else if (ev.type === "turn.failed") failed = ev.error?.message || `${name} stopped with an error`;
      else if (ev.type === "error" && typeof ev.message === "string") lastError = ev.message;
    };
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          handle(JSON.parse(line));
        } catch {
          /* not an event */
        }
      }
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (c: string) => (stderr = (stderr + c).slice(-2000)));
    const timer = setTimeout(() => this.stop("Stopped after 10 minutes"), 10 * 60_000);
    timer.unref();

    child.stdin!.on("error", () => {});
    child.stdin!.end(opts.prompt);
    child.on("error", (e) => {
      failed = `Could not start ${name}: ${e.message}`;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      this.child = null;
      if (this.status?.state === "stopped") return this.onStatus(this.status);
      const lastLine = stderr.trim().split("\n").pop()?.trim();
      if (failed || code || !finished) this.set({ state: "failed", detail: failed || lastError || lastLine || `${name} exited with code ${code}` });
      else this.set({ state: "done", detail: summary || "Done." });
    });
  }

  stop(reason = "Stopped") {
    if (!this.child) return;
    this.set({ state: "stopped", detail: reason });
    this.child.kill();
  }
}

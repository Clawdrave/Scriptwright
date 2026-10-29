import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from "electron";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { dirname, join, basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptSession } from "../session.js";
import { type Format } from "../io.js";
import { type ElementType, REVISION_ORDER, type TitleEntry, makeElement } from "../model.js";
import type { DocumentChange } from "../document.js";
import type { EditorContext } from "../mcp/tools.js";
import { applyEditorOp, completions, type EditorOp } from "./editops.js";
import { EDITOR_FORMATS, editorState } from "./state.js";
import { LiveMcp } from "./live.js";
import { Review } from "../review.js";
import { type Update, findUpdate, installUpdate } from "./update.js";
import { type DraftInfo, compareScripts, draftStore, restoreScript } from "../drafts.js";
import { type AskRequest, AskRunner, PROVIDERS, type Provider, askPrompt, findCommand, isSignInError, resolveLocated, signIn, signedIn } from "./ask.js";
import { Library } from "../library.js";
import { skillMd } from "../agentdocs.js";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const rendererDir = join(here, "renderer");
const brandDir = join(here, "..", "..", "assets", "brand");
const appIcon = () => nativeImage.createFromPath(join(brandDir, process.platform === "win32" ? "icon.ico" : "png/icon-512.png"));
const VERSION = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")).version as string;

app.setName("Scriptwright");
if (process.platform === "win32") app.setAppUserModelId("app.scriptwright.editor");
const configPath = () => join(app.getPath("userData"), "settings.json");
/** Where `npm run dist` puts new builds (recorded at build time), for updates. */
const BUILD_INFO = (() => {
  try {
    return JSON.parse(readFileSync(join(here, "..", "build-info.json"), "utf8")) as { updateDir?: string };
  } catch {
    return {};
  }
})();
/** Test mode: dialogs are answered by the test runner instead of the user. */
const TEST = process.env.SCRIPTWRIGHT_TEST === "1";

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.SCRIPTWRIGHT_USER_DATA) app.setPath("userData", resolve(process.env.SCRIPTWRIGHT_USER_DATA));

let win: BrowserWindow | null = null;
let session: ScriptSession | null = null;
/** Claude's edits awaiting review in the open script. */
let review: Review | null = null;
let unsubscribe: (() => void) | null = null;
let watcher: FSWatcher | null = null;
let saveTimer: NodeJS.Timeout | null = null;
let editorContext: EditorContext | null = null;
/** True while applying the renderer's own typing, so we don't echo text back. */
let typingFromEditor = false;
const mainErrors: string[] = [];

process.on("uncaughtException", (e) => {
  mainErrors.push(String(e?.stack ?? e));
  console.error(e);
});
process.on("unhandledRejection", (e) => {
  mainErrors.push(String((e as Error)?.stack ?? e));
  console.error(e);
});

const live = new LiveMcp({
  get: () => session,
  open: async (path, create) => {
    await openScript(path, create);
    return session!;
  },
  editorContext: () => editorContext,
  reveal: (id) => win?.webContents.send("reveal", id),
  review: () => ({ pending: review?.pending.length ?? 0, notes: review?.takeNotes() ?? [] }),
  beforeEdit: async (s) => {
    // A new round of the AI's edits starts with a draft of the script before it.
    const now = Date.now();
    if (now - lastClaudeEdit > 10 * 60_000) await saveDraft(`Before ${aiName()}'s edits`, "auto", s).catch(() => {});
    lastClaudeEdit = now;
  },
  library: () => library,
});
/** When Claude last edited through MCP, for the automatic draft before a new round. */
let lastClaudeEdit = 0;

// ───────────────────────── dialogs (stubbable in tests) ─────────────────────────

const answers: unknown[] = [];
const dialogs = {
  save: (opts: SaveDialogOptions) => (TEST ? Promise.resolve((answers.shift() as Electron.SaveDialogReturnValue) ?? { canceled: true, filePath: "" }) : dialog.showSaveDialog(win!, opts)),
  open: (opts: OpenDialogOptions) => (TEST ? Promise.resolve((answers.shift() as Electron.OpenDialogReturnValue) ?? { canceled: true, filePaths: [] }) : dialog.showOpenDialog(win!, opts)),
  message: (opts: MessageBoxOptions) =>
    TEST ? Promise.resolve((answers.shift() as Electron.MessageBoxReturnValue) ?? { response: opts.cancelId ?? 0, checkboxChecked: false }) : dialog.showMessageBox(win!, opts),
  error: (title: string, content: string) => {
    if (TEST) mainErrors.push(`${title}: ${content}`);
    else dialog.showErrorBox(title, content);
  },
};

// ───────────────────────── config ─────────────────────────

interface Config {
  lastFile?: string;
  recent?: string[];
  /** The AI the writer chose for Ask (unset until the welcome is answered). */
  ai?: Provider;
  /** Folder of reference screenplays for the library tools. */
  libraryDir?: string;
  /** Codex / Claude Code where the writer pointed Scriptwright at it (AI › Locate). */
  aiPaths?: Partial<Record<Provider, string>>;
}

function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(configPath(), "utf8"));
  } catch {
    return {};
  }
}

function writeConfig(patch: Config) {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ ...readConfig(), ...patch }, null, 2));
}

// ───────────────────────── document ─────────────────────────

function push(change?: DocumentChange) {
  if (!session || !win) return;
  const elements = !(typingFromEditor && change?.kind === "edit");
  win.webContents.send("state", editorState(session, { elements, change, review }));
  updateTitle();
}

function updateTitle() {
  if (!win || !session) return;
  const dirty = session.doc.modified && !session.autosaves ? " •" : "";
  win.setTitle(`${basename(session.path)}${dirty} — Scriptwright`);
}

function scheduleSave() {
  if (!session?.autosaves) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    session?.save().catch((e) => dialogs.error("Autosave failed", String(e)));
  }, 400);
}

async function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (session?.autosaves) await session.save();
  }
}

async function openScript(path: string, create = false) {
  await flushSave();
  const next = await ScriptSession.open(path, { create });
  if (!next.doc.script.elements.length) {
    next.doc.script.elements.push(makeElement("scene_heading", ""));
    next.doc.invalidate();
  }
  unsubscribe?.();
  watcher?.close();
  review?.dispose();
  session = next;
  // The review listens first, so each state push already includes its changes.
  review = new Review(session.doc);
  unsubscribe = session.doc.onChange((change) => push(change));
  let debounce: NodeJS.Timeout | null = null;
  try {
    watcher = watch(session.path, () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        session?.syncFromDisk().catch(() => {});
      }, 200);
    });
  } catch {
    watcher = null;
  }
  const recent = [session.path, ...(readConfig().recent ?? []).filter((p) => p !== session!.path)].slice(0, 10);
  writeConfig({ lastFile: session.path, recent });
  app.addRecentDocument(session.path);
  push({ kind: "replace", source: "system", ids: [] });
  draftStore(session.path).onChange = () => pushDrafts();
  lastClaudeEdit = 0;
  pushDrafts();
  buildMenu();
}

function defaultScriptPath(): string {
  const dir = join(app.getPath("documents"), "Scriptwright");
  mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const p = join(dir, n === 1 ? "Untitled.fountain" : `Untitled ${n}.fountain`);
    if (!existsSync(p)) return p;
  }
}

const FILTERS = [
  { name: "Screenplays", extensions: ["fountain", "fadein", "fdx", "pdf", "txt"] },
  { name: "All files", extensions: ["*"] },
];

// ───────────────────────── commands ─────────────────────────

async function cmdNew() {
  if (!(await confirmDiscard())) return;
  const res = await dialogs.save({ title: "New script", defaultPath: defaultScriptPath(), filters: [{ name: "Fountain", extensions: ["fountain"] }] });
  if (res.canceled || !res.filePath) return;
  const path = res.filePath.toLowerCase().endsWith(".fountain") ? res.filePath : `${res.filePath}.fountain`;
  if (existsSync(path)) return dialogs.error("New script", `${basename(path)} already exists. Use Open to edit it.`);
  await openScript(path, true).catch((e) => dialogs.error("Could not create script", String(e)));
}

async function cmdOpen(path?: string) {
  if (!(await confirmDiscard())) return;
  if (!path) {
    const res = await dialogs.open({ properties: ["openFile"], filters: FILTERS });
    if (res.canceled || !res.filePaths[0]) return;
    path = res.filePaths[0];
  }
  await openScript(path).catch((e) => dialogs.error("Could not open", String(e instanceof Error ? e.message : e)));
}

async function cmdSave() {
  if (!session) return;
  if (session.autosaves) {
    await flushSave();
    await session.save();
    win?.webContents.send("toast", "Saved");
    return;
  }
  const choice = await dialogs.message({
    type: "question",
    buttons: ["Save as Fountain…", `Overwrite ${basename(session.path)}`, "Cancel"],
    defaultId: 0,
    cancelId: 2,
    message: `${basename(session.path)} is a ${session.format} file.`,
    detail:
      "Scriptwright doesn't keep every detail of this format (revision colours, tags, alternates). Saving as Fountain keeps everything Scriptwright knows; overwriting may drop data the original app stored. A .bak copy is kept either way.",
  });
  if (choice.response === 0) return cmdSaveAs();
  if (choice.response === 1) {
    await session.save({ overwrite: true }).catch((e) => dialogs.error("Save failed", String(e)));
    win?.webContents.send("toast", "Saved");
  }
  updateTitle();
}

async function cmdSaveAs() {
  if (!session) return;
  const res = await dialogs.save({
    defaultPath: session.path.replace(/\.[^.\\/]+$/, ".fountain"),
    filters: [{ name: "Fountain", extensions: ["fountain"] }],
  });
  if (res.canceled || !res.filePath) return;
  const path = res.filePath.toLowerCase().endsWith(".fountain") ? res.filePath : `${res.filePath}.fountain`;
  await flushSave();
  try {
    await session.save({ path, format: "fountain", overwrite: true });
    await openScript(session.path);
  } catch (e) {
    dialogs.error("Save failed", String(e));
  }
}

async function cmdExport(format: Format) {
  if (!session) return;
  const res = await dialogs.save({
    defaultPath: session.path.replace(/\.[^.\\/]+$/, `.${format}`),
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  });
  if (res.canceled || !res.filePath) return;
  const path = res.filePath.toLowerCase().endsWith(`.${format}`) ? res.filePath : `${res.filePath}.${format}`;
  try {
    await session.save({ path, format, overwrite: true, rebind: false });
    win?.webContents.send("toast", `Exported ${basename(path)}`);
    if (format === "pdf" && !TEST) shell.openPath(path);
  } catch (e) {
    dialogs.error("Export failed", String(e));
  }
}

async function confirmDiscard(): Promise<boolean> {
  if (!session || session.autosaves || !session.doc.modified) return true;
  const r = await dialogs.message({
    type: "warning",
    buttons: ["Save as Fountain…", "Discard changes", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    message: `Save changes to ${basename(session.path)}?`,
  });
  if (r.response === 0) {
    await cmdSaveAs();
    return !session.doc.modified;
  }
  return r.response === 1;
}

/** Remove every revision mark (e.g. when a new draft is locked). */
function clearRevisionMarks() {
  if (!session) return;
  const marked = session.doc.script.elements.filter((e) => e.revised);
  if (!marked.length) return;
  const revision = session.doc.script.settings.revision;
  session.doc.transact("Clear revision marks", "user", (tx) => {
    // Updates in revision mode mark what they touch, so switch it off meanwhile.
    if (revision) tx.settings({ revision: null });
    for (const el of marked) tx.updateRevision(el.id, undefined);
    if (revision) tx.settings({ revision });
  });
  scheduleSave();
}

function setSetting(patch: Record<string, unknown>) {
  if (!session) return;
  session.doc.transact("Change settings", "user", (tx) => tx.settings(patch));
  scheduleSave();
  buildMenu();
}

interface ReviewAction {
  do: "accept" | "reject";
  /** Suggestion ids; all when omitted. */
  ids?: number[];
  /** Why the writer rejected it, passed on to Claude. */
  reason?: string;
}

function reviewAction(a: ReviewAction) {
  if (!review) return;
  if (a.do === "accept") review.accept(a.ids);
  else review.reject(a.ids, a.reason?.trim() || undefined);
  push();
  scheduleSave();
}

// ───────────────────────── drafts ─────────────────────────

/** Tell the editor the draft list changed. */
async function pushDrafts() {
  if (!session || !win) return;
  win.webContents.send("drafts", await draftStore(session.path).list());
}

async function saveDraft(name: string, by: DraftInfo["by"], s = session): Promise<DraftInfo | null> {
  if (!s) return null;
  await flushSave();
  return draftStore(s.path).save(s.doc.script, name, by);
}

interface DraftAction {
  do: "list" | "save" | "compare" | "restore" | "delete";
  id?: string;
  name?: string;
}

async function draftAction(a: DraftAction) {
  if (!session) return null;
  const store = draftStore(session.path);
  if (a.do === "list") return store.list();
  if (a.do === "save") {
    const d = await saveDraft(a.name?.trim() || `Draft ${(await store.list()).filter((x) => x.by !== "auto").length + 1}`, "user");
    win?.webContents.send("toast", `Saved draft "${d!.name}"`);
    return d;
  }
  const d = await store.find(a.id ?? "");
  if (a.do === "compare") return { draft: d, ...compareScripts(await store.load(d), session.doc.script) };
  if (a.do === "restore") {
    const target = await store.load(d);
    await saveDraft(`Before restoring "${d.name}"`, "auto");
    const n = restoreScript(session.doc, target, `Restore draft "${d.name}"`, "user");
    scheduleSave();
    win?.webContents.send("toast", n ? `Restored "${d.name}" (Ctrl+Z undoes it)` : `The script already matches "${d.name}"`);
    return n;
  }
  if (a.do === "delete") {
    const r = await dialogs.message({ type: "warning", buttons: ["Delete draft", "Cancel"], defaultId: 1, cancelId: 1, message: `Delete the draft "${d.name}"?`, detail: "Its file is removed from the drafts folder. This can't be undone." });
    if (r.response !== 0) return false;
    await store.remove(d);
    return true;
  }
  return null;
}

// ───────────────────────── the AI (ChatGPT or Claude) ─────────────────────────

/** Which AI the writer uses: their choice, else ChatGPT (it ships with Scriptwright). */
function provider(): Provider {
  const env = process.env.SCRIPTWRIGHT_AI as Provider | undefined;
  return readConfig().ai ?? (env && env in PROVIDERS ? env : "chatgpt");
}
const aiName = () => PROVIDERS[provider()].name;

/** Where each provider's program is (looked up once; again when the setup dialog opens). */
const commands: Partial<Record<Provider, string | null>> = {};
function command(p: Provider): string | null {
  if (!(p in commands)) commands[p] = findCommand(p, readConfig().aiPaths?.[p]);
  return commands[p]!;
}

/** Sign-in state per provider, refreshed when the setup dialog opens and after signing in. */
const signedInState: Partial<Record<Provider, boolean>> = {};
let signingIn: { provider: Provider; url?: string; cancel: () => void } | null = null;

export interface AiStatus {
  provider: Provider;
  name: string;
  /** No choice made yet: the editor shows the welcome. */
  firstRun: boolean;
  signingIn: Provider | null;
  signInUrl?: string;
  providers: Record<Provider, { name: string; app: string; installed: boolean; signedIn: boolean | null }>;
}

function aiStatus(): AiStatus {
  const env = process.env.SCRIPTWRIGHT_AI;
  return {
    provider: provider(),
    name: aiName(),
    firstRun: !readConfig().ai && !env,
    signingIn: signingIn?.provider ?? null,
    signInUrl: signingIn?.url,
    providers: Object.fromEntries(
      (Object.keys(PROVIDERS) as Provider[]).map((p) => [p, { ...PROVIDERS[p], installed: !!command(p), signedIn: signedInState[p] ?? null }]),
    ) as AiStatus["providers"],
  };
}

function pushAi() {
  win?.webContents.send("ai", aiStatus());
  buildMenu();
}

async function refreshSignIn() {
  for (const p of Object.keys(commands) as Provider[]) delete commands[p];
  await Promise.all(
    (Object.keys(PROVIDERS) as Provider[]).map(async (p) => {
      const cmd = command(p);
      signedInState[p] = cmd ? await signedIn(p, cmd) : false;
    }),
  );
  pushAi();
}

function useProvider(p: Provider) {
  writeConfig({ ai: p });
  pushAi();
}

/** Sign in through the browser; the setup dialog shows progress and a link. */
async function startSignIn(p: Provider) {
  const cmd = command(p);
  if (!cmd) return;
  signingIn?.cancel();
  const run = signIn(p, cmd, (url) => {
    if (signingIn?.provider === p) {
      signingIn.url = url;
      pushAi();
    }
  });
  signingIn = { provider: p, cancel: run.cancel };
  pushAi();
  const ok = await run.done;
  if (signingIn?.provider !== p) return;
  signingIn = null;
  signedInState[p] = ok;
  pushAi();
  win?.webContents.send("toast", ok ? `Signed in to ${PROVIDERS[p].name}` : `Not signed in to ${PROVIDERS[p].name}`);
}

const asker = new AskRunner();
asker.onStatus = (st) => {
  win?.webContents.send("ask", { ...st, name: PROVIDERS[st.provider].name });
  buildMenu();
  // Not signed in: open the setup dialog, which offers to sign in.
  if (st.state === "failed" && isSignInError(st.detail)) {
    signedInState[st.provider] = false;
    pushAi();
    win?.webContents.send("ai-setup", { reason: `Sign in to ${PROVIDERS[st.provider].name} to use Ask.` });
  }
};

async function askAi(req: AskRequest) {
  if (!session || !req.instruction.trim()) return;
  const p = provider();
  const name = PROVIDERS[p].name;
  if (asker.busy) return dialogs.message({ type: "info", message: `${PROVIDERS[asker.status!.provider].name} is still working on your last request.`, detail: "Wait for it to finish, or stop it from the toolbar." });
  let prompt: string;
  try {
    prompt = askPrompt(session.doc, req);
  } catch (e) {
    return dialogs.error(`Ask ${name}`, String(e instanceof Error ? e.message : e));
  }
  const cmd = command(p);
  if (!cmd) {
    // The setup dialog says how to install it, or lets the writer locate it.
    win?.webContents.send("ai-setup", { reason: `Scriptwright couldn't find ${PROVIDERS[p].app} on this computer.` });
    return;
  }
  if (!live.port) return dialogs.error(`Ask ${name}`, "The live MCP server isn't running. Restart Scriptwright and try again.");
  await saveDraft(`Before ${name}: ${req.instruction.trim().slice(0, 50)}`, "auto");
  lastClaudeEdit = Date.now();
  await asker
    .start({ provider: p, command: cmd, prompt, instruction: req.instruction.trim(), ids: req.ids, mcpUrl: live.url, workDir: join(app.getPath("userData"), p === "chatgpt" ? "codex" : "claude") })
    .catch((e) => dialogs.error(`Ask ${name}`, String(e instanceof Error ? e.message : e)));
}

/** Point Scriptwright at Codex or Claude Code when it isn't found by itself. */
async function locate(p: Provider) {
  const app = PROVIDERS[p].app;
  const res = await dialogs.open({ title: `Locate ${app}`, properties: ["openFile"], filters: [{ name: app, extensions: ["exe", "cmd", "js"] }] });
  if (res.canceled || !res.filePaths[0]) return;
  const file = resolveLocated(p, res.filePaths[0]);
  if (!file) return dialogs.error(`Locate ${app}`, `${basename(res.filePaths[0])} doesn't look like ${app}. Choose ${p === "chatgpt" ? "codex.exe or codex.cmd" : "claude.exe or claude.cmd"}.`);
  writeConfig({ aiPaths: { ...readConfig().aiPaths, [p]: file } });
  await refreshSignIn();
}

/** Put the Scriptwright skill where Claude Code finds it. */
async function installSkill() {
  const dir = join(app.getPath("home"), ".claude", "skills", "scriptwright");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), skillMd());
  win?.webContents.send("toast", `Installed the Scriptwright skill for Claude Code (${dir})`);
}

// ───────────────────────── script library ─────────────────────────

function libraryLabel(): string {
  if (!library) return "No library folder yet";
  const st = library.status();
  return st.indexing ? `Importing ${st.indexed} of ${st.total}…` : `${st.indexed} scripts in ${basename(library.dir)}`;
}

let library: Library | null = null;

function openLibrary(dir: string | undefined) {
  library = null;
  if (!dir) return;
  const cache = join(app.getPath("userData"), "library", createHash("sha1").update(dir.toLowerCase()).digest("hex").slice(0, 10));
  library = new Library(dir, cache);
  library.onProgress = (st) => {
    win?.webContents.send("toast", st.indexing ? `Importing the script library: ${st.indexed} of ${st.total}` : `Script library ready: ${st.indexed} scripts`);
    buildMenu();
  };
  library.index().catch((e) => dialogs.error("Script library", String(e instanceof Error ? e.message : e)));
}

async function chooseLibrary() {
  const res = await dialogs.open({ title: "Choose your script library folder", properties: ["openDirectory"] });
  if (res.canceled || !res.filePaths[0]) return;
  writeConfig({ libraryDir: res.filePaths[0] });
  openLibrary(res.filePaths[0]);
  buildMenu();
}

// ───────────────────────── updates ─────────────────────────

let update: Update | null = null;

/** Look for a newer build; the toolbar offers it. Manual checks always answer. */
async function checkForUpdate(manual = false) {
  const dir = process.env.SCRIPTWRIGHT_UPDATE_DIR ?? (app.isPackaged ? BUILD_INFO.updateDir : undefined);
  if (!dir) {
    if (manual) dialogs.message({ type: "info", message: "Updates come from new builds", detail: "Run npm run dist in the Scriptwright folder; installed copies pick up the new build automatically." });
    return;
  }
  update = await findUpdate(dir, VERSION).catch(() => null);
  win?.webContents.send("update", update ? { version: update.version } : null);
  if (manual && !update) dialogs.message({ type: "info", message: `Scriptwright ${VERSION} is up to date.` });
}

/** For people who use an AI app themselves (Claude Code, Codex) and want it to edit here. */
function connectInfo() {
  const claude = `claude mcp add --scope user --transport http scriptwright-live ${live.url}`;
  const codex = `[mcp_servers.scriptwright]\nurl = "${live.url}"`;
  dialogs
    .message({
      type: "info",
      buttons: ["Copy Claude Code command", "Copy Codex config", "Close"],
      cancelId: 2,
      message: "Connect an AI app to this editor",
      detail: `Scriptwright serves the open script at\n${live.url}\n\nClaude Code (one time):\n${claude}\n\nCodex (add to ~/.codex/config.toml):\n${codex}\n\nTheir edits appear here live as suggestions to review. ${live.clients} app(s) connected.`,
    })
    .then((r) => {
      if (r.response === 0) clipboard.writeText(claude);
      if (r.response === 1) clipboard.writeText(codex);
    });
}

function showAbout() {
  dialogs.message({
    type: "none",
    icon: nativeImage.createFromPath(join(brandDir, "png", "icon-128.png")),
    title: "About Scriptwright",
    message: `Scriptwright ${VERSION}`,
    detail: [
      "Screenwriting, with a co-writer.",
      "",
      "Industry-standard screenplay formatting and pagination, with a live MCP server so Claude can write alongside you.",
      "",
      "Courier Prime © The Courier Prime Project Authors (SIL Open Font License).",
      "Character names and pagination rules from Trelby (GPL-2.0).",
      "",
      `Live MCP: ${live.url}`,
    ].join("\n"),
    buttons: ["OK"],
  });
}

// ───────────────────────── menus ─────────────────────────


export const TYPE_KEYS: Array<[string, ElementType]> = [
  ["Scene Heading", "scene_heading"],
  ["Action", "action"],
  ["Character", "character"],
  ["Parenthetical", "parenthetical"],
  ["Dialogue", "dialogue"],
  ["Transition", "transition"],
  ["Shot", "shot"],
  ["Centered", "centered"],
  ["Note", "note"],
];

const send = (channel: string, payload?: unknown) => () => win?.webContents.send(channel, payload);

function buildMenu() {
  const s = session?.doc.script.settings;
  const recent = (readConfig().recent ?? []).filter((p) => existsSync(p));
  const template: MenuItemConstructorOptions[] = [
    {
      label: "&File",
      submenu: [
        { id: "new", label: "New…", accelerator: "CmdOrCtrl+N", click: cmdNew },
        { id: "open", label: "Open…", accelerator: "CmdOrCtrl+O", click: () => cmdOpen() },
        {
          id: "recent",
          label: "Open Recent",
          enabled: recent.length > 0,
          submenu: recent.length ? recent.map((p, i) => ({ id: `recent-${i}`, label: basename(p), sublabel: dirname(p), click: () => cmdOpen(p) })) : [{ label: "(none)", enabled: false }],
        },
        { type: "separator" },
        { id: "save", label: "Save", accelerator: "CmdOrCtrl+S", click: cmdSave },
        { id: "save-as", label: "Save As Fountain…", accelerator: "CmdOrCtrl+Shift+S", click: cmdSaveAs },
        { id: "save-draft", label: "Save Draft…", accelerator: "CmdOrCtrl+Shift+D", click: send("save-draft") },
        { id: "show-drafts", label: "Drafts", click: send("show-drafts") },
        {
          label: "Export",
          submenu: [
            { id: "export-pdf", label: "PDF…", accelerator: "CmdOrCtrl+P", click: () => cmdExport("pdf") },
            { id: "export-fdx", label: "Final Draft (.fdx)…", click: () => cmdExport("fdx") },
            { id: "export-fadein", label: "Fade In (.fadein)…", click: () => cmdExport("fadein") },
            { id: "export-fountain", label: "Fountain…", click: () => cmdExport("fountain") },
          ],
        },
        { type: "separator" },
        {
          label: "Script Library",
          submenu: [
            { id: "library-status", label: libraryLabel(), enabled: false },
            { id: "library-choose", label: library ? "Change Folder…" : "Choose Folder…", click: chooseLibrary },
            { id: "library-open", label: "Show Folder", enabled: !!library, click: () => library && shell.openPath(library.dir) },
            { id: "library-reimport", label: "Re-import", enabled: !!library, click: () => library?.index().catch(() => {}) },
          ],
        },
        { id: "reveal-file", label: "Show in Explorer", click: () => session && shell.showItemInFolder(session.path) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { id: "undo", label: "Undo", accelerator: "CmdOrCtrl+Z", click: send("undo") },
        { id: "redo", label: "Redo", accelerator: "CmdOrCtrl+Shift+Z", click: send("redo") },
        { id: "redo-y", label: "Redo", accelerator: "CmdOrCtrl+Y", visible: false, acceleratorWorksWhenHidden: true, click: send("redo") },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { id: "select-all", label: "Select All", accelerator: "CmdOrCtrl+A", click: send("select-all") },
        { type: "separator" },
        { id: "find", label: "Find…", accelerator: "CmdOrCtrl+F", click: send("find") },
      ],
    },
    {
      label: "F&ormat",
      submenu: [
        ...TYPE_KEYS.map(([label, type], i): MenuItemConstructorOptions => ({ id: `type-${type}`, label, accelerator: `CmdOrCtrl+${i + 1}`, click: send("set-type", type) })),
        { type: "separator" },
        { id: "bold", label: "Bold", accelerator: "CmdOrCtrl+B", click: send("emphasis", "b") },
        { id: "italic", label: "Italic", accelerator: "CmdOrCtrl+I", click: send("emphasis", "i") },
        { id: "underline", label: "Underline", accelerator: "CmdOrCtrl+U", click: send("emphasis", "u") },
        { type: "separator" },
        { id: "dual", label: "Dual Dialogue", accelerator: "CmdOrCtrl+D", click: send("toggle-dual") },
      ],
    },
    {
      label: "&Script",
      submenu: [
        { id: "title-page", label: "Title Page…", accelerator: "CmdOrCtrl+Shift+T", click: send("title-page") },
        { id: "insert-note", label: "Insert Note", accelerator: "CmdOrCtrl+Shift+M", click: send("insert-note") },
        { type: "separator" },
        { id: "auto-contd", label: "Automatic (CONT'D)", type: "checkbox", checked: !!s?.autoContd, click: (i) => setSetting({ autoContd: i.checked }) },
        { id: "scene-numbers", label: "Scene Numbers", type: "checkbox", checked: !!s?.sceneNumbers, click: (i) => setSetting({ sceneNumbers: i.checked }) },
        { id: "break-sentences", label: "Break Pages at Sentences", type: "checkbox", checked: !!s?.breakOnSentences, click: (i) => setSetting({ breakOnSentences: i.checked }) },
        { id: "continueds", label: "(CONTINUED) at Scene Breaks", type: "checkbox", checked: !!s?.sceneContinueds, click: (i) => setSetting({ sceneContinueds: i.checked }) },
        { id: "a4", label: "A4 Paper", type: "checkbox", checked: s?.paper === "a4", click: (i) => setSetting({ paper: i.checked ? "a4" : "letter" }) },
        { type: "separator" },
        {
          label: "Revision Mode",
          submenu: [
            { id: "rev-off", label: "Off", type: "radio", checked: !s?.revision, click: () => setSetting({ revision: null }) },
            ...REVISION_ORDER.map((r): MenuItemConstructorOptions => ({
              id: `rev-${r.toLowerCase()}`,
              label: r,
              type: "radio",
              checked: s?.revision === r,
              click: () => setSetting({ revision: r, revisionDate: s?.revision === r ? s.revisionDate : new Date().toISOString().slice(0, 10) }),
            })),
            { type: "separator" },
            { id: "color-pages", label: "Colour Revised Pages in PDF", type: "checkbox", checked: !!s?.colorRevisedPages, click: (i) => setSetting({ colorRevisedPages: i.checked }) },
            { id: "clear-revisions", label: "Clear Revision Marks", click: clearRevisionMarks },
          ],
        },
      ],
    },
    {
      label: "&View",
      submenu: [
        { id: "toggle-sidebar", label: "Toggle Navigator", accelerator: "CmdOrCtrl+\\", click: send("toggle-sidebar") },
        { type: "separator" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { role: "resetZoom" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "&AI",
      submenu: [
        { id: "ask-ai", label: `Ask ${aiName()} About Selection…`, accelerator: "CmdOrCtrl+K", click: send("ask-ai") },
        { id: "stop-ai", label: `Stop ${asker.status ? PROVIDERS[asker.status.provider].name : aiName()}`, enabled: asker.busy, click: () => asker.stop() },
        { type: "separator" },
        { id: "next-change", label: "Next Change", accelerator: "F8", click: send("next-change") },
        { id: "accept-change", label: "Accept Change", accelerator: "CmdOrCtrl+Shift+Y", click: send("review-current", "accept") },
        { id: "reject-change", label: "Reject Change", accelerator: "CmdOrCtrl+Shift+N", click: send("review-current", "reject") },
        { id: "accept-all", label: "Accept All Changes", click: () => reviewAction({ do: "accept" }) },
        { id: "reject-all", label: "Reject All Changes", click: () => reviewAction({ do: "reject" }) },
        { type: "separator" },
        { id: "ai-chatgpt", label: "Use ChatGPT", type: "radio", checked: provider() === "chatgpt", click: () => useProvider("chatgpt") },
        { id: "ai-claude", label: "Use Claude", type: "radio", checked: provider() === "claude", click: () => useProvider("claude") },
        { id: "ai-setup", label: "Sign In and Choose AI…", click: send("ai-setup") },
        { type: "separator" },
        { id: "connect", label: "Connect an AI App…", click: connectInfo },
        { id: "copy-url", label: "Copy Live MCP URL", click: () => clipboard.writeText(live.url) },
        { id: "install-skill", label: "Install Skill for Claude Code", click: () => installSkill().catch((e) => dialogs.error("Install skill", String(e))) },
      ],
    },
    {
      label: "&Help",
      submenu: [
        { id: "check-updates", label: "Check for Updates…", click: () => checkForUpdate(true) },
        { id: "about", label: "About Scriptwright", click: showAbout },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Right-click menu: spelling, clipboard, and element type. */
export function contextTemplate(params: Pick<ContextMenuParams, "misspelledWord" | "dictionarySuggestions" | "editFlags" | "isEditable">): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (params.misspelledWord) {
    for (const s of params.dictionarySuggestions.slice(0, 6)) items.push({ label: s, click: () => win?.webContents.replaceMisspelling(s) });
    if (!params.dictionarySuggestions.length) items.push({ label: "No suggestions", enabled: false });
    items.push({ label: "Add to Dictionary", click: () => win?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    items.push({ type: "separator" });
  }
  items.push(
    { role: "cut", enabled: params.editFlags.canCut },
    { role: "copy", enabled: params.editFlags.canCopy },
    { role: "paste", enabled: params.editFlags.canPaste },
  );
  if (params.isEditable) {
    items.push(
      { type: "separator" },
      { label: `Ask ${aiName()}…`, click: send("ask-ai") },
      { label: "Element", submenu: TYPE_KEYS.map(([label, type]) => ({ label, click: send("set-type", type) })) },
    );
  }
  return items;
}

// ───────────────────────── IPC ─────────────────────────

function registerIpc() {
  ipcMain.handle("state", () => (session ? editorState(session, { elements: true, review }) : null));
  ipcMain.handle("review", (_e, action: ReviewAction) => reviewAction(action));
  ipcMain.handle("drafts", (_e, action: DraftAction) => draftAction(action));
  ipcMain.handle("ask", (_e, req: AskRequest) => askAi(req));
  ipcMain.handle("ai", async (_e, a: { do: "status" | "refresh" | "use" | "signin" | "cancel-signin" | "open-url" | "locate"; provider?: Provider }) => {
    if (a.do === "refresh") await refreshSignIn();
    if (a.do === "locate" && a.provider) await locate(a.provider);
    if (a.do === "use" && a.provider) useProvider(a.provider);
    if (a.do === "signin" && a.provider) startSignIn(a.provider);
    if (a.do === "cancel-signin") {
      signingIn?.cancel();
      signingIn = null;
      pushAi();
    }
    if (a.do === "open-url" && signingIn?.url) shell.openExternal(signingIn.url);
    return aiStatus();
  });
  ipcMain.handle("ask-stop", () => asker.stop());
  ipcMain.handle("formats", () => EDITOR_FORMATS);
  ipcMain.handle("live", () => ({ url: live.url, clients: live.clients }));
  ipcMain.handle("op", (_e, op: EditorOp) => {
    if (!session) return {};
    typingFromEditor = op.kind === "setText";
    try {
      return applyEditorOp(session.doc, op);
    } finally {
      typingFromEditor = false;
      scheduleSave();
    }
  });
  ipcMain.handle("undo", () => {
    const e = session?.doc.undo();
    scheduleSave();
    return e ? { label: e.label } : null;
  });
  ipcMain.handle("redo", () => {
    const e = session?.doc.redo();
    scheduleSave();
    return e ? { label: e.label } : null;
  });
  ipcMain.handle("title", (_e, entries?: TitleEntry[]) => {
    if (!session) return [];
    if (entries) {
      session.doc.transact("Edit title page", "user", (tx) => tx.title(entries.filter((t) => t.value.trim())));
      scheduleSave();
    }
    return session.doc.script.title;
  });
  ipcMain.handle("complete", (_e, q: { type: ElementType; text: string; id?: string }) => (session ? completions(session.doc, q.type, q.text, q.id) : []));
  ipcMain.on("context", (_e, ctx: EditorContext) => {
    editorContext = ctx;
  });
  ipcMain.handle("command", (_e, name: string) => {
    if (name === "connect") connectInfo();
    if (name === "install-update" && update) {
      installUpdate(update);
      app.quit();
    }
    if (name === "open") return cmdOpen();
    if (name === "new") return cmdNew();
  });

  if (TEST) {
    ipcMain.handle("test:menu", (_e, id: string) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(id);
      if (!item) throw new Error(`No menu item ${id}`);
      if (!item.enabled) throw new Error(`Menu item ${id} is disabled`);
      // MenuItem.click flips checkbox/radio state itself, as a real click does.
      item.click();
      return { checked: item.checked };
    });
    ipcMain.handle("test:answer", (_e, a: unknown) => answers.push(a));
    ipcMain.handle("test:clear", () => {
      answers.length = 0;
      mainErrors.length = 0;
    });
    ipcMain.handle("test:info", () => ({
      path: session?.path,
      format: session?.format,
      modified: session?.doc.modified,
      title: win?.getTitle(),
      elements: session?.doc.script.elements.length,
      settings: session?.doc.script.settings,
      titlePage: session?.doc.script.title,
      live: { url: live.url, clients: live.clients },
      errors: mainErrors,
      pending: answers.length,
      update: update?.version ?? null,
      ask: asker.status,
      ai: aiStatus(),
      library: library?.status() ?? null,
      context: contextTemplate({ misspelledWord: "teh", dictionarySuggestions: ["the"], editFlags: { canCut: true, canCopy: true, canPaste: true } as ContextMenuParams["editFlags"], isEditable: true }).map((i) => i.label ?? i.role ?? i.type),
    }));
    ipcMain.handle("test:flush", () => flushSave());
  }
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#101223" : "#e9e7e1",
    title: "Scriptwright",
    icon: appIcon(),
    // Claude edits the script while you're in another window; don't let
    // Chromium throttle the editor while it's in the background or covered.
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: true, backgroundThrottling: false },
  });
  win.webContents.session.setSpellCheckerLanguages(["en-US"]);
  win.webContents.on("context-menu", (_e, params) => Menu.buildFromTemplate(contextTemplate(params)).popup({ window: win! }));
  win.on("close", async (e) => {
    if (session && !session.autosaves && session.doc.modified) {
      e.preventDefault();
      if (await confirmDiscard()) {
        session.doc.savedVersion = session.doc.version;
        win?.close();
      }
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  await win.loadURL("app://editor/index.html");
}

/** A script path among command-line arguments (double-clicked files arrive this way). */
function fileArg(argv: string[]): string | undefined {
  return argv.slice(1).find((a) => !a.startsWith("-") && /\.(fountain|fadein|fdx|pdf|txt)$/i.test(a));
}

// One window per user: opening a file from Explorer while the app runs opens
// it in the existing window instead of starting a second copy.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const path = fileArg(argv);
  if (path && path !== session?.path) cmdOpen(path);
});

app.whenReady().then(async () => {
  protocol.handle("app", async (req) => {
    const { pathname } = new URL(req.url);
    const file = join(rendererDir, decodeURIComponent(pathname));
    if (!file.startsWith(rendererDir)) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(res.headers);
    headers.set("cache-control", "no-store");
    return new Response(res.body, { status: res.status, headers });
  });
  registerIpc();
  live.onClientsChanged = (n) => win?.webContents.send("live", { url: live.url, clients: n });
  await live.start(Number(process.env.SCRIPTWRIGHT_PORT ?? 7331)).catch((e) => console.error("Live MCP unavailable:", e));

  const argPath = fileArg(process.argv);
  const last = readConfig().lastFile;
  const startPath = argPath ?? (last && existsSync(last) ? last : defaultScriptPath());
  try {
    await openScript(startPath, startPath.endsWith(".fountain"));
  } catch (e) {
    dialogs.error("Could not open", String(e));
    await openScript(defaultScriptPath(), true);
  }
  openLibrary(process.env.SCRIPTWRIGHT_LIBRARY ?? readConfig().libraryDir);
  buildMenu();
  await createWindow();
  checkForUpdate();
  setInterval(() => checkForUpdate(), 10 * 60_000).unref();
});

let quitting = false;
app.on("before-quit", async (e) => {
  if (quitting || !saveTimer) return;
  e.preventDefault();
  quitting = true;
  await flushSave().catch(() => {});
  app.quit();
});

app.on("will-quit", () => {
  live.stop().catch(() => {});
});

app.on("window-all-closed", () => app.quit());

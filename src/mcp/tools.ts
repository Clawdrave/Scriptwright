import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ScriptSession } from "../session.js";
import { type Format, WRITABLE } from "../io.js";
import { ELEMENT_TYPES, type ElementType, type Script, stripInline, wordCount } from "../model.js";
import { renderPageText } from "../paginate.js";
import { characters, formatEighths, locations } from "../reports.js";
import { serializeFountain } from "../fountain.js";
import type { ReviewNote } from "../review.js";
import {
  checkScript,
  deleteElements,
  describeElements,
  fountainRange,
  insertFountain,
  moveScene,
  renameCharacter,
  replaceRange,
  replaceScene,
  resolveScene,
} from "../edits.js";
import { origins, suggestNames } from "../names.js";
import { compareScripts, describeComparison, draftStore, restoreScript } from "../drafts.js";
import { GUIDE } from "../guide.js";
import { EXAMPLE_KINDS, type Library, formatHits } from "../library.js";

const INSTRUCTIONS = `Scriptwright edits screenplays in industry-standard format.
Call formatting_guide once before writing new material: it has the formatting rules and the workflow.

Workflow:
1. open_script (or the server's startup file), then script_overview for scenes, pages and characters.
2. read_script to see elements as "[id] TYPE: text" lines. Ids address elements in every edit.
3. Write new material as Fountain (scene headings like "INT. KITCHEN - NIGHT", character cues in CAPS
   followed by dialogue lines, (parentheticals) on their own line, blank lines between blocks).
   Use insert / replace / update_element. Each edit reports the new page count.
4. read_pages shows pages exactly as printed, with (MORE)/(CONT'D) and page breaks.
5. check_script finds formatting problems. undo reverts any edit, including yours.
6. In the desktop editor the writer reviews your edits: each one shows as a suggestion they accept or
   reject. Pass why (one short line) with each edit so they know the intent, and call review_feedback
   before another pass to see what they kept, rejected and why.
7. Before a large rewrite, save_draft with a name like "Before tightening act two" so the writer can
   compare_draft and restore_draft later.
8. The writer's script library (library_search, library_examples, library_read) shows how produced
   scripts handle a format question. Use it for reference only; never copy its text into the script.

Do not add (CONT'D) or (MORE) yourself: pagination adds them. Element ids stay stable across edits.
Fountain files save automatically; .fadein/.fdx/.pdf sources need save with a path.`;

const WHY = z.string().optional().describe("One short line telling the writer why you made this change; they see it when reviewing your edit.");

/** Where the tools find the open script: a lone process, or the desktop editor. */
export interface SessionHost {
  get(): ScriptSession | null;
  open(path: string, create?: boolean): Promise<ScriptSession>;
  /** Desktop editor only: what the writer is looking at. */
  editorContext?(): EditorContext | null;
  /** Desktop editor only: scroll to and select an element. */
  reveal?(id: string): void;
  /** Desktop editor only: the writer's decisions on your edits since last asked, and how many still wait. */
  review?(): { pending: number; notes: ReviewNote[] };
  /** Called before each of Claude's edits (the editor saves a draft before a new round of them). */
  beforeEdit?(s: ScriptSession): Promise<void>;
  /** The writer's script library, if they set one up. */
  library?(): Library | null;
}

export interface EditorContext {
  elementId?: string;
  offset?: number;
  selection?: string;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

function pageCount(s: ScriptSession): number {
  return s.doc.pagination().pages.length;
}

function overview(s: ScriptSession): string {
  const doc = s.doc;
  const script: Script = doc.script;
  const pag = doc.pagination();
  const sc = doc.scenes();
  const title = script.title.find((t) => t.key.toLowerCase() === "title")?.value ?? "(untitled)";
  const chars = characters(script, sc).slice(0, 25);
  const lines = [
    `${title.replace(/\n/g, " ")} — ${s.path} (${s.format}${s.autosaves ? ", autosaves" : ", save explicitly"})`,
    `${pag.pages.length} pages, ${sc.length} scenes, ${wordCount(script)} words, ${script.elements.length} elements`,
    "",
    "Scenes (number, page, length, heading, id):",
    ...sc.map((x) => `  ${x.number.padStart(3)}  p.${String(x.page).padEnd(4)} ${formatEighths(x.eighths).padEnd(6)} ${x.heading}  [${x.id}]${x.synopsis ? ` — ${x.synopsis}` : ""}`),
    "",
    "Characters (speeches, words):",
    ...chars.map((c) => `  ${c.name}: ${c.speeches} speeches, ${c.words} words, ${c.scenes} scenes`),
  ];
  return lines.join("\n");
}

/** Summarize an edit: affected scenes with their pages, and the page-count change. */
function editSummary(s: ScriptSession, before: number, touchedIds: string[], what: string): string {
  const after = pageCount(s);
  const pag = s.doc.pagination();
  const scenes = new Map<string, string>();
  for (const id of touchedIds) {
    if (s.doc.indexOf(id) < 0) continue;
    try {
      const sc = resolveScene(s.doc, id);
      scenes.set(sc.id, `scene ${sc.number} (${sc.heading}) p.${sc.page}, ${formatEighths(sc.eighths)} pages`);
    } catch {
      /* element before the first scene */
    }
  }
  const pages = touchedIds.map((id) => pag.elementPages.get(id)).filter(Boolean) as Array<{ first: number; last: number }>;
  const range = pages.length ? ` on p.${Math.min(...pages.map((p) => p.first))}-${Math.max(...pages.map((p) => p.last))}` : "";
  const delta = after === before ? `still ${after} pages` : `${before} → ${after} pages`;
  return [`${what}${range}. Script: ${delta}.`, ...[...scenes.values()].map((v) => `Now: ${v}`)].join("\n");
}

export function createMcpServer(host: SessionHost): McpServer {
  async function current(): Promise<{ s: ScriptSession; note: string }> {
    const session = host.get();
    if (!session) throw new Error("No script is open. Call open_script with a path (use create: true for a new .fountain file).");
    const note = await session.syncFromDisk();
    return { s: session, note: note ? `${note}\n\n` : "" };
  }

  async function edit(what: (s: ScriptSession) => { ids: string[]; message: string }, why?: string): Promise<ReturnType<typeof text>> {
    const { s, note } = await current();
    await host.beforeEdit?.(s);
    const before = pageCount(s);
    const { ids, message } = s.doc.labelled(why, () => what(s));
    await s.afterEdit();
    const unsaved = s.autosaves ? "" : "\n(Unsaved: this file type is saved only with save.)";
    return text(note + editSummary(s, before, ids, message) + unsaved);
  }

  const server = new McpServer({ name: "scriptwright", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "open_script",
    {
      description: "Open a screenplay (.fountain, .fadein, .fdx, or .pdf to import). Use create: true to start a new .fountain file. Returns an overview.",
      inputSchema: { path: z.string().describe("Absolute path to the script file"), create: z.boolean().optional() },
    },
    async ({ path, create }) => {
      try {
        return text(overview(await host.open(path, create)));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "script_overview",
    { description: "Title, page count, every scene with its number, page, length in eighths and id, and the main characters.", inputSchema: {} },
    async () => {
      try {
        const { s, note } = await current();
        return text(note + overview(s));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "read_script",
    {
      description:
        "Read elements as '[id] TYPE: text' lines (format 'annotated', default) or as plain Fountain. Give scene, or from_scene/to_scene, to read part of the script; with neither, the whole script is returned when it is short enough.",
      inputSchema: {
        scene: z.string().optional().describe("Scene number, heading text, or an element id in the scene"),
        from_scene: z.string().optional(),
        to_scene: z.string().optional(),
        format: z.enum(["annotated", "fountain"]).optional(),
      },
    },
    async ({ scene, from_scene, to_scene, format }) => {
      try {
        const { s, note } = await current();
        const doc = s.doc;
        let start = 0;
        let end = doc.script.elements.length;
        if (scene) {
          const sc = resolveScene(doc, scene);
          [start, end] = [sc.start, sc.end];
        } else if (from_scene || to_scene) {
          if (from_scene) start = resolveScene(doc, from_scene).start;
          if (to_scene) end = resolveScene(doc, to_scene).end;
        }
        const whole = start === 0 && end === doc.script.elements.length;
        const body =
          format === "fountain"
            ? whole
              ? serializeFountain(doc.script)
              : fountainRange(doc, start, end)
            : describeElements(doc, start, end);
        const limit = 80_000;
        if (body.length > limit) {
          return text(`${note}${body.slice(0, limit)}\n\n[Truncated at ${limit} characters. Read by scene range with from_scene/to_scene.]`);
        }
        return text(note + (body || "(no elements)"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "read_pages",
    {
      description: "Show pages exactly as they print (monospace, Courier layout), including page numbers, (MORE) and (CONT'D). Use to judge page length and pacing.",
      inputSchema: { from: z.number().int().min(1), to: z.number().int().min(1).optional() },
    },
    async ({ from, to }) => {
      try {
        const { s, note } = await current();
        const pag = s.doc.pagination();
        const last = Math.min(to ?? from, from + 9, pag.pages.length);
        if (from > pag.pages.length) return fail(new Error(`The script has ${pag.pages.length} pages`));
        const out: string[] = [];
        for (let p = from; p <= last; p++) {
          out.push(`──────── page ${p} of ${pag.pages.length} ────────`);
          out.push(renderPageText(pag.pages[p - 1], { sceneNumbers: s.doc.script.settings.sceneNumbers, revisionMarks: true }));
        }
        if ((to ?? from) > last) out.push(`[Shown up to page ${last}; at most 10 pages per call.]`);
        return text(note + out.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "find",
    {
      description: "Search element text. Returns matching elements with id, scene and page.",
      inputSchema: {
        query: z.string(),
        regex: z.boolean().optional(),
        type: z.enum(ELEMENT_TYPES as [ElementType, ...ElementType[]]).optional(),
        character: z.string().optional().describe("Only dialogue spoken by this character"),
      },
    },
    async ({ query, regex, type, character }) => {
      try {
        const { s, note } = await current();
        const re = regex ? new RegExp(query, "i") : null;
        const q = query.toLowerCase();
        const pag = s.doc.pagination();
        const scenes = s.doc.scenes();
        const out: string[] = [];
        let speaker = "";
        for (const [i, el] of s.doc.script.elements.entries()) {
          if (el.type === "character") speaker = stripInline(el.text).replace(/\(.*?\)/g, "").trim().toUpperCase();
          if (type && el.type !== type) continue;
          if (character && (el.type !== "dialogue" || speaker !== character.toUpperCase())) continue;
          const t = stripInline(el.text);
          if (re ? !re.test(t) : !t.toLowerCase().includes(q)) continue;
          const sc = scenes.find((x) => i >= x.start && i < x.end);
          out.push(`[${el.id}] ${el.type} — scene ${sc?.number ?? "-"} p.${pag.elementPages.get(el.id)?.first ?? "-"}: ${t.replace(/\n/g, " ").slice(0, 160)}`);
          if (out.length >= 200) break;
        }
        return text(note + (out.length ? out.join("\n") : "No matches."));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "insert",
    {
      description:
        "Insert new material written as Fountain. Position it with after (element id), before (element id), scene_end (scene number/id), or at 'start'/'end'. Returns new ids and page impact.",
      inputSchema: {
        fountain: z.string(),
        after: z.string().optional(),
        before: z.string().optional(),
        scene_end: z.string().optional(),
        at: z.enum(["start", "end"]).optional(),
        why: WHY,
      },
    },
    async ({ fountain, after, before, scene_end, at, why }) => {
      try {
        return await edit((s) => {
          const els = insertFountain(s.doc, fountain, { after, before, sceneEnd: scene_end, at }, "ai");
          return { ids: els.map((e) => e.id), message: `Inserted ${els.length} element(s): ${els.map((e) => `[${e.id}] ${e.type}`).join(", ")}` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "update_element",
    {
      description: "Change one element's text and/or type (e.g. turn action into a shot). Text uses Fountain inline markup: *italic*, **bold**, _underline_.",
      inputSchema: {
        id: z.string(),
        text: z.string().optional(),
        type: z.enum(ELEMENT_TYPES as [ElementType, ...ElementType[]]).optional(),
        dual: z.boolean().optional().describe("Character cues only: make this the right column of dual dialogue"),
        why: WHY,
      },
    },
    async ({ id, text: t, type, dual, why }) => {
      try {
        return await edit((s) => {
          const was = s.doc.get(id)?.type.replace("_", " ") ?? "line";
          const label = t !== undefined ? `Rewrote ${was}` : type ? `Made ${was} a ${type.replace("_", " ")}` : `Edited ${was}`;
          const el = s.doc.transact(label, "ai", (tx) => tx.update(id, { text: t, type, dual }));
          return { ids: [el.id], message: `Updated [${el.id}] ${el.type}` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "replace",
    {
      description:
        "Replace a whole scene (scene) or an inclusive element range (from_id..to_id) with new Fountain text. For a scene, the heading is kept if your text does not start with one. Empty fountain with a range deletes it.",
      inputSchema: {
        fountain: z.string(),
        scene: z.string().optional(),
        from_id: z.string().optional(),
        to_id: z.string().optional(),
        why: WHY,
      },
    },
    async ({ fountain, scene, from_id, to_id, why }) => {
      try {
        return await edit((s) => {
          const els = scene
            ? replaceScene(s.doc, scene, fountain, "ai")
            : from_id && to_id
              ? replaceRange(s.doc, from_id, to_id, fountain, "ai")
              : (() => {
                  throw new Error("Give scene, or from_id and to_id");
                })();
          return { ids: els.map((e) => e.id), message: `Replaced with ${els.length} element(s)` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "delete",
    {
      description: "Delete elements by ids, an inclusive range (from_id..to_id), or a whole scene.",
      inputSchema: { ids: z.array(z.string()).optional(), from_id: z.string().optional(), to_id: z.string().optional(), scene: z.string().optional(), why: WHY },
    },
    async ({ ids, from_id, to_id, scene, why }) => {
      try {
        return await edit((s) => {
          const n = deleteElements(s.doc, { ids, fromId: from_id, toId: to_id, scene }, "ai");
          return { ids: [], message: `Deleted ${n} element(s)` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "move_scene",
    {
      description: "Move a scene before or after another scene, or to the end. Scene numbers update automatically unless locked.",
      inputSchema: { scene: z.string(), before: z.string().optional(), after: z.string().optional(), to_end: z.boolean().optional(), why: WHY },
    },
    async ({ scene, before, after, to_end, why }) => {
      try {
        return await edit((s) => {
          const id = resolveScene(s.doc, scene).id;
          moveScene(s.doc, scene, { before, after, toEnd: to_end }, "ai");
          return { ids: [id], message: `Moved scene` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "rename_character",
    {
      description: "Rename a character in every cue; with everywhere: true also in action and dialogue (whole words, case preserved).",
      inputSchema: { from: z.string(), to: z.string(), everywhere: z.boolean().optional(), why: WHY },
    },
    async ({ from, to, everywhere, why }) => {
      try {
        return await edit((s) => {
          const n = renameCharacter(s.doc, from, to, everywhere ?? false, "ai");
          if (!n) throw new Error(`No character named ${from.toUpperCase()}`);
          return { ids: [], message: `Renamed in ${n} element(s)` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "report",
    {
      description: "Production reports: scenes (number, page, length in eighths, INT/EXT, location, time, cast), characters (speeches, words, scenes), or locations (scenes and total page length).",
      inputSchema: { kind: z.enum(["scenes", "characters", "locations"]) },
    },
    async ({ kind }) => {
      try {
        const { s, note } = await current();
        const sc = s.doc.scenes();
        let out: string;
        if (kind === "scenes") {
          out = sc.map((x) => `${x.number}\tp.${x.page}\t${formatEighths(x.eighths)}\t${x.interior}\t${x.location}\t${x.time}\t${x.characters.join(", ")}`).join("\n");
          out = `#\tpage\tlength\tI/E\tlocation\ttime\tcast\n${out}`;
        } else if (kind === "characters") {
          out = characters(s.doc.script, sc)
            .map((c) => `${c.name}\t${c.speeches}\t${c.words}\t${c.scenes}\t${c.firstScene}`)
            .join("\n");
          out = `name\tspeeches\twords\tscenes\tfirst scene\n${out}`;
        } else {
          out = locations(sc)
            .map((l) => `${l.location}\t${l.scenes}\t${formatEighths(l.eighths)}\t${l.interiors.join("/")}\t${l.times.join(", ")}`)
            .join("\n");
          out = `location\tscenes\tpages\tI/E\ttimes\n${out}`;
        }
        return text(note + out);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_script",
    { description: "Find formatting problems: cues without dialogue, orphan parentheticals, headings without INT./EXT. or time of day, empty scenes, overlong paragraphs.", inputSchema: {} },
    async () => {
      try {
        const { s, note } = await current();
        const issues = checkScript(s.doc);
        if (!issues.length) return text(note + "No problems found.");
        return text(note + issues.slice(0, 300).map((i) => `${i.severity.toUpperCase()} [${i.id}] ${i.message}`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "undo",
    { description: "Undo the last edit(s), whoever made them.", inputSchema: { steps: z.number().int().min(1).max(50).optional() } },
    async ({ steps }) => {
      try {
        const { s, note } = await current();
        const before = pageCount(s);
        const undone: string[] = [];
        for (let i = 0; i < (steps ?? 1); i++) {
          const e = s.doc.undo();
          if (!e) break;
          undone.push(`${e.label} (${e.source})`);
        }
        if (!undone.length) return text(note + "Nothing to undo.");
        await s.afterEdit();
        return text(`${note}Undid: ${undone.join("; ")}. Script: ${before} → ${pageCount(s)} pages.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "redo",
    { description: "Redo edits undone with undo.", inputSchema: { steps: z.number().int().min(1).max(50).optional() } },
    async ({ steps }) => {
      try {
        const { s, note } = await current();
        const redone: string[] = [];
        for (let i = 0; i < (steps ?? 1); i++) {
          const e = s.doc.redo();
          if (!e) break;
          redone.push(e.label);
        }
        if (!redone.length) return text(note + "Nothing to redo.");
        await s.afterEdit();
        return text(`${note}Redid: ${redone.join("; ")}. Script: ${pageCount(s)} pages.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "history",
    { description: "Recent edits with who made them (user or ai), newest first.", inputSchema: { limit: z.number().int().min(1).max(100).optional() } },
    async ({ limit }) => {
      try {
        const { s, note } = await current();
        const h = s.doc.history(limit ?? 20);
        return text(note + (h.length ? h.map((e) => `#${e.seq} ${e.time} ${e.source}: ${e.label}`).join("\n") : "No edits yet."));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "save_draft",
    {
      description:
        "Save a named copy of the script as it is now (a draft), kept beside the script file. Do this before a large rewrite so the writer can compare and roll back. The writer sees drafts in the editor's Drafts tab.",
      inputSchema: { name: z.string().describe('e.g. "Draft 2" or "Before tightening act two"') },
    },
    async ({ name }) => {
      try {
        const { s, note } = await current();
        const d = await draftStore(s.path).save(s.doc.script, name, "ai");
        return text(`${note}Saved draft "${d.name}" [${d.id}] (${d.pages} pages, ${d.words} words).`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "list_drafts",
    { description: "Saved drafts of the script, newest first, with who saved them (writer, Claude, or automatic before a risky change).", inputSchema: {} },
    async () => {
      try {
        const { s, note } = await current();
        const list = await draftStore(s.path).list();
        if (!list.length) return text(note + "No drafts yet. save_draft makes one.");
        const by = { user: "writer", ai: "Claude", auto: "automatic" };
        return text(note + list.map((d, i) => `${i + 1}. [${d.id}] ${d.name} — ${d.time.slice(0, 16).replace("T", " ")} — ${by[d.by]} — ${d.pages} pages`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "compare_draft",
    {
      description: "What changed between a draft and the current script (or between two drafts), scene by scene, with word-level changes marked {+added+} and [-removed-].",
      inputSchema: {
        draft: z.string().describe("Draft id, name, or number from list_drafts (1 = newest)"),
        with_draft: z.string().optional().describe("Compare against this draft instead of the current script"),
      },
    },
    async ({ draft, with_draft }) => {
      try {
        const { s, note } = await current();
        const store = draftStore(s.path);
        const d = await store.find(draft);
        const other = with_draft ? await store.find(with_draft) : null;
        const to = other ? await store.load(other) : s.doc.script;
        return text(note + describeComparison(compareScripts(await store.load(d), to), `draft "${d.name}"`, other ? `draft "${other.name}"` : "the current script"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "restore_draft",
    {
      description:
        "Make the script match a draft again (text and title page; settings stay). The current version is saved as a draft first, and in the editor each restored line shows as one of your suggestions for the writer to review.",
      inputSchema: { draft: z.string().describe("Draft id, name, or number from list_drafts"), why: WHY },
    },
    async ({ draft, why }) => {
      try {
        const { s } = await current();
        const store = draftStore(s.path);
        const d = await store.find(draft);
        const target = await store.load(d);
        await store.save(s.doc.script, `Before restoring "${d.name}"`, "auto");
        return await edit((sess) => {
          const n = restoreScript(sess.doc, target, `Restored draft "${d.name}"`, "ai");
          return { ids: [], message: n ? `Restored draft "${d.name}" (${n} change${n === 1 ? "" : "s"})` : `The script already matches draft "${d.name}"` };
        }, why);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "save",
    {
      description: "Save the script. Without path, saves to its own file (non-Fountain files need overwrite: true). With a .fountain path, the session switches to that file.",
      inputSchema: { path: z.string().optional(), overwrite: z.boolean().optional() },
    },
    async ({ path, overwrite }) => {
      try {
        const { s, note } = await current();
        const target = await s.save({ path, overwrite });
        return text(`${note}Saved ${target}${s.path === target ? "" : " (copy)"}.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "export",
    {
      description: "Write a copy as pdf (print-ready), fdx (Final Draft), fadein (Fade In) or fountain. The session stays on its current file.",
      inputSchema: { format: z.enum(WRITABLE as [Format, ...Format[]]), path: z.string(), overwrite: z.boolean().optional() },
    },
    async ({ format, path, overwrite }) => {
      try {
        const { s, note } = await current();
        const target = await s.save({ path, format, overwrite, rebind: false });
        return text(`${note}Exported ${format} to ${target} (${pageCount(s)} pages).`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "settings",
    {
      description:
        "View or change script settings: auto_contd (add (CONT'D) when a speaker resumes), scene_numbers, break_on_sentences, scene_continueds, paper (letter/a4), more_text, contd_text, revision (a colour like 'Blue', 'Pink', 'Yellow' marks every later change with * and colours its pages; null turns it off), color_revised_pages (tint revised pages in the PDF).",
      inputSchema: {
        auto_contd: z.boolean().optional(),
        scene_numbers: z.boolean().optional(),
        break_on_sentences: z.boolean().optional(),
        scene_continueds: z.boolean().optional(),
        paper: z.enum(["letter", "a4"]).optional(),
        more_text: z.string().optional(),
        contd_text: z.string().optional(),
        revision: z.string().nullable().optional(),
        color_revised_pages: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const { s, note } = await current();
        const patch = Object.fromEntries(
          Object.entries({
            autoContd: args.auto_contd,
            sceneNumbers: args.scene_numbers,
            breakOnSentences: args.break_on_sentences,
            sceneContinueds: args.scene_continueds,
            paper: args.paper,
            moreText: args.more_text,
            contdText: args.contd_text,
            revision: args.revision,
            colorRevisedPages: args.color_revised_pages,
          }).filter(([, v]) => v !== undefined),
        );
        // A new revision colour starts today.
        if (args.revision && args.revision !== s.doc.script.settings.revision) patch.revisionDate = new Date().toISOString().slice(0, 10);
        if (Object.keys(patch).length) {
          s.doc.transact("Change settings", "ai", (tx) => tx.settings(patch));
          await s.afterEdit();
        }
        return text(`${note}${JSON.stringify(s.doc.script.settings, null, 2)}\n${pageCount(s)} pages.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "title_page",
    {
      description: "View or replace title page fields (Title, Credit, Author, Source, Draft date, Contact, Notes, Copyright). Values may contain newlines.",
      inputSchema: { entries: z.array(z.object({ key: z.string(), value: z.string() })).optional() },
    },
    async ({ entries }) => {
      try {
        const { s, note } = await current();
        if (entries) {
          s.doc.transact("Edit title page", "ai", (tx) => tx.title(entries));
          await s.afterEdit();
        }
        const tp = s.doc.script.title;
        return text(note + (tp.length ? tp.map((t) => `${t.key}: ${t.value}`).join("\n") : "(no title page)"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "suggest_names",
    {
      description: "Suggest character names from a 200,000-name database, filtered by gender, origin (e.g. 'Irish', 'Japanese', 'Biblical'; pass origin: '?' to list origins) and first letters.",
      inputSchema: {
        gender: z.enum(["male", "female"]).optional(),
        origin: z.string().optional(),
        starts_with: z.string().optional(),
        count: z.number().int().min(1).max(100).optional(),
      },
    },
    async ({ gender, origin, starts_with, count }) => {
      try {
        if (origin === "?") return text(origins().join(", "));
        const names = suggestNames({ gender, origin, startsWith: starts_with, count });
        return text(names.length ? names.map((n) => `${n.name} (${n.gender}, ${n.origin})`).join("\n") : "No names match.");
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "formatting_guide",
    {
      description: "How to write correctly formatted screenplay pages in Scriptwright (Fountain syntax for every element, montages, intercuts, dual dialogue) and how to work with the writer (ids, why, review, drafts). Read it once before writing.",
      inputSchema: {},
    },
    async () => text(GUIDE),
  );

  server.registerResource("formatting-guide", "guide://scriptwright", { description: "Screenplay formatting and workflow guide", mimeType: "text/markdown" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: GUIDE }],
  }));

  /** The library, with a note while it's still importing. */
  async function library(): Promise<{ lib: Library; note: string }> {
    const lib = host.library?.() ?? null;
    if (!lib) {
      throw new Error(
        "No script library is set up. In the Scriptwright editor: File › Script Library › Choose Folder (a folder of screenplay PDFs, .fountain, .fdx or .fadein files). For the stdio server: set SCRIPTWRIGHT_LIBRARY to the folder.",
      );
    }
    await lib.list();
    const st = lib.status();
    return { lib, note: st.indexing ? `(Still importing the library: ${st.indexed} of ${st.total} scripts so far.)\n\n` : "" };
  }

  const REFERENCE = "Reference only: learn the form from these, don't copy their text into the writer's script.";

  server.registerTool(
    "library_list",
    { description: "The scripts in the writer's reference library: title, pages, scenes, id.", inputSchema: { filter: z.string().optional().describe("Only titles containing this") } },
    async ({ filter }) => {
      try {
        const { lib, note } = await library();
        const list = (await lib.list()).filter((s) => !filter || s.title.toLowerCase().includes(filter.toLowerCase()));
        if (!list.length) return text(note + "No scripts match.");
        return text(note + `${list.length} scripts:\n` + list.slice(0, 500).map((s) => `[${s.id}] ${s.title} — ${s.pages} pages, ${s.scenes} scenes`).join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "library_examples",
    {
      description: `Short examples of a formatting construct from different scripts in the writer's library, to see how professionals lay it out. Kinds: ${Object.entries(EXAMPLE_KINDS)
        .map(([k, v]) => `${k} (${v.about})`)
        .join(", ")}.`,
      inputSchema: { kind: z.string(), count: z.number().int().min(1).max(8).optional() },
    },
    async ({ kind, count }) => {
      try {
        const { lib, note } = await library();
        return text(note + formatHits(await lib.examples(kind, count ?? 4), `No examples of ${kind} found.`) + `\n\n${REFERENCE}`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "library_search",
    {
      description: `Search the writer's script library for words or a "quoted phrase", optionally only in one element type (e.g. scene_heading, transition) or one character's dialogue, or one script. Returns short excerpts with their script and scene.`,
      inputSchema: {
        query: z.string(),
        type: z.enum(ELEMENT_TYPES as [ElementType, ...ElementType[]]).optional(),
        character: z.string().optional(),
        script: z.string().optional().describe("Title or id to search one script"),
        limit: z.number().int().min(1).max(30).optional(),
      },
    },
    async ({ query, type, character, script, limit }) => {
      try {
        const { lib, note } = await library();
        return text(note + formatHits(await lib.search(query, { type, character, script, limit }), "Nothing found.") + `\n\n${REFERENCE}`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "library_read",
    {
      description: "One script from the writer's library: without scene, its scene list; with scene (number or heading text), that scene as Fountain.",
      inputSchema: { script: z.string().describe("Title or id"), scene: z.string().optional() },
    },
    async ({ script, scene }) => {
      try {
        const { lib, note } = await library();
        return text(note + (await lib.read(script, scene)) + (scene ? `\n\n${REFERENCE}` : ""));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerResource(
    "current-script",
    "script://current.fountain",
    { description: "The open script as Fountain text", mimeType: "text/plain" },
    async (uri) => {
      const s = host.get();
      const body = s ? serializeFountain(s.doc.script) : "";
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: body }] };
    },
  );

  if (host.editorContext) {
    server.registerTool(
      "editor_context",
      {
        description: "What the writer is looking at in the editor: the element under the cursor, its scene, and any selected text. Use it to resolve 'this scene' or 'this line'.",
        inputSchema: {},
      },
      async () => {
        try {
          const { s, note } = await current();
          const ctx = host.editorContext!();
          if (!ctx?.elementId) return text(note + "The cursor is not in the script.");
          const el = s.doc.get(ctx.elementId);
          if (!el) return text(note + "The cursor element no longer exists.");
          const scene = (() => {
            try {
              return resolveScene(s.doc, el.id);
            } catch {
              return null;
            }
          })();
          const lines = [
            `Cursor: [${el.id}] ${el.type} at character ${ctx.offset ?? 0} (not counting emphasis markers): ${el.text}`,
            scene ? `Scene ${scene.number}: ${scene.heading} (p.${scene.page}, ${formatEighths(scene.eighths)} pages) [${scene.id}]` : "Before the first scene.",
            ctx.selection ? `Selected text: ${ctx.selection}` : "No selection.",
          ];
          return text(note + lines.join("\n"));
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  if (host.review) {
    server.registerTool(
      "review_feedback",
      {
        description:
          "In the editor your edits appear to the writer as suggestions they accept or reject. This returns what they decided since you last asked (with any reason they gave, and their own version when they edited yours) and how many of your edits still await review. Check it before another pass so you build on what they kept.",
        inputSchema: {},
      },
      async () => {
        try {
          const { pending, notes } = host.review!();
          const lines = notes.map((n) => {
            const what = n.kind === "delete" ? `removing "${n.text}"` : `"${n.text}"`;
            const verdict = n.verdict === "edited" ? `accepted with changes, kept "${n.kept}"` : n.verdict;
            return `- ${n.label}: ${what} — ${verdict}${n.reason ? ` (reason: ${n.reason})` : ""}`;
          });
          return text(`${lines.length ? lines.join("\n") : "No decisions since you last asked."}\n${pending} of your edit(s) still awaiting review.`);
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  if (host.reveal) {
    server.registerTool(
      "reveal",
      { description: "Scroll the editor to an element and select it, to show the writer what you mean.", inputSchema: { id: z.string() } },
      async ({ id }) => {
        try {
          const { s } = await current();
          if (!s.doc.get(id)) throw new Error(`No element with id ${id}`);
          host.reveal!(id);
          return text(`Showing [${id}] in the editor.`);
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  return server;
}

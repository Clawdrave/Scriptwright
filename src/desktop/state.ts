import type { DocumentChange } from "../document.js";
import { type Element, type PrintingType, REVISION_COLORS, type ScriptSettings } from "../model.js";
import { DUAL, FORMATS, type ElementFormat } from "../layout.js";
import { characters, formatEighths } from "../reports.js";
import { dualPairs } from "../paginate.js";
import type { ScriptSession } from "../session.js";
import { basename } from "node:path";
import type { Run } from "../inline.js";
import { richRuns } from "./editops.js";
import type { Review } from "../review.js";

/** A page boundary: page `page` starts at line `line` of element `id`. */
export interface PageBreak {
  page: number;
  id: string;
  line: number;
}

export interface EditorState {
  path: string;
  name: string;
  format: string;
  autosaves: boolean;
  modified: boolean;
  pages: number;
  words: number;
  /** Omitted when the renderer already has the text (its own typing). */
  elements?: Array<Element & { runs: Run[] }>;
  breaks: PageBreak[];
  sceneNumbers: Record<string, string>;
  /** Printed cue text where pagination adds (CONT'D). */
  cues: Record<string, string>;
  /** Claude's edits awaiting the writer's review. */
  review: ReturnType<Review["describe"]>;
  /** Dual dialogue: element ids of each pair's left and right columns. */
  pairs: Array<{ left: string[]; right: string[] }>;
  /** Revision label per revised element. */
  revised: Record<string, string>;
  scenes: Array<{ id: string; number: string; heading: string; page: number; length: string; synopsis?: string }>;
  characters: Array<{ name: string; speeches: number; words: number }>;
  history: Array<{ seq: number; label: string; source: string; time: string }>;
  settings: ScriptSettings;
  change?: DocumentChange;
}

export const EDITOR_FORMATS: { elements: Record<PrintingType, ElementFormat>; dual: typeof DUAL; revisions: typeof REVISION_COLORS } = { elements: FORMATS, dual: DUAL, revisions: REVISION_COLORS };

export function pageBreaks(session: ScriptSession): PageBreak[] {
  const pag = session.doc.pagination();
  const seen = new Map<string, number>();
  const out: PageBreak[] = [];
  for (const page of pag.pages) {
    const lines = page.lines.filter((l) => l.kind === "text" && l.elementId).sort((a, b) => a.row - b.row || a.col - b.col);
    if (page.number > 1 && lines.length) {
      const first = lines[0];
      out.push({ page: page.number, id: first.elementId!, line: seen.get(first.elementId!) ?? 0 });
    }
    const counted = new Set<string>();
    for (const l of lines) {
      // Dual dialogue puts two columns on the same rows; count each row once.
      const key = `${l.elementId}:${l.row}`;
      if (counted.has(key)) continue;
      counted.add(key);
      seen.set(l.elementId!, (seen.get(l.elementId!) ?? 0) + 1);
    }
  }
  return out;
}

export function editorState(session: ScriptSession, opts: { elements: boolean; change?: DocumentChange; review?: Review | null }): EditorState {
  const doc = session.doc;
  const pag = doc.pagination();
  const scenes = doc.scenes();
  return {
    path: session.path,
    name: basename(session.path),
    format: session.format,
    autosaves: session.autosaves,
    modified: doc.modified,
    pages: pag.pages.length,
    words: doc.script.elements.reduce((n, e) => n + (e.text.match(/\S+/g)?.length ?? 0), 0),
    elements: opts.elements ? doc.script.elements.map((e) => ({ ...e, runs: richRuns(e.type, e.text) })) : undefined,
    breaks: pageBreaks(session),
    sceneNumbers: Object.fromEntries(pag.sceneNumbers),
    cues: Object.fromEntries(pag.cueText),
    review: opts.review?.describe() ?? [],
    pairs: dualPairs(doc.script.elements).map((p) => ({
      left: doc.script.elements.slice(p.left[0], p.left[1] + 1).map((e) => e.id),
      right: doc.script.elements.slice(p.right[0], p.right[1] + 1).map((e) => e.id),
    })),
    revised: Object.fromEntries(doc.script.elements.filter((e) => e.revised).map((e) => [e.id, e.revised!])),
    scenes: scenes.map((s) => ({ id: s.id, number: s.number, heading: s.heading, page: s.page, length: formatEighths(s.eighths), synopsis: s.synopsis })),
    characters: characters(doc.script, scenes).map((c) => ({ name: c.name, speeches: c.speeches, words: c.words })),
    history: doc.history(40),
    settings: doc.script.settings,
    change: opts.change,
  };
}

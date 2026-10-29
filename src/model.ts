import { toRuns } from "./inline.js";
import { randomBytes } from "node:crypto";

/**
 * Element types. Printing types appear on the page; the rest are
 * writer-only (sections, synopses, notes, boneyard) and never paginate.
 */
export const PRINTING_TYPES = [
  "scene_heading",
  "action",
  "character",
  "parenthetical",
  "dialogue",
  "transition",
  "shot",
  "centered",
  "lyrics",
  "act_break",
  "page_break",
] as const;

export const NONPRINTING_TYPES = ["section", "synopsis", "note", "boneyard"] as const;

export type PrintingType = (typeof PRINTING_TYPES)[number];
export type ElementType = PrintingType | (typeof NONPRINTING_TYPES)[number];

export const ELEMENT_TYPES: readonly ElementType[] = [...PRINTING_TYPES, ...NONPRINTING_TYPES];

export interface Element {
  /** Stable for the life of a session; addresses elements for edits. */
  id: string;
  type: ElementType;
  /**
   * Text with Fountain inline markup (*italic*, **bold**, _underline_, [[notes]]).
   * "\n" is a forced line break.
   */
  text: string;
  /** On a character element: this cue starts the right column of dual dialogue. */
  dual?: boolean;
  /** Locked scene number (e.g. "12A") on a scene heading. */
  sceneNumber?: string;
  /** Section depth (1 = #, 2 = ##, ...). */
  depth?: number;
  /** Revision label this element was last changed under (e.g. "Blue"). */
  revised?: string;
}

export interface TitleEntry {
  key: string;
  value: string;
}

export type Paper = "letter" | "a4";

export interface ScriptSettings {
  paper: Paper;
  moreText: string;
  contdText: string;
  /** Add (CONT'D) to a cue when the same character speaks again after action. */
  autoContd: boolean;
  /** Print scene numbers in both margins. */
  sceneNumbers: boolean;
  /** Prefer splitting action/dialogue at sentence ends across page breaks. */
  breakOnSentences: boolean;
  /** Print (CONTINUED) / CONTINUED: when a scene runs across a page break. */
  sceneContinueds: boolean;
  /** When set, every edit marks the changed element with this revision label. */
  revision: string | null;
  /** When the current revision began (YYYY-MM-DD), for page headers. */
  revisionDate: string | null;
  /** Tint revised pages in the PDF with their revision colour, like coloured paper. */
  colorRevisedPages: boolean;
}

/**
 * Industry revision colours in their usual order: the paper each revision is
 * printed on, and a darker ink for marks on screen.
 */
export const REVISION_COLORS: Record<string, { paper: string; ink: string }> = {
  Blue: { paper: "#dbe9ff", ink: "#2b6cb0" },
  Pink: { paper: "#ffdfea", ink: "#c2477e" },
  Yellow: { paper: "#fff6b8", ink: "#a8870a" },
  Green: { paper: "#dcf3d4", ink: "#2f855a" },
  Goldenrod: { paper: "#f6dd96", ink: "#b7791f" },
  Buff: { paper: "#f3e6c9", ink: "#9a7440" },
  Salmon: { paper: "#ffd3c2", ink: "#d2593a" },
  Cherry: { paper: "#f9b7c4", ink: "#c53030" },
};
export const REVISION_ORDER = Object.keys(REVISION_COLORS);

export const DEFAULT_SETTINGS: ScriptSettings = {
  paper: "letter",
  moreText: "(MORE)",
  contdText: "(CONT'D)",
  autoContd: true,
  sceneNumbers: false,
  breakOnSentences: true,
  sceneContinueds: false,
  revision: null,
  revisionDate: null,
  colorRevisedPages: true,
};

export interface Script {
  title: TitleEntry[];
  elements: Element[];
  settings: ScriptSettings;
}

// Short ids (an LLM reads and repeats them) that never collide within a
// process: a random per-process prefix plus a counter.
const ID_PREFIX = randomBytes(1).toString("hex");
let idCounter = 0;

export function newId(): string {
  return ID_PREFIX + (idCounter++).toString(36).padStart(4, "0");
}

export function makeElement(type: ElementType, text: string, extra: Partial<Element> = {}): Element {
  return { id: newId(), type, text, ...extra };
}

export function emptyScript(): Script {
  return { title: [], elements: [], settings: { ...DEFAULT_SETTINGS } };
}

export function isPrinting(type: ElementType): type is PrintingType {
  return (PRINTING_TYPES as readonly string[]).includes(type);
}

export function titleValue(script: Script, key: string): string | undefined {
  const k = key.toLowerCase();
  return script.title.find((t) => t.key.toLowerCase() === k)?.value;
}

/** "JOHN (V.O.) (CONT'D)" -> "JOHN". Used to compare speakers. */
export function speakerName(cue: string): string {
  return stripInline(cue).replace(/\^$/, "").replace(/\(.*?\)/g, "").trim().toUpperCase();
}

/** Remove Fountain emphasis markers, inline notes and escapes. */
export function stripInline(text: string): string {
  return parseInline(text).plain;
}

export interface StyleSpan {
  start: number;
  end: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface InlineText {
  plain: string;
  spans: StyleSpan[];
}

/**
 * Parse Fountain inline markup into plain text plus style spans.
 * Supports ***bold italic***, **bold**, *italic*, _underline_, \ escapes and
 * strips [[notes]].
 */
export function parseInline(text: string): InlineText {
  let plain = "";
  const spans: StyleSpan[] = [];
  for (const r of toRuns(text.replace(/\[\[[\s\S]*?\]\]/g, ""))) {
    if (r.b || r.i || r.u) spans.push({ start: plain.length, end: plain.length + r.text.length, bold: !!r.b, italic: !!r.i, underline: !!r.u });
    plain += r.text;
  }
  return { plain, spans };
}

export function wordCount(script: Script): number {
  let n = 0;
  for (const el of script.elements) {
    if (!isPrinting(el.type)) continue;
    const words = stripInline(el.text).match(/[A-Za-z0-9'’-]+/g);
    n += words ? words.length : 0;
  }
  return n;
}

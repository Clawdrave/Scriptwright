import type { ScriptDocument } from "../document.js";
import { parseFountainElements } from "../fountain.js";
import { type Element, type ElementType, isPrinting, makeElement, speakerName, stripInline } from "../model.js";
import { type DualPair, dualPairs } from "../paginate.js";
import { parseHeading } from "../reports.js";
import { moveScene } from "../edits.js";
import { type Run, type StyleKey, fromRuns, insertRuns, plainText, setStyle, sliceRuns, toRuns } from "../inline.js";

// Keyboard-level editing operations, the way screenwriting apps behave.
// Element flow follows Fade In's style table (style_enter / style_tab_after).
// Offsets count visible characters: emphasis markers are formatting in the
// editor, so ops split and join styled runs and store Fountain markup.

/** Enter at the end of an element starts this type. */
export const ENTER_NEXT: Partial<Record<ElementType, ElementType>> = {
  scene_heading: "action",
  action: "action",
  character: "dialogue",
  parenthetical: "dialogue",
  dialogue: "action",
  transition: "scene_heading",
  shot: "action",
  centered: "action",
  lyrics: "lyrics",
  act_break: "scene_heading",
  section: "scene_heading",
  synopsis: "action",
  note: "action",
  boneyard: "action",
  page_break: "scene_heading",
};

/** Tab at the end of a non-empty element starts this type. */
export const TAB_AFTER: Partial<Record<ElementType, ElementType>> = {
  action: "character",
  character: "parenthetical",
  dialogue: "parenthetical",
  parenthetical: "dialogue",
  scene_heading: "action",
  transition: "scene_heading",
  shot: "action",
};

/** Tab in an empty element cycles its type. */
const TAB_CYCLE: ElementType[] = ["action", "character", "transition", "scene_heading"];
const TAB_CYCLE_DIALOGUE: ElementType[] = ["dialogue", "parenthetical"];

export const CAPS_TYPES = new Set<ElementType>(["scene_heading", "character", "transition", "shot", "act_break"]);

export type EditorOp =
  | { kind: "setText"; id: string; text?: string; runs?: Run[]; label?: string }
  | { kind: "setType"; id: string; type: ElementType }
  | { kind: "enter"; id: string; offset: number }
  | { kind: "tab"; id: string; offset: number; shift?: boolean }
  | { kind: "merge"; id: string }
  | { kind: "mergeNext"; id: string }
  | { kind: "deleteSpan"; fromId: string; fromOffset: number; toId: string; toOffset: number; insert?: string }
  | { kind: "paste"; id: string; offset: number; text: string; markup?: boolean }
  | { kind: "insert"; afterId?: string; type: ElementType; text?: string }
  | { kind: "toggleDual"; id: string }
  | { kind: "moveScene"; scene: string; before?: string; after?: string }
  | { kind: "removeNote"; id: string; nth: number }
  | { kind: "emphasis"; from: Caret; to: Caret; style: StyleKey; on?: boolean };

export interface Caret {
  id: string;
  offset: number;
}

export interface OpResult {
  caret?: Caret;
}

/** Boneyard is commented-out text: its markup is shown and kept as typed. */
export function richRuns(type: ElementType, text: string): Run[] {
  return type === "boneyard" ? (text ? [{ text }] : []) : toRuns(text);
}

function markup(type: ElementType, runs: Run[]): string {
  return type === "boneyard" ? plainText(runs) : fromRuns(runs);
}

const visible = (type: ElementType, text: string) => plainText(richRuns(type, text));

/** The dual dialogue pair whose columns hold element index i. */
function pairAt(els: Element[], i: number): DualPair | undefined {
  return dualPairs(els).find((p) => i >= p.left[0] && i <= p.right[1]);
}

/** The speech holding element index i: its cue index and last line index. */
function speechAt(els: Element[], i: number): [number, number] | null {
  let cue = i;
  while (cue > 0 && (els[cue].type === "dialogue" || els[cue].type === "parenthetical")) cue--;
  if (els[cue].type !== "character") return null;
  let end = cue;
  while (end + 1 < els.length && (els[end + 1].type === "dialogue" || els[end + 1].type === "parenthetical")) end++;
  return [cue, end];
}

const endOf = (el: Element) => ({ id: el.id, offset: visible(el.type, el.text).length });

function need(doc: ScriptDocument, id: string) {
  const i = doc.indexOf(id);
  if (i < 0) throw new Error(`No element ${id}`);
  return { i, el: doc.script.elements[i] };
}

/** Text when an element changes type: add or strip the parentheses of a parenthetical. */
function retype(text: string, from: ElementType, to: ElementType): { text: string; shift: number } {
  if (to === "parenthetical" && from !== "parenthetical" && !/^\(.*\)$/s.test(text.trim())) return { text: `(${text})`, shift: 1 };
  if (from === "parenthetical" && to !== "parenthetical" && /^\(.*\)$/s.test(text)) return { text: text.slice(1, -1), shift: -1 };
  return { text, shift: 0 };
}

export function applyEditorOp(doc: ScriptDocument, op: EditorOp): OpResult {
  switch (op.kind) {
    case "setText": {
      const { el } = need(doc, op.id);
      const text = op.runs ? markup(el.type, op.runs) : (op.text ?? "");
      if (text !== el.text) doc.transact(op.label ?? "Typing", "user", (tx) => tx.update(op.id, { text }), op.label ? undefined : { coalesce: `type:${op.id}` });
      return {};
    }

    case "setType": {
      const { el } = need(doc, op.id);
      if (el.type === op.type) return {};
      const r = retype(el.text, el.type, op.type);
      doc.transact(`Change to ${op.type}`, "user", (tx) => tx.update(op.id, { type: op.type, text: r.text }));
      return { caret: { id: op.id, offset: Math.max(0, visible(op.type, r.text).length - (op.type === "parenthetical" ? 1 : 0)) } };
    }

    case "enter": {
      const { i, el } = need(doc, op.id);
      const runs = richRuns(el.type, el.text);
      const text = plainText(runs);
      const atEnd = op.offset >= text.length || (el.type === "parenthetical" && op.offset === text.length - 1 && text.endsWith(")"));
      const els = doc.script.elements;
      const pair = pairAt(els, i);
      const inLeft = pair && i <= pair.left[1];
      if (!stripInline(el.text).trim() && el.type !== "page_break") {
        // An empty line in the left column: drop it and go on to the right column.
        if (inLeft && el.type !== "character") {
          const cue = els[pair.right[0]];
          doc.transact("Delete element", "user", (tx) => tx.remove(i, 1));
          return { caret: endOf(cue) };
        }
        // Enter on an empty element: fall back to action rather than stacking empties.
        if (el.type === "action") return { caret: { id: el.id, offset: 0 } };
        doc.transact("Change to action", "user", (tx) => tx.update(el.id, { type: "action", text: "" }));
        return { caret: { id: el.id, offset: 0 } };
      }
      if (atEnd) {
        const next = ENTER_NEXT[el.type] ?? "action";
        // Finishing the left column of dual dialogue moves on to the right column.
        if (inLeft && i === pair.left[1] && next !== "dialogue" && next !== "parenthetical") return { caret: endOf(els[pair.right[0]]) };
        const fresh = makeElement(next, next === "parenthetical" ? "()" : "");
        doc.transact("New element", "user", (tx) => tx.insert(i + 1, [fresh]));
        return { caret: { id: fresh.id, offset: next === "parenthetical" ? 1 : 0 } };
      }
      // Split in the middle: both halves keep the type.
      const left = markup(el.type, sliceRuns(runs, 0, op.offset));
      const fresh = makeElement(el.type, markup(el.type, sliceRuns(runs, op.offset)));
      doc.transact("Split element", "user", (tx) => {
        tx.update(el.id, { text: left });
        tx.insert(i + 1, [fresh]);
      });
      return { caret: { id: fresh.id, offset: 0 } };
    }

    case "tab": {
      const { i, el } = need(doc, op.id);
      const empty = !stripInline(el.text).replace(/[()]/g, "").trim();
      if (empty) {
        const cycle = TAB_CYCLE_DIALOGUE.includes(el.type) ? TAB_CYCLE_DIALOGUE : TAB_CYCLE;
        const at = cycle.indexOf(el.type);
        const to = cycle[(Math.max(0, at) + (op.shift ? cycle.length - 1 : 1)) % cycle.length];
        return applyEditorOp(doc, { kind: "setType", id: el.id, type: to });
      }
      const len = visible(el.type, el.text).length;
      const atEnd = op.offset >= len || (el.type === "parenthetical" && op.offset >= len - 1);
      if (!atEnd || op.shift) return {};
      const next = TAB_AFTER[el.type] ?? "action";
      const fresh = makeElement(next, next === "parenthetical" ? "()" : "");
      doc.transact("New element", "user", (tx) => tx.insert(i + 1, [fresh]));
      return { caret: { id: fresh.id, offset: next === "parenthetical" ? 1 : 0 } };
    }

    case "merge": {
      const { i, el } = need(doc, op.id);
      if (i === 0) return { caret: { id: el.id, offset: 0 } };
      const els = doc.script.elements;
      const prev = els[i - 1];
      // Backspace at the start of the right column doesn't join the two speeches:
      // it removes the right speech if it's empty, otherwise just moves left.
      const pair = pairAt(els, i);
      if (pair && i === pair.right[0]) {
        const right = els.slice(pair.right[0], pair.right[1] + 1);
        if (right.every((e) => !stripInline(e.text).trim())) doc.transact("Delete dual speech", "user", (tx) => tx.remove(i, right.length));
        return { caret: endOf(prev) };
      }
      const before = richRuns(prev.type, prev.text);
      const keep = plainText(before).length;
      doc.transact("Join elements", "user", (tx) => {
        if (el.text) tx.update(prev.id, { text: markup(prev.type, [...before, ...richRuns(el.type, el.text)]) });
        tx.remove(i, 1);
      });
      return { caret: { id: prev.id, offset: keep } };
    }

    case "mergeNext": {
      const { i, el } = need(doc, op.id);
      const next = doc.script.elements[i + 1];
      const runs = richRuns(el.type, el.text);
      const keep = plainText(runs).length;
      const pair = pairAt(doc.script.elements, i);
      if (!next || (pair && i === pair.left[1])) return { caret: { id: el.id, offset: keep } };
      doc.transact("Join elements", "user", (tx) => {
        tx.update(el.id, { text: markup(el.type, [...runs, ...richRuns(next.type, next.text)]) });
        tx.remove(i + 1, 1);
      });
      return { caret: { id: el.id, offset: keep } };
    }

    case "deleteSpan": {
      const a = need(doc, op.fromId);
      const b = need(doc, op.toId);
      const [first, last, fo, lo] = a.i <= b.i ? [a, b, op.fromOffset, op.toOffset] : [b, a, op.toOffset, op.fromOffset];
      const insert = op.insert ?? "";
      const start = first.i === last.i ? Math.min(fo, lo) : fo;
      const head = sliceRuns(richRuns(first.el.type, first.el.text), 0, start);
      const tail = sliceRuns(richRuns(last.el.type, last.el.text), first.i === last.i ? Math.max(fo, lo) : lo);
      const text = markup(first.el.type, insertRuns([...head, ...tail], start, insert));
      doc.transact(insert ? "Replace selection" : "Delete selection", "user", (tx) => {
        if (last.i > first.i) tx.remove(first.i + 1, last.i - first.i);
        tx.update(first.el.id, { text });
      });
      return { caret: { id: first.el.id, offset: start + insert.length } };
    }

    case "paste": {
      const { i, el } = need(doc, op.id);
      const clean = op.text.replace(/\r\n?/g, "\n");
      const runs = richRuns(el.type, el.text);
      if (!clean.includes("\n")) {
        // Pasted Fountain keeps its emphasis; plain text takes the style around the caret.
        const pasted = op.markup ? richRuns(el.type, clean) : [{ text: clean }];
        const styled = pasted.some((r) => r.b || r.i || r.u);
        const text = markup(el.type, styled ? insertRuns(runs, op.offset, pasted) : insertRuns(runs, op.offset, plainText(pasted)));
        doc.transact("Paste", "user", (tx) => tx.update(el.id, { text }));
        return { caret: { id: el.id, offset: op.offset + plainText(pasted).length } };
      }
      const pasted = parseFountainElements(clean);
      if (!pasted.length) return {};
      const left = markup(el.type, sliceRuns(runs, 0, op.offset));
      const right = markup(el.type, sliceRuns(runs, op.offset));
      return doc.transact(`Paste ${pasted.length} elements`, "user", (tx) => {
        let at = i + 1;
        if (!left.trim()) {
          tx.remove(i, 1);
          at = i;
        } else {
          tx.update(el.id, { text: left });
        }
        const added = tx.insert(at, pasted);
        if (right.trim()) tx.insert(at + added.length, [makeElement(el.type, right)]);
        const last = added[added.length - 1];
        return { caret: { id: last.id, offset: visible(last.type, last.text).length } };
      });
    }

    case "toggleDual": {
      // In either speech of a pair: back to single dialogue. Otherwise the
      // speech at the caret pairs with the speech before it, or the one after
      // it, or a new empty speech beside it.
      const { i } = need(doc, op.id);
      const els = doc.script.elements;
      const pair = pairAt(els, i);
      if (pair) {
        const cue = els[pair.right[0]];
        doc.transact("Single dialogue", "user", (tx) => tx.update(cue.id, { dual: false }));
        return {};
      }
      const speech = speechAt(els, i);
      if (!speech) throw new Error("Dual dialogue: put the cursor in a speech");
      const [cue, end] = speech;
      const pairs = (idx: number) => dualPairs(els.map((e, k) => (k === idx ? { ...e, dual: true } : e))).some((p) => p.right[0] === idx);
      let after = end + 1;
      while (after < els.length && !isPrinting(els[after].type)) after++;
      for (const idx of [cue, after]) {
        if (els[idx]?.type === "character" && pairs(idx)) {
          doc.transact("Dual dialogue", "user", (tx) => tx.update(els[idx].id, { dual: true }));
          return {};
        }
      }
      const fresh = makeElement("character", "", { dual: true });
      doc.transact("Dual dialogue", "user", (tx) => tx.insert(end + 1, [fresh]));
      return { caret: { id: fresh.id, offset: 0 } };
    }

    case "removeNote": {
      // Resolve a note: a note element goes; an inline [[note]] is cut from its line.
      const { i, el } = need(doc, op.id);
      if (el.type === "note") {
        doc.transact("Resolve note", "user", (tx) => tx.remove(i, 1));
        return {};
      }
      let k = 0;
      const text = el.text.replace(/ ?\[\[[\s\S]*?\]\]/g, (m) => (k++ === op.nth ? "" : m));
      if (text !== el.text) doc.transact("Resolve note", "user", (tx) => tx.update(el.id, { text }));
      return {};
    }

    case "moveScene": {
      moveScene(doc, op.scene, { before: op.before, after: op.after }, "user");
      return { caret: { id: op.scene, offset: 0 } };
    }

    case "emphasis": {
      // Style a selection that may span elements. Without `on` it toggles:
      // removed when every selected character already has it.
      const a = need(doc, op.from.id);
      const b = need(doc, op.to.id);
      const [first, last] = a.i <= b.i ? [op.from, op.to] : [op.to, op.from];
      const range = doc.script.elements.slice(Math.min(a.i, b.i), Math.max(a.i, b.i) + 1).map((el) => ({
        el,
        runs: richRuns(el.type, el.text),
        start: el.id === first.id ? first.offset : 0,
        end: el.id === last.id ? last.offset : Infinity,
      }));
      if (range.length === 1) [range[0].start, range[0].end] = [Math.min(op.from.offset, op.to.offset), Math.max(op.from.offset, op.to.offset)];
      const parts = range.flatMap((r) => sliceRuns(r.runs, r.start, r.end));
      const on = op.on ?? !(parts.length && parts.every((r) => r[op.style]));
      const changes = range.map((r) => ({ el: r.el, text: markup(r.el.type, setStyle(r.runs, r.start, r.end, op.style, on)) })).filter((c) => c.text !== c.el.text);
      const label = { b: "Bold", i: "Italic", u: "Underline" }[op.style];
      if (changes.length) doc.transact(label, "user", (tx) => changes.forEach((c) => tx.update(c.el.id, { text: c.text })));
      return {};
    }

    case "insert": {
      const index = op.afterId ? need(doc, op.afterId).i + 1 : doc.script.elements.length;
      const fresh = makeElement(op.type, op.text ?? "");
      doc.transact("New element", "user", (tx) => tx.insert(index, [fresh]));
      return { caret: { id: fresh.id, offset: visible(fresh.type, fresh.text).length } };
    }
  }
}

const TIMES = ["DAY", "NIGHT", "CONTINUOUS", "LATER", "MOMENTS LATER", "MORNING", "EVENING", "DAWN", "DUSK", "SAME"];
const TRANSITIONS = ["CUT TO:", "DISSOLVE TO:", "SMASH CUT TO:", "MATCH CUT TO:", "JUMP CUT TO:", "FADE TO:", "FADE OUT.", "FADE TO BLACK.", "INTERCUT WITH:"];
const PREFIXES = ["INT. ", "EXT. ", "INT./EXT. ", "EST. "];

/** Autocomplete candidates: full replacement texts for the element. */
export function completions(doc: ScriptDocument, type: ElementType, typed: string, excludeId?: string): string[] {
  const t = typed.toUpperCase();
  const rank = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  if (type === "character") {
    if (!t.trim()) return [];
    const counts = new Map<string, number>();
    for (const el of doc.script.elements) {
      if (el.type !== "character" || el.id === excludeId) continue;
      const name = speakerName(el.text);
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return rank(counts).filter((n) => n.startsWith(t.trim()) && n !== t.trim()).slice(0, 8);
  }
  if (type === "scene_heading") {
    const prefix = PREFIXES.find((p) => t.startsWith(p.trim() + " ") || t === p.trim() || t.startsWith(p));
    if (!prefix) return PREFIXES.filter((p) => p.startsWith(t) && p.trim() !== t.trim()).map((p) => p);
    const dash = t.lastIndexOf(" - ");
    const locCounts = new Map<string, number>();
    const timeCounts = new Map<string, number>(TIMES.map((x, i) => [x, TIMES.length - i]));
    for (const el of doc.script.elements) {
      if (el.type !== "scene_heading" || el.id === excludeId) continue;
      const h = parseHeading(el.text);
      if (h.location) locCounts.set(h.location, (locCounts.get(h.location) ?? 0) + 1);
      if (h.time) timeCounts.set(h.time, (timeCounts.get(h.time) ?? 0) + 10);
    }
    if (dash >= 0) {
      const head = t.slice(0, dash + 3);
      const time = t.slice(dash + 3);
      return rank(timeCounts).filter((x) => x.startsWith(time) && x !== time).slice(0, 8).map((x) => head + x);
    }
    const loc = t.slice(prefix.length).trimStart();
    if (!loc) return rank(locCounts).slice(0, 8).map((l) => prefix + l);
    return rank(locCounts).filter((l) => l.startsWith(loc) && l !== loc).slice(0, 8).map((l) => prefix + l);
  }
  if (type === "transition") return TRANSITIONS.filter((x) => x.startsWith(t) && x !== t).slice(0, 8);
  return [];
}

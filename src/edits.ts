import type { EditSource, ScriptDocument } from "./document.js";
import { parseFountainElements, serializeFountainElements } from "./fountain.js";
import { type Element, type ElementType, isPrinting, speakerName, stripInline } from "./model.js";
import type { SceneInfo } from "./reports.js";

const LABEL: Record<ElementType, string> = {
  scene_heading: "SCENE",
  action: "ACTION",
  character: "CHARACTER",
  parenthetical: "PAREN",
  dialogue: "DIALOGUE",
  transition: "TRANSITION",
  shot: "SHOT",
  centered: "CENTERED",
  lyrics: "LYRICS",
  act_break: "ACT",
  page_break: "PAGE BREAK",
  section: "SECTION",
  synopsis: "SYNOPSIS",
  note: "NOTE",
  boneyard: "BONEYARD",
};

/** Resolve a scene reference: scene number ("12", "12A"), heading id, or any element id inside it. */
export function resolveScene(doc: ScriptDocument, ref: string): SceneInfo {
  const list = doc.scenes();
  const r = ref.trim();
  const byNumber = list.find((s) => s.number.toUpperCase() === r.toUpperCase().replace(/^#|^SCENE\s+/i, ""));
  if (byNumber) return byNumber;
  const idx = doc.indexOf(r);
  if (idx >= 0) {
    const inside = list.find((s) => idx >= s.start && idx < s.end);
    if (inside) return inside;
  }
  const byHeading = list.filter((s) => s.heading.toUpperCase().includes(r.toUpperCase()));
  if (byHeading.length === 1) return byHeading[0];
  if (byHeading.length > 1) throw new Error(`"${ref}" matches ${byHeading.length} scenes (${byHeading.slice(0, 5).map((s) => s.number).join(", ")}...). Use a scene number.`);
  throw new Error(`No scene "${ref}". Scenes are numbered 1-${list.length}.`);
}

function requireIndex(doc: ScriptDocument, id: string): number {
  const i = doc.indexOf(id);
  if (i < 0) throw new Error(`No element with id ${id}. Ids change only when the file is replaced; re-read the script to get current ids.`);
  return i;
}

/** Elements as compact, id-addressed lines for an LLM to read and edit. */
export function describeElements(doc: ScriptDocument, start = 0, end = doc.script.elements.length): string {
  const pag = doc.pagination();
  const out: string[] = [];
  for (let i = start; i < end; i++) {
    const el = doc.script.elements[i];
    let label = LABEL[el.type];
    if (el.type === "scene_heading") label += ` ${pag.sceneNumbers.get(el.id)}`;
    if (el.type === "character" && el.dual) label += " (dual)";
    const page = pag.elementPages.get(el.id);
    const where = page && el.type === "scene_heading" ? ` p.${page.first}` : "";
    const rev = el.revised ? ` *${el.revised}` : "";
    out.push(`[${el.id}] ${label}${where}${rev}: ${el.text.replace(/\n/g, "\\n")}`);
  }
  return out.join("\n");
}

/** Elements [start, end) as Fountain text. */
export function fountainRange(doc: ScriptDocument, start: number, end: number): string {
  return serializeFountainElements(doc.script.elements.slice(start, end));
}

export interface Position {
  after?: string;
  before?: string;
  /** Insert at the end of this scene. */
  sceneEnd?: string;
  at?: "start" | "end";
}

function positionIndex(doc: ScriptDocument, pos: Position): number {
  if (pos.after) return requireIndex(doc, pos.after) + 1;
  if (pos.before) return requireIndex(doc, pos.before);
  if (pos.sceneEnd) return resolveScene(doc, pos.sceneEnd).end;
  if (pos.at === "start") return 0;
  return doc.script.elements.length;
}

function parseSnippet(fountain: string): Element[] {
  const els = parseFountainElements(fountain);
  if (!els.length) throw new Error("The Fountain text contained no elements.");
  return els;
}

export function insertFountain(doc: ScriptDocument, fountain: string, pos: Position, source: EditSource): Element[] {
  const els = parseSnippet(fountain);
  const index = positionIndex(doc, pos);
  return doc.transact(els.length === 1 ? `Added ${els[0].type.replace("_", " ")}` : `Added ${els.length} lines`, source, (tx) => tx.insert(index, els));
}

export function replaceRange(doc: ScriptDocument, fromId: string, toId: string, fountain: string, source: EditSource, label?: string): Element[] {
  const a = requireIndex(doc, fromId);
  const b = requireIndex(doc, toId);
  if (b < a) throw new Error("to_id comes before from_id");
  const els = fountain.trim() ? parseSnippet(fountain) : [];
  return doc.transact(label ?? `Replace ${b - a + 1} element(s)`, source, (tx) => {
    tx.remove(a, b - a + 1);
    return tx.insert(a, els);
  });
}

export function replaceScene(doc: ScriptDocument, ref: string, fountain: string, source: EditSource): Element[] {
  const scene = resolveScene(doc, ref);
  const els = parseSnippet(fountain);
  if (els[0].type !== "scene_heading") {
    els.unshift({ ...doc.script.elements[scene.start] });
  }
  return doc.transact(`Rewrite scene ${scene.number}`, source, (tx) => {
    tx.remove(scene.start, scene.end - scene.start);
    return tx.insert(scene.start, els);
  });
}

export function deleteElements(doc: ScriptDocument, sel: { ids?: string[]; fromId?: string; toId?: string; scene?: string }, source: EditSource): number {
  if (sel.scene) {
    const s = resolveScene(doc, sel.scene);
    doc.transact(`Removed scene ${s.number}`, source, (tx) => tx.remove(s.start, s.end - s.start));
    return s.end - s.start;
  }
  if (sel.fromId && sel.toId) {
    const a = requireIndex(doc, sel.fromId);
    const b = requireIndex(doc, sel.toId);
    doc.transact(b - a === 0 ? "Removed a line" : `Removed ${Math.abs(b - a) + 1} lines`, source, (tx) => tx.remove(Math.min(a, b), Math.abs(b - a) + 1));
    return Math.abs(b - a) + 1;
  }
  const ids = sel.ids ?? [];
  const idx = ids.map((id) => requireIndex(doc, id)).sort((x, y) => y - x);
  doc.transact(idx.length === 1 ? "Removed a line" : `Removed ${idx.length} lines`, source, (tx) => idx.forEach((i) => tx.remove(i, 1)));
  return idx.length;
}

export function moveScene(doc: ScriptDocument, ref: string, target: { before?: string; after?: string; toEnd?: boolean }, source: EditSource): void {
  const s = resolveScene(doc, ref);
  const els = doc.script.elements.slice(s.start, s.end);
  let dest: number;
  if (target.toEnd) dest = doc.script.elements.length;
  else if (target.before) dest = resolveScene(doc, target.before).start;
  else if (target.after) dest = resolveScene(doc, target.after).end;
  else throw new Error("Give before, after or to_end");
  if (dest > s.start && dest < s.end) throw new Error("Cannot move a scene inside itself");
  doc.transact(`Moved scene ${s.number}`, source, (tx) => {
    tx.remove(s.start, els.length);
    tx.insert(dest > s.start ? dest - els.length : dest, els.map((e) => ({ ...e })));
  });
}

/**
 * Rename a character in cues, and optionally where the name appears in
 * action and dialogue (whole-word, case-preserving for ALL CAPS and Title).
 */
export function renameCharacter(doc: ScriptDocument, from: string, to: string, everywhere: boolean, source: EditSource): number {
  const oldName = from.trim().toUpperCase();
  const newName = to.trim();
  const word = new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
  const swap = (m: string) => (m === m.toUpperCase() ? newName.toUpperCase() : m[0] === m[0].toUpperCase() ? newName[0].toUpperCase() + newName.slice(1).toLowerCase() : newName.toLowerCase());
  let n = 0;
  doc.transact(`Renamed ${oldName} to ${newName.toUpperCase()}`, source, (tx) => {
    for (const el of [...doc.script.elements]) {
      if (el.type === "character" && speakerName(el.text) === oldName) {
        tx.update(el.id, { text: el.text.replace(word, newName.toUpperCase()) });
        n++;
      } else if (everywhere && isPrinting(el.type) && word.test(el.text)) {
        word.lastIndex = 0;
        tx.update(el.id, { text: el.text.replace(word, swap) });
        n++;
      }
      word.lastIndex = 0;
    }
  });
  return n;
}

export interface Issue {
  id: string;
  severity: "error" | "warning";
  message: string;
}

/** Formatting problems an LLM (or a writer) is likely to introduce. */
export function checkScript(doc: ScriptDocument): Issue[] {
  const els = doc.script.elements;
  const issues: Issue[] = [];
  const add = (el: Element, severity: Issue["severity"], message: string) => issues.push({ id: el.id, severity, message });
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const prev = els[i - 1];
    const next = els[i + 1];
    const text = stripInline(el.text).trim();
    if (!text && el.type !== "page_break") add(el, "error", `Empty ${el.type}`);
    switch (el.type) {
      case "scene_heading":
        if (!/^(INT|EXT|EST|I\/E)/i.test(text)) add(el, "warning", "Scene heading does not start with INT./EXT.");
        if (!/\s[-–—]\s/.test(text)) add(el, "warning", "Scene heading has no time of day (e.g. ' - DAY')");
        if (next?.type === "scene_heading") add(el, "warning", "Scene is empty");
        break;
      case "character":
        if (!next || (next.type !== "dialogue" && next.type !== "parenthetical")) add(el, "error", "Character cue with no dialogue");
        if (text.length > 38) add(el, "warning", "Character cue is unusually long; is this action?");
        break;
      case "dialogue":
      case "parenthetical":
        if (!prev || !["character", "dialogue", "parenthetical"].includes(prev.type)) add(el, "error", `${el.type} without a character cue`);
        if (el.type === "parenthetical" && !/^\(.*\)$/s.test(text)) add(el, "warning", "Parenthetical is not wrapped in ( )");
        if (el.type === "parenthetical" && (!next || next.type !== "dialogue")) add(el, "warning", "Parenthetical not followed by dialogue");
        if (el.type === "dialogue" && text.split(/\s+/).length > 120) add(el, "warning", "Very long speech (over 120 words)");
        break;
      case "action":
        if (/^(INT|EXT)[.\s]/.test(text)) add(el, "warning", "Action looks like a scene heading");
        if (text.split(/\s+/).length > 90) add(el, "warning", "Action paragraph over 90 words; consider breaking it up");
        break;
      case "transition":
        if (prev && prev.type === "transition") add(el, "warning", "Two transitions in a row");
        break;
    }
    if (el.type === "character" && el.dual && (!prev || !["dialogue", "parenthetical"].includes(prev.type))) {
      add(el, "error", "Dual-dialogue cue must directly follow another speech");
    }
  }
  return issues;
}

import {
  DEFAULT_SETTINGS,
  type Element,
  type ElementType,
  type Script,
  type TitleEntry,
  makeElement,
} from "./model.js";

// Fountain spec: https://fountain.io/syntax

const SCENE_RE = /^(?:\.(?!\.)|(?:INT|EXT|EST|INT\.?\/EXT|I\/E|EXT\.?\/INT)(?:\.|\s))/i;
const SCENE_NUMBER_RE = /\s*#([\w.\-]+)#\s*$/;
const TITLE_KEY_RE = /^([A-Za-z][A-Za-z0-9 _-]*):(.*)$/;
const TRANSITION_RE = /^[A-Z0-9 .'’\-]*TO:$/;
const LENIENT_TRANSITION_RE = /^(?:FADE OUT|FADE TO BLACK|CUT TO BLACK|SMASH CUT TO BLACK|THE END)\.?$/;
const ACT_RE = /^(?:ACT|END OF ACT|TEASER|END OF TEASER|COLD OPEN|TAG)\b/i;

/** True when a line reads as a character cue: uppercase outside any (extension). */
export function isCueLike(line: string): boolean {
  const s = line.trim().replace(/\s*\^$/, "");
  if (!s || s.length > 60) return false;
  const outside = s.replace(/\([^)]*\)/g, "");
  return /[A-Z]/.test(outside) && !/[a-z]/.test(outside) && !/[.:!?]$/.test(outside.trim());
}

export function isSceneHeadingText(text: string): boolean {
  return SCENE_RE.test(text) && !text.startsWith(".");
}

interface Block {
  lines: string[];
}

function splitBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let cur: string[] = [];
  for (const raw of lines) {
    // A line of exactly two spaces is an intentional blank line inside a block.
    if (raw === "  ") {
      if (cur.length) cur.push("");
      continue;
    }
    if (raw.trim() === "") {
      if (cur.length) blocks.push({ lines: cur });
      cur = [];
      continue;
    }
    cur.push(raw.replace(/\s+$/, ""));
  }
  if (cur.length) blocks.push({ lines: cur });
  return blocks;
}

function parseTitlePage(lines: string[]): { title: TitleEntry[]; rest: number } {
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  const first = lines[i];
  if (first === undefined || !TITLE_KEY_RE.test(first) || SCENE_RE.test(first)) return { title: [], rest: 0 };
  const title: TitleEntry[] = [];
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") break;
    const m = TITLE_KEY_RE.exec(line);
    if (m && !/^\s/.test(line)) {
      title.push({ key: m[1].trim(), value: m[2].trim() });
    } else if (title.length) {
      const last = title[title.length - 1];
      last.value = last.value ? `${last.value}\n${line.trim()}` : line.trim();
    } else {
      return { title: [], rest: 0 };
    }
  }
  return { title, rest: i };
}

function sceneHeading(text: string): Element {
  let t = text.trim();
  if (t.startsWith(".")) t = t.slice(1).trim();
  const m = SCENE_NUMBER_RE.exec(t);
  const extra: Partial<Element> = {};
  if (m) {
    extra.sceneNumber = m[1];
    t = t.slice(0, m.index).trim();
  }
  return makeElement("scene_heading", t, extra);
}

function parseBlock(block: Block, out: Element[]): void {
  const lines = block.lines;
  const first = lines[0];
  const firstTrim = first.trim();

  if (/^={3,}$/.test(firstTrim)) {
    out.push(makeElement("page_break", ""));
    if (lines.length > 1) parseBlock({ lines: lines.slice(1) }, out);
    return;
  }
  if (firstTrim.startsWith("#")) {
    const m = /^(#+)\s*(.*)$/.exec(firstTrim)!;
    out.push(makeElement("section", m[2], { depth: m[1].length }));
    if (lines.length > 1) parseBlock({ lines: lines.slice(1) }, out);
    return;
  }
  if (firstTrim.startsWith("=")) {
    out.push(makeElement("synopsis", firstTrim.replace(/^=\s*/, "")));
    if (lines.length > 1) parseBlock({ lines: lines.slice(1) }, out);
    return;
  }
  const whole = lines.join("\n").trim();
  if (/^\[\[[\s\S]*\]\]$/.test(whole) && whole.indexOf("[[", 2) === -1) {
    out.push(makeElement("note", whole.slice(2, -2).trim()));
    return;
  }
  if (firstTrim.startsWith("!")) {
    out.push(makeElement("action", [first.replace(/^\s*!/, ""), ...lines.slice(1)].join("\n")));
    return;
  }
  if (SCENE_RE.test(firstTrim)) {
    out.push(sceneHeading(firstTrim));
    if (lines.length > 1) parseBlock({ lines: lines.slice(1) }, out);
    return;
  }
  if (/^>.*<$/.test(firstTrim)) {
    const centered = lines.filter((l) => /^\s*>.*<\s*$/.test(l)).length === lines.length;
    if (centered) {
      for (const l of lines) {
        const t = l.trim().slice(1, -1).trim();
        out.push(makeElement(ACT_RE.test(t) ? "act_break" : "centered", t));
      }
      return;
    }
  }
  if (firstTrim.startsWith(">")) {
    out.push(makeElement("transition", firstTrim.slice(1).trim()));
    if (lines.length > 1) parseBlock({ lines: lines.slice(1) }, out);
    return;
  }
  if (firstTrim.startsWith("~")) {
    for (const l of lines) out.push(makeElement("lyrics", l.trim().replace(/^~\s?/, "")));
    return;
  }
  if (lines.length === 1 && (TRANSITION_RE.test(firstTrim) || LENIENT_TRANSITION_RE.test(firstTrim))) {
    out.push(makeElement("transition", firstTrim));
    return;
  }
  const forcedCue = firstTrim.startsWith("@");
  if (lines.length > 1 && (forcedCue || isCueLike(firstTrim)) && !TRANSITION_RE.test(firstTrim)) {
    let cue = forcedCue ? firstTrim.slice(1).trim() : firstTrim;
    const dual = /\s*\^$/.test(cue);
    if (dual) cue = cue.replace(/\s*\^$/, "");
    out.push(makeElement("character", cue, dual ? { dual: true } : {}));
    let dialogue: string[] = [];
    let paren: string[] | null = null;
    const flushDialogue = () => {
      if (dialogue.length) out.push(makeElement("dialogue", dialogue.join("\n")));
      dialogue = [];
    };
    for (const raw of lines.slice(1)) {
      const l = raw.trim();
      if (paren) {
        paren.push(l);
        if (l.endsWith(")")) {
          out.push(makeElement("parenthetical", paren.join(" ")));
          paren = null;
        }
        continue;
      }
      if (l.startsWith("(")) {
        flushDialogue();
        if (l.endsWith(")")) out.push(makeElement("parenthetical", l));
        else paren = [l];
        continue;
      }
      dialogue.push(l);
    }
    if (paren) dialogue.push(paren.join(" "));
    flushDialogue();
    return;
  }
  out.push(makeElement("action", lines.join("\n")));
}

function extractBoneyard(text: string): { text: string; boneyards: Map<string, string> } {
  const boneyards = new Map<string, string>();
  let n = 0;
  const replaced = text.replace(/\/\*([\s\S]*?)\*\//g, (_m, body: string) => {
    const key = `\u0000BONEYARD${n++}\u0000`;
    boneyards.set(key, body.trim());
    return `\n\n${key}\n\n`;
  });
  return { text: replaced, boneyards };
}

/** Parse Fountain body text (no title page) into elements. Used for snippets from LLMs. */
export function parseFountainElements(text: string): Element[] {
  const { text: body, boneyards } = extractBoneyard(text.replace(/\r\n?/g, "\n"));
  const out: Element[] = [];
  for (const block of splitBlocks(body.split("\n"))) {
    const key = block.lines[0].trim();
    if (block.lines.length === 1 && boneyards.has(key)) {
      out.push(makeElement("boneyard", boneyards.get(key)!));
      continue;
    }
    parseBlock(block, out);
  }
  return out;
}

export function parseFountain(text: string): Script {
  const lines = text.replace(/\r\n?/g, "\n").replace(/^﻿/, "").split("\n");
  const { title, rest } = parseTitlePage(lines);
  const script: Script = { title, elements: parseFountainElements(lines.slice(rest).join("\n")), settings: { ...DEFAULT_SETTINGS } };
  readMeta(script);
  return script;
}

// Fountain has no syntax for settings or revision marks, so Scriptwright keeps
// them in a comment (boneyard) at the end of the file, which other Fountain
// apps ignore. Revision marks are stored by element position with a short
// hash of the text, so they only come back on the line they were made on.

const META_HEAD = "Scriptwright settings";

function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36).slice(0, 5);
}

function metaBlock(script: Script): string {
  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(script.settings)) if ((DEFAULT_SETTINGS as unknown as Record<string, unknown>)[k] !== v) settings[k] = v;
  const revised: Record<string, string[]> = {};
  script.elements.forEach((el, i) => {
    if (el.revised) (revised[el.revised] ??= []).push(`${i}:${shortHash(el.text)}`);
  });
  if (!Object.keys(settings).length && !Object.keys(revised).length) return "";
  const body = JSON.stringify({ ...settings, ...(Object.keys(revised).length ? { revised } : {}) });
  return `\n/* ${META_HEAD} (other Fountain apps ignore this)\n${body}\n*/\n`;
}

function readMeta(script: Script): void {
  const last = script.elements[script.elements.length - 1];
  if (last?.type !== "boneyard" || !last.text.startsWith(META_HEAD)) return;
  script.elements.pop();
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(last.text.slice(last.text.indexOf("\n") + 1));
  } catch {
    return;
  }
  const { revised, ...settings } = meta as { revised?: Record<string, string[]> };
  for (const [k, v] of Object.entries(settings)) if (k in DEFAULT_SETTINGS) (script.settings as unknown as Record<string, unknown>)[k] = v;
  for (const [label, marks] of Object.entries(revised ?? {})) {
    for (const mark of marks) {
      const [i, hash] = mark.split(":");
      const el = script.elements[Number(i)];
      if (el && shortHash(el.text) === hash) el.revised = label;
    }
  }
}

/** Would this action text be misread as another element type? */
function needsForcedAction(text: string): boolean {
  const first = text.split("\n")[0].trim();
  if (/^[!@#=.>~]/.test(first) || first.startsWith("[[")) return true;
  if (SCENE_RE.test(first)) return true;
  if (TRANSITION_RE.test(first) || LENIENT_TRANSITION_RE.test(first)) return !text.includes("\n");
  return text.includes("\n") && isCueLike(first);
}

function serializeElement(el: Element): string {
  switch (el.type) {
    // Headings, cues and transitions print in caps; editors store what was typed.
    case "scene_heading": {
      const text = el.text.toUpperCase();
      const forced = !SCENE_RE.test(text) || text.startsWith(".");
      const num = el.sceneNumber ? ` #${el.sceneNumber}#` : "";
      return `${forced ? "." : ""}${text}${num}`;
    }
    case "action":
    case "shot":
      return (needsForcedAction(el.text) ? "!" : "") + blankSafe(el.text);
    case "character": {
      // Uppercase the name but keep extensions like (cont'd) as written.
      const text = el.text.replace(/^[^(]*/, (name) => name.toUpperCase());
      const forced = !isCueLike(text) || TRANSITION_RE.test(text);
      return `${forced ? "@" : ""}${text}${el.dual ? " ^" : ""}`;
    }
    case "parenthetical":
      return el.text.startsWith("(") ? el.text : `(${el.text})`;
    case "dialogue":
      return blankSafe(el.text);
    case "transition": {
      const text = el.text.toUpperCase();
      return TRANSITION_RE.test(text) || LENIENT_TRANSITION_RE.test(text) ? text : `> ${text}`;
    }
    case "centered":
    case "act_break":
      return `> ${el.text} <`;
    case "lyrics":
      return el.text
        .split("\n")
        .map((l) => `~${l}`)
        .join("\n");
    case "page_break":
      return "===";
    case "section":
      return `${"#".repeat(el.depth ?? 1)} ${el.text}`;
    case "synopsis":
      return `= ${el.text}`;
    case "note":
      return `[[${el.text}]]`;
    case "boneyard":
      return `/*\n${el.text}\n*/`;
  }
}

/** Empty lines inside a block become the two-space "intentional blank" line. */
function blankSafe(text: string): string {
  return text
    .split("\n")
    .map((l) => (l.trim() === "" ? "  " : l))
    .join("\n");
}

const DIALOGUE_PARTS: ElementType[] = ["parenthetical", "dialogue"];

export function serializeFountainElements(elements: Element[]): string {
  const blocks: string[] = [];
  let i = 0;
  while (i < elements.length) {
    const el = elements[i];
    if (el.type === "character") {
      const parts = [serializeElement(el)];
      i++;
      while (i < elements.length && DIALOGUE_PARTS.includes(elements[i].type)) {
        parts.push(serializeElement(elements[i]));
        i++;
      }
      // A cue with nothing under it would read back as action; keep it a cue.
      if (parts.length === 1) parts[0] = parts[0].startsWith("@") ? parts[0] : `@${parts[0]}`;
      blocks.push(parts.join("\n"));
      continue;
    }
    if (DIALOGUE_PARTS.includes(el.type)) {
      // Orphan dialogue without a cue: keep the text as action.
      blocks.push(serializeElement({ ...el, type: "action" }));
      i++;
      continue;
    }
    blocks.push(serializeElement(el));
    i++;
  }
  return blocks.join("\n\n") + "\n";
}

export function serializeFountain(script: Script): string {
  let head = "";
  if (script.title.length) {
    head =
      script.title
        .map((t) => {
          const [firstLine, ...more] = t.value.split("\n");
          return [`${t.key}: ${firstLine}`, ...more.map((m) => `   ${m}`)].join("\n");
        })
        .join("\n") + "\n\n";
  }
  return head + serializeFountainElements(script.elements) + metaBlock(script);
}

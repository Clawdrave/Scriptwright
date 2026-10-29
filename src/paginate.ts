import { type Element, type PrintingType, type Script, type StyleSpan, isPrinting, speakerName } from "./model.js";
import { DUAL, FORMATS, PAPER, type PaperGeometry, endsSentence, wrapText } from "./layout.js";

export type PageLineKind = "text" | "more" | "contd" | "continued_top" | "continued_bottom";

export interface PageLine {
  /** Body row, 0-based from the top text margin. */
  row: number;
  /** Column in characters from the left text margin. */
  col: number;
  text: string;
  spans: StyleSpan[];
  kind: PageLineKind;
  type?: PrintingType;
  elementId?: string;
  /** Character offset of this line within the element's plain text. */
  offset?: number;
  /** Revision label of a revised line. */
  revised?: string;
  /** Set on the first line of a scene heading. */
  sceneNumber?: string;
}

export interface Page {
  /** 1-based page number. */
  number: number;
  lines: PageLine[];
  /** Rows used, including spacing. */
  rows: number;
}

export interface Pagination {
  pages: Page[];
  geometry: PaperGeometry;
  /** Scene number for every scene heading id. */
  sceneNumbers: Map<string, string>;
  /** First and last page each printing element appears on. */
  elementPages: Map<string, { first: number; last: number }>;
  /** Printed cue text when it differs from the element text (auto CONT'D). */
  cueText: Map<string, string>;
}

interface Unit {
  el: number;
  type: PrintingType;
  lineInEl: number;
  lineCount: number;
  spaceBefore: number;
  height: number;
  /** Dialogue block this unit belongs to (character + parentheticals + dialogue). */
  block: number;
  lines: PageLine[];
  breakable: boolean;
}

function computeSceneNumbers(elements: Element[]): Map<string, string> {
  const nums = new Map<string, string>();
  let next = 1;
  for (const el of elements) {
    if (el.type !== "scene_heading") continue;
    if (el.sceneNumber) {
      nums.set(el.id, el.sceneNumber);
      const n = parseInt(el.sceneNumber, 10);
      if (!Number.isNaN(n) && /^\d+$/.test(el.sceneNumber)) next = n + 1;
    } else {
      nums.set(el.id, String(next++));
    }
  }
  return nums;
}

/** Same speaker resumes after action within a scene: print "NAME (CONT'D)". */
function computeCueText(script: Script): Map<string, string> {
  const out = new Map<string, string>();
  const { autoContd, contdText } = script.settings;
  if (!autoContd) return out;
  let lastSpeaker = "";
  let interrupted = false;
  for (const el of script.elements) {
    if (el.type === "scene_heading") {
      lastSpeaker = "";
      interrupted = false;
    } else if (el.type === "character") {
      const who = speakerName(el.text);
      const already = /\(\s*cont['’]?d\s*\)|\(\s*continuing\s*\)/i.test(el.text);
      if (who && who === lastSpeaker && interrupted && !already && !el.dual) {
        out.set(el.id, `${el.text} ${contdText}`);
      }
      lastSpeaker = who;
      interrupted = false;
    } else if (el.type === "action" || el.type === "shot") {
      interrupted = true;
    } else if (el.type === "transition" || el.type === "act_break" || el.type === "page_break") {
      lastSpeaker = "";
    }
  }
  return out;
}

function alignedCol(indent: number, width: number, align: string, len: number): number {
  if (align === "center") return indent + Math.max(0, Math.floor((width - len) / 2));
  if (align === "right") return indent + Math.max(0, width - len);
  return indent;
}

function elementLines(
  el: Element,
  text: string,
  fmt: { indent: number; width: number },
  type: PrintingType,
  sceneNumber: string | undefined,
): PageLine[] {
  const f = FORMATS[type];
  return wrapText(text, fmt.width, f.caps).map((w, i) => ({
    row: i,
    col: alignedCol(fmt.indent, fmt.width, f.align, w.text.length),
    text: w.text,
    spans: decorate(w.spans, w.text.length, f),
    kind: "text" as const,
    type,
    elementId: el.id,
    offset: w.start,
    revised: el.revised || undefined,
    sceneNumber: i === 0 ? sceneNumber : undefined,
  }));
}

/** Apply element-level bold/italic/underline on top of inline spans. */
function decorate(spans: StyleSpan[], len: number, f: { bold?: boolean; italic?: boolean; underline?: boolean }): StyleSpan[] {
  if (!f.bold && !f.italic && !f.underline) return spans;
  const base: StyleSpan = { start: 0, end: len, bold: !!f.bold, italic: !!f.italic, underline: !!f.underline };
  if (!spans.length) return len ? [base] : [];
  return spans.map((s) => ({ ...s, bold: s.bold || base.bold, italic: s.italic || base.italic, underline: s.underline || base.underline }));
}

type Group = { kind: "single"; el: number } | { kind: "dialogue"; els: number[] };

/** Printing elements as speeches (a cue with its parentheticals and dialogue) and single elements. */
function groupElements(els: Element[]): Group[] {
  const groups: Group[] = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    if (!isPrinting(el.type)) continue;
    if (el.type === "character") {
      const members = [i];
      let j = i + 1;
      for (; j < els.length; j++) {
        const t = els[j].type;
        if (t === "parenthetical" || t === "dialogue") members.push(j);
        else if (isPrinting(t)) break;
      }
      groups.push({ kind: "dialogue", els: members });
      i = members[members.length - 1];
      continue;
    }
    groups.push({ kind: "single", el: i });
  }
  return groups;
}

/** A speech followed by a speech whose cue is marked dual prints as two columns. */
const isDualPair = (els: Element[], grp: Group, next: Group | undefined): next is Group & { kind: "dialogue" } =>
  grp.kind === "dialogue" && next?.kind === "dialogue" && !!els[next.els[0]].dual;

export interface DualPair {
  /** Element index ranges, inclusive: the left column runs up to the right column's cue. */
  left: [number, number];
  right: [number, number];
}

/** Dual dialogue pairs, exactly as pagination lays them out. */
export function dualPairs(els: Element[]): DualPair[] {
  const groups = groupElements(els);
  const out: DualPair[] = [];
  for (let g = 0; g < groups.length; g++) {
    const grp = groups[g];
    const next = groups[g + 1];
    if (grp.kind === "dialogue" && isDualPair(els, grp, next)) {
      out.push({ left: [grp.els[0], next.els[0] - 1], right: [next.els[0], next.els[next.els.length - 1]] });
      g++;
    }
  }
  return out;
}

function buildUnits(script: Script, sceneNumbers: Map<string, string>, cueText: Map<string, string>): Unit[] {
  const els = script.elements;
  const units: Unit[] = [];
  let block = 0;
  const textOf = (el: Element) => cueText.get(el.id) ?? el.text;
  const groups = groupElements(els);

  for (let g = 0; g < groups.length; g++) {
    const grp = groups[g];
    const next = groups[g + 1];
    // Dual dialogue: this block plus the following block whose cue is marked dual.
    if (grp.kind === "dialogue" && isDualPair(els, grp, next)) {
      const colLines = (members: number[], offset: number) => {
        const lines: PageLine[] = [];
        let row = 0;
        for (const idx of members) {
          const el = els[idx];
          const t = el.type as "character" | "parenthetical" | "dialogue";
          const d = DUAL[t];
          for (const l of elementLines(el, textOf(el), { indent: offset + d.indent, width: d.width }, t, undefined)) {
            lines.push({ ...l, col: offset + d.indent, row: row++ });
          }
        }
        return { lines, height: row };
      };
      const left = colLines(grp.els, 0);
      const right = colLines(next.els, DUAL.rightColumn);
      units.push({
        el: grp.els[0],
        type: "character",
        lineInEl: 0,
        lineCount: 1,
        spaceBefore: FORMATS.character.spaceBefore,
        height: Math.max(left.height, right.height),
        block: ++block,
        lines: [...left.lines, ...right.lines],
        breakable: false,
      });
      g++;
      continue;
    }
    const members = grp.kind === "dialogue" ? grp.els : [grp.el];
    const blockId = grp.kind === "dialogue" ? ++block : 0;
    for (const idx of members) {
      const el = els[idx];
      const type = el.type as PrintingType;
      const f = FORMATS[type];
      if (type === "page_break") {
        units.push({ el: idx, type, lineInEl: 0, lineCount: 1, spaceBefore: 0, height: 0, block: 0, lines: [], breakable: true });
        continue;
      }
      const lines = elementLines(el, textOf(el), f, type, sceneNumbers.get(el.id));
      lines.forEach((l, k) => {
        units.push({
          el: idx,
          type,
          lineInEl: k,
          lineCount: lines.length,
          spaceBefore: k === 0 ? f.spaceBefore : 0,
          height: 1,
          block: blockId,
          lines: [{ ...l, row: 0 }],
          breakable: true,
        });
      });
    }
  }
  return units;
}

export function paginate(script: Script): Pagination {
  const geometry = PAPER[script.settings.paper];
  const capacity = geometry.linesPerPage;
  const sceneNumbers = computeSceneNumbers(script.elements);
  const cueText = computeCueText(script);
  const units = buildUnits(script, sceneNumbers, cueText);
  const n = units.length;
  const { moreText, contdText, breakOnSentences, sceneContinueds } = script.settings;

  // prefix[k] = rows used by units[0..k-1] including their space before.
  const prefix = new Array<number>(n + 1);
  prefix[0] = 0;
  for (let k = 0; k < n; k++) prefix[k + 1] = prefix[k] + units[k].spaceBefore + units[k].height;
  const rowsFor = (s: number, b: number) => prefix[b + 1] - prefix[s] - units[s].spaceBefore;

  const sameBlock = (a: number, b: number) =>
    a >= 0 && b < n && units[a].block !== 0 && units[a].block === units[b].block;
  const firstOf = (k: number) => k - units[k].lineInEl;
  const lastOf = (k: number) => firstOf(k) + units[k].lineCount - 1;
  const isSceneStart = (k: number) => k < n && units[k].type === "scene_heading" && units[k].lineInEl === 0;

  const pages: Page[] = [];
  let s = 0;
  // Speaker cue to repeat at the top of the next page after a dialogue split.
  let carryCue: string | null = null;
  let carryContinued = false;

  while (s < n) {
    if (units[s].type === "page_break") {
      s++;
      continue;
    }
    const top = (carryCue ? 1 : 0) + (carryContinued ? 2 : 0);
    const room = capacity - top;

    // Greedy fill: last unit that fits, stopping at a forced page break.
    let b = s;
    let forcedBreak = false;
    for (let k = s; k < n; k++) {
      if (units[k].type === "page_break") {
        forcedBreak = true;
        break;
      }
      if (rowsFor(s, k) > room) break;
      b = k;
    }
    const greedy = b;
    const atEnd = b >= n - 1 || (forcedBreak && units[b + 1]?.type === "page_break");

    if (!atEnd) {
      for (let guard = 0; guard < 64 && b > s; guard++) {
        const u = units[b];
        const nextInBlock = sameBlock(b, b + 1);
        let nb = b;
        if (!u.breakable) {
          break;
        } else if (FORMATS[u.type].keepWithNext && u.type !== "parenthetical") {
          // Scene headings, shots, cues and act breaks may not end a page.
          nb = firstOf(b) - 1;
        } else if (u.type === "parenthetical" && nextInBlock) {
          nb = firstOf(b) - 1;
        } else if (u.type === "action" && u.lineInEl < u.lineCount - 1) {
          nb = splitPoint(b, false);
        } else if (u.type === "dialogue" && (u.lineInEl < u.lineCount - 1 || nextInBlock)) {
          if (u.lineInEl < u.lineCount - 1) nb = splitPoint(b, true);
          if (nb === b && rowsFor(s, b) + 1 > room) nb = b - 1;
        }
        if (nb === b) break;
        b = nb;
      }
      if (b < s) b = greedy;
    }

    function splitPoint(k: number, dialogue: boolean): number {
      const first = firstOf(k);
      const last = lastOf(k);
      let nb = k;
      // Widow: at least two lines must carry over to the next page.
      if (last - nb < 2) nb = last - 2;
      // (MORE) needs a row of its own.
      if (dialogue && nb >= s && rowsFor(s, nb) + 1 > room) nb--;
      // Orphan: at least two lines must stay on this page.
      if (nb - first + 1 < 2) return first - 1;
      if (breakOnSentences) {
        for (let j = nb; j >= first + 1; j--) {
          const text = units[j].lines[0]?.text ?? "";
          if (endsSentence(text)) return j;
        }
      }
      return nb;
    }

    // Build the page.
    const lines: PageLine[] = [];
    let row = 0;
    if (carryContinued) {
      lines.push({ row: 0, col: 0, text: "CONTINUED:", spans: [], kind: "continued_top" });
      row = 2;
    }
    if (carryCue) {
      lines.push({ row, col: FORMATS.character.indent, text: carryCue, spans: [], kind: "contd" });
      row++;
    }
    for (let k = s; k <= b; k++) {
      const u = units[k];
      if (u.type === "page_break") continue;
      if (k !== s) row += u.spaceBefore;
      for (const l of u.lines) lines.push({ ...l, row: row + l.row });
      row += u.height;
    }

    carryCue = null;
    carryContinued = false;
    if (b + 1 < n && sameBlock(b, b + 1)) {
      lines.push({ row, col: FORMATS.character.indent, text: moreText, spans: [], kind: "more" });
      row++;
      const cueUnit = units[firstBlockUnit(b)];
      const cue = (cueUnit.lines[0]?.text ?? "").replace(/\s*\((?:CONT['’]?D|CONTINUING)\)\s*$/i, "");
      carryCue = `${cue} ${contdText}`;
    }
    let next = b + 1;
    while (next < n && units[next].type === "page_break") next++;
    if (sceneContinueds && next < n && !isSceneStart(next) && hasSceneBefore(b)) {
      lines.push({ row: capacity, col: FORMATS.transition.indent + 9, text: "(CONTINUED)", spans: [], kind: "continued_bottom" });
      carryContinued = true;
    }
    pages.push({ number: pages.length + 1, lines, rows: row });
    s = b + 1;
  }

  function firstBlockUnit(k: number): number {
    let j = k;
    while (j > 0 && sameBlock(j - 1, k)) j--;
    return j;
  }
  function hasSceneBefore(k: number): boolean {
    for (let j = k; j >= 0; j--) if (isSceneStart(j)) return true;
    return false;
  }

  if (pages.length === 0) pages.push({ number: 1, lines: [], rows: 0 });

  const elementPages = new Map<string, { first: number; last: number }>();
  for (const p of pages) {
    for (const l of p.lines) {
      if (!l.elementId) continue;
      const e = elementPages.get(l.elementId);
      if (e) e.last = p.number;
      else elementPages.set(l.elementId, { first: p.number, last: p.number });
    }
  }
  return { pages, geometry, sceneNumbers, elementPages, cueText };
}

/**
 * Render a page as monospace text, exactly as it prints: page number at top
 * right from page 2, scene numbers in the margins when enabled.
 */
export function renderPageText(page: Page, opts: { sceneNumbers: boolean; revisionMarks?: boolean }): string {
  const rows: string[] = [];
  const maxRow = page.lines.reduce((m, l) => Math.max(m, l.row), -1);
  for (let r = 0; r <= maxRow; r++) rows.push("");
  const gutter = opts.sceneNumbers ? 6 : 0;
  for (const l of page.lines) {
    let line = rows[l.row];
    const col = gutter + l.col;
    if (line.length < col) line += " ".repeat(col - line.length);
    line = line.slice(0, col) + l.text + line.slice(col + l.text.length);
    if (opts.sceneNumbers && l.sceneNumber) {
      line = l.sceneNumber.padEnd(gutter) + line.slice(gutter);
      line = line.padEnd(gutter + 61) + l.sceneNumber;
    }
    if (opts.revisionMarks && l.revised) line = line.padEnd(gutter + 64) + "*";
    rows[l.row] = line;
  }
  const header = page.number > 1 ? `${" ".repeat(gutter + 60 - String(page.number).length - 1)}${page.number}.` : "";
  return [header, "", ...rows.map((r) => r.trimEnd())].join("\n");
}

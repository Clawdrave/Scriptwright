import { type Element, type PrintingType, type ScriptSettings, type StyleSpan, parseInline } from "./model.js";

/**
 * Industry layout for Courier 12pt: 10 characters per inch, 6 lines per inch.
 * Columns are measured in characters from the left text margin (1.5").
 * Values follow the Trelby/Final Draft defaults.
 */
export interface ElementFormat {
  indent: number;
  width: number;
  spaceBefore: number;
  caps: boolean;
  align: "left" | "center" | "right";
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Must not be the last thing on a page (scene headings, cues, shots). */
  keepWithNext: boolean;
}

export const FORMATS: Record<PrintingType, ElementFormat> = {
  scene_heading: { indent: 0, width: 60, spaceBefore: 1, caps: true, align: "left", keepWithNext: true },
  action: { indent: 0, width: 60, spaceBefore: 1, caps: false, align: "left", keepWithNext: false },
  character: { indent: 22, width: 38, spaceBefore: 1, caps: true, align: "left", keepWithNext: true },
  parenthetical: { indent: 16, width: 25, spaceBefore: 0, caps: false, align: "left", keepWithNext: true },
  dialogue: { indent: 10, width: 35, spaceBefore: 0, caps: false, align: "left", keepWithNext: false },
  transition: { indent: 40, width: 20, spaceBefore: 1, caps: true, align: "right", keepWithNext: false },
  shot: { indent: 0, width: 60, spaceBefore: 1, caps: true, align: "left", keepWithNext: true },
  centered: { indent: 0, width: 60, spaceBefore: 1, caps: false, align: "center", keepWithNext: false },
  lyrics: { indent: 0, width: 60, spaceBefore: 1, caps: false, align: "left", italic: true, keepWithNext: false },
  act_break: { indent: 0, width: 60, spaceBefore: 1, caps: true, align: "center", underline: true, keepWithNext: true },
  page_break: { indent: 0, width: 60, spaceBefore: 0, caps: false, align: "left", keepWithNext: false },
};

/** Dual dialogue: two columns of 28 characters inside the 60-character text area. */
export const DUAL = {
  columnWidth: 28,
  rightColumn: 32,
  character: { indent: 6, width: 22 },
  parenthetical: { indent: 3, width: 22 },
  dialogue: { indent: 0, width: 28 },
};

export interface PaperGeometry {
  widthIn: number;
  heightIn: number;
  topIn: number;
  leftIn: number;
  linesPerPage: number;
}

export const PAPER: Record<ScriptSettings["paper"], PaperGeometry> = {
  letter: { widthIn: 8.5, heightIn: 11, topIn: 1, leftIn: 1.5, linesPerPage: 55 },
  a4: { widthIn: 8.27, heightIn: 11.69, topIn: 1, leftIn: 1.5, linesPerPage: 59 },
};

/** One printed line of an element, as a range into the element's plain text. */
export interface WrappedLine {
  text: string;
  start: number;
  spans: StyleSpan[];
}

/**
 * Word-wrap plain text to a column width. Honors forced "\n" breaks, breaks
 * after spaces and hyphens, and hard-splits words longer than the width.
 */
export function wrapPlain(plain: string, width: number): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let pos = 0;
  for (const segment of plain.split("\n")) {
    const segStart = pos;
    let lineStart = 0;
    const s = segment;
    if (s.length === 0) out.push({ start: segStart, end: segStart });
    while (lineStart < s.length) {
      if (s.length - lineStart <= width) {
        out.push({ start: segStart + lineStart, end: segStart + s.length });
        break;
      }
      let brk = -1;
      for (let i = lineStart + width; i > lineStart; i--) {
        if (s[i] === " ") {
          brk = i;
          break;
        }
        if (s[i - 1] === "-" && i - lineStart <= width) {
          brk = i;
          break;
        }
      }
      if (brk <= lineStart) brk = lineStart + width;
      let end = brk;
      while (end > lineStart && s[end - 1] === " ") end--;
      out.push({ start: segStart + lineStart, end: segStart + end });
      lineStart = brk;
      while (lineStart < s.length && s[lineStart] === " ") lineStart++;
    }
    pos += segment.length + 1;
  }
  return out;
}

function clipSpans(spans: StyleSpan[], start: number, end: number): StyleSpan[] {
  const out: StyleSpan[] = [];
  for (const sp of spans) {
    const s = Math.max(sp.start, start);
    const e = Math.min(sp.end, end);
    if (e > s) out.push({ ...sp, start: s - start, end: e - start });
  }
  return out;
}

const wrapCache = new Map<string, WrappedLine[]>();

/** Wrap display text into printed lines. Results are cached by text and width. */
export function wrapText(text: string, width: number, caps: boolean): WrappedLine[] {
  const key = `${width}|${caps ? 1 : 0}|${text}`;
  const hit = wrapCache.get(key);
  if (hit) return hit;
  const { plain, spans } = parseInline(text);
  const shown = caps ? plain.toUpperCase() : plain;
  const lines = wrapPlain(shown, width).map((r) => ({
    text: shown.slice(r.start, r.end),
    start: r.start,
    spans: clipSpans(spans, r.start, r.end),
  }));
  if (wrapCache.size > 50000) wrapCache.clear();
  wrapCache.set(key, lines);
  return lines;
}

/** A printed line that ends a sentence, so a page can break after it cleanly. */
export function endsSentence(line: string): boolean {
  return /[.!?…]["'”’)\]]*$/.test(line.trimEnd()) || /--$/.test(line.trimEnd());
}

export function formatFor(el: Element): ElementFormat {
  return FORMATS[el.type as PrintingType];
}

import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_SETTINGS, type Element, type ElementType, type Script, type TitleEntry, makeElement } from "../model.js";
import { isCueLike } from "../fountain.js";

// Reconstruct a screenplay from a PDF by classifying each printed line by its
// indentation. Column positions are measured per document, since real
// scripts drift from the textbook margins.

interface PdfLine {
  page: number;
  x: number;
  y: number;
  endX: number;
  text: string;
  sceneNumber?: string;
}

const SCENE_RE = /^(?:\d+[A-Z]?\s+)?(?:INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E)[.\s]/;
const SCENE_NUM_RE = /^\d{1,4}[A-Z]{0,2}\.?$/;

type TextItem = { x: number; w: number; s: string };

async function extractLines(data: Uint8Array): Promise<{ lines: PdfLine[]; pageCount: number; charW: number; pageWidth: number; pageHeight: number }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const fonts = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts") + sep).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: false, verbosity: 0, standardFontDataUrl: fonts });
  const doc = await task.promise;
  const grouped: Array<{ page: number; y: number; items: TextItem[] }> = [];
  const widths: number[] = [];
  let pageWidth = 612;
  let pageHeight = 792;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    pageWidth = vp.width;
    pageHeight = vp.height;
    const content = await page.getTextContent();
    const rows = new Map<number, TextItem[]>();
    for (const it of content.items as Array<{ str: string; transform: number[]; width: number }>) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4];
      const y = pageHeight - it.transform[5];
      const key = Math.round(y / 2);
      const row = rows.get(key) ?? rows.get(key - 1) ?? rows.get(key + 1);
      // Some apps fake bold by drawing the same text twice at the same spot.
      if (row?.some((o) => o.s === it.str && Math.abs(o.x - x) < 1.5)) continue;
      if (row) row.push({ x, w: it.width, s: it.str });
      else rows.set(key, [{ x, w: it.width, s: it.str }]);
      const trimmed = it.str.replace(/\s+$/, "");
      if (trimmed.length >= 3 && it.width > 0) widths.push(it.width / it.str.length);
    }
    for (const [key, items] of rows) {
      items.sort((a, b) => a.x - b.x);
      grouped.push({ page: p, y: key * 2, items });
    }
    page.cleanup();
  }
  widths.sort((a, b) => a - b);
  const charW = widths.length ? widths[Math.floor(widths.length / 2)] : 7.2;
  const lines: PdfLine[] = grouped.map(({ page, y, items }) => {
    let text = "";
    let cursor = items[0].x;
    for (const it of items) {
      const gap = Math.round((it.x - cursor) / charW);
      if (text && gap > 0) text += " ".repeat(Math.min(gap, 40));
      text += it.s;
      cursor = it.x + it.w;
    }
    return { page, x: items[0].x, y, endX: cursor, text: text.replace(/\s+$/, "") };
  });
  lines.sort((a, b) => a.page - b.page || a.y - b.y);
  const pageCount = doc.numPages;
  await task.destroy();
  return { lines, pageCount, charW, pageWidth, pageHeight };
}

function mode(values: number[]): number {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = 0;
  let bestN = -1;
  for (const [v, n] of counts) if (n > bestN) [best, bestN] = [v, n];
  return best;
}

export interface PdfImportResult {
  script: Script;
  pageCount: number;
  hasTitlePage: boolean;
}

export async function importPdf(data: Uint8Array): Promise<PdfImportResult> {
  const { lines: raw, pageCount, charW, pageWidth, pageHeight } = await extractLines(data);
  if (!raw.length) throw new Error("No text found in PDF (it may be a scan that needs OCR)");

  // Action column: the leftmost left edge that is common. (The most common
  // edge can be the dialogue column in talky scripts.)
  const col = (x: number) => Math.round(x / charW);
  const edgeCounts = new Map<number, number>();
  for (const l of raw) if (l.text.length > 12) edgeCounts.set(col(l.x), (edgeCounts.get(col(l.x)) ?? 0) + 1);
  const busiest = Math.max(0, ...edgeCounts.values());
  const common = [...edgeCounts].filter(([, n]) => n >= Math.max(5, busiest * 0.15)).map(([c]) => c);
  // Too short to measure: use the standard 1.5" margin if lines start there,
  // otherwise the leftmost edge.
  const standard = col(1.5 * 72);
  const edges = raw.map((l) => col(l.x));
  const fallback = edges.some((c) => Math.abs(c - standard) <= 2) ? standard : Math.min(...edges);
  const action = common.length ? Math.min(...common) : fallback;
  const rel = (l: PdfLine) => col(l.x) - action;

  // Strip margin furniture: page numbers, scene numbers, (MORE), CONTINUED.
  const lines: PdfLine[] = [];
  for (const l of raw) {
    const t = l.text.trim();
    const topBand = l.y < pageHeight * 0.09;
    const bottomBand = l.y > pageHeight * 0.92;
    if ((topBand || bottomBand) && /^(?:page\s*)?\d+\.?$|^\d+\.?\s+(?:\(?CONTINUED\)?:?)?$/i.test(t)) continue;
    if (/^\(?\s*CONTINUED\s*\)?:?\s*(?:\(\d+\))?$/i.test(t) || /^CONTINUED:\s*\(\d+\)$/i.test(t)) continue;
    if (/^\(\s*MORE\s*\)$/i.test(t)) {
      lines.push({ ...l, text: "\u0000MORE" });
      continue;
    }
    // Revision asterisks in the right margin.
    let text = l.text.replace(/\s{2,}\*+$/, "");
    if (!text.trim() || text.trim() === "*") continue;
    let x = l.x;
    let sceneNumber: string | undefined;
    // Leading scene number in the left margin.
    const lead = /^(\s*)(\d{1,4}[A-Z]{0,2}\.?)(\s{2,})(\S.*)$/.exec(text);
    if (lead && rel(l) < -1) {
      sceneNumber = lead[2].replace(/\.$/, "");
      x = l.x + (lead[1].length + lead[2].length + lead[3].length) * charW;
      text = lead[4];
    }
    // Trailing scene number in the right margin.
    const trail = /^(.*\S)\s{2,}(\d{1,4}[A-Z]{0,2}\.?)$/.exec(text);
    if (trail && SCENE_RE.test(trail[1].toUpperCase())) {
      sceneNumber ??= trail[2].replace(/\.$/, "");
      text = trail[1];
    }
    if (SCENE_NUM_RE.test(text.trim()) && (rel({ ...l, x }) < -1 || l.x > pageWidth * 0.8)) continue;
    lines.push({ ...l, x, text: text.trim(), sceneNumber });
  }

  // Title page: page 1 without any scene heading when there are later pages.
  const hasTitlePage = pageCount > 1 && !lines.some((l) => l.page === 1 && SCENE_RE.test(l.text));
  const title: TitleEntry[] = [];
  if (hasTitlePage) {
    const center = pageWidth / 2;
    const p1 = lines.filter((l) => l.page === 1);
    const centered = p1.filter((l) => Math.abs((l.x + l.endX) / 2 - center) < 40).map((l) => l.text);
    const creditAt = centered.findIndex((t) => /^(written by|screenplay by|teleplay by|by)$/i.test(t));
    if (centered.length) title.push({ key: "Title", value: centered.slice(0, creditAt > 0 ? creditAt : 1).join("\n") });
    if (creditAt > 0) {
      title.push({ key: "Credit", value: centered[creditAt] });
      const authors = centered.slice(creditAt + 1, creditAt + 4);
      if (authors.length) title.push({ key: "Author", value: authors.join("\n") });
    }
  }
  const body = hasTitlePage ? lines.filter((l) => l.page > 1) : lines;

  // Measure the dialogue, parenthetical and character columns from the cues.
  const cueCols: number[] = [];
  const dlgCols: number[] = [];
  for (let i = 0; i + 1 < body.length; i++) {
    const r = rel(body[i]);
    if (r >= 14 && r <= 32 && isCueLike(body[i].text) && body[i + 1].page === body[i].page) {
      cueCols.push(r);
      const nr = rel(body[i + 1]);
      if (nr >= 5 && nr < r && !body[i + 1].text.startsWith("(")) dlgCols.push(nr);
    }
  }
  const cue = cueCols.length ? mode(cueCols) : 22;
  const dlg = dlgCols.length ? mode(dlgCols) : 10;

  const classify = (l: PdfLine): ElementType => {
    const r = rel(l);
    const t = l.text;
    if (t === "\u0000MORE") return "dialogue";
    if (r <= 3 && SCENE_RE.test(t)) return "scene_heading";
    if (r <= 3) return "action";
    if (/TO:$|^FADE (?:OUT|TO BLACK)|^CUT TO BLACK/.test(t) && r >= cue + 5) return "transition";
    if (l.endX > pageWidth * 0.8 && r > cue + 8 && t === t.toUpperCase()) return "transition";
    if (Math.abs(r - cue) <= 4 && isCueLike(t)) return "character";
    if (t.startsWith("(") && r > dlg && r < cue) return "parenthetical";
    if (Math.abs(r - dlg) <= 3) return "dialogue";
    if (r > dlg && r < cue && t.startsWith("(")) return "parenthetical";
    return r < dlg ? "action" : "dialogue";
  };

  const elements: Element[] = [];
  let prev: { line: PdfLine; type: ElementType; el: Element } | null = null;
  let more = false;
  let resume = false;
  let inParen = false;
  const lineH = 12;
  for (const l of body) {
    if (l.text === "\u0000MORE") {
      more = true;
      continue;
    }
    let type = classify(l);
    // A wrapped parenthetical continues on the next line at the dialogue-ish column.
    if (inParen && prev && prev.line.page === l.page && (type === "dialogue" || type === "parenthetical")) type = "parenthetical";
    const gap = prev && prev.line.page === l.page ? l.y - prev.line.y : Infinity;
    // "NAME (CONT'D)" after (MORE) at the top of a page continues the speech.
    if (more && type === "character") {
      more = false;
      resume = true;
      continue;
    }
    // Action carried over a page break mid-sentence is one paragraph.
    const pageTurn = prev && l.page === prev.line.page + 1 && type === "action" && prev.type === "action" && !/[.!?:"')\]]$/.test(prev.line.text);
    const joinable = type !== "character" && type !== "scene_heading" && type !== "transition";
    const continues = prev && type === prev.type && joinable && (gap <= lineH * 1.5 || resume || pageTurn);
    more = false;
    resume = false;
    if (prev && continues) {
      prev.el.text += (prev.el.text.endsWith("-") ? "" : " ") + l.text;
      prev.line = l;
      if (type === "parenthetical") inParen = !l.text.trimEnd().endsWith(")");
      continue;
    }
    const extra: Partial<Element> = {};
    if (type === "scene_heading" && l.sceneNumber) extra.sceneNumber = l.sceneNumber;
    let text = l.text;
    if (type === "scene_heading") text = text.replace(/^\d+[A-Z]?\s+/, "");
    const el = makeElement(type, text, extra);
    elements.push(el);
    inParen = type === "parenthetical" && !text.trimEnd().endsWith(")");
    prev = { line: l, type, el };
  }

  return { script: { title, elements, settings: { ...DEFAULT_SETTINGS } }, pageCount, hasTitlePage };
}

export async function readPdf(data: Uint8Array): Promise<Script> {
  return (await importPdf(data)).script;
}

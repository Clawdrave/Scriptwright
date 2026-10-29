import PDFDocument from "pdfkit";
import { REVISION_COLORS, REVISION_ORDER, type Script, stripInline } from "../model.js";
import { type Pagination, type PageLine } from "../paginate.js";
import { type FontStyle, fontRuns, scriptFaces } from "./fonts.js";

const CHAR_W = 7.2; // Courier 12pt advance: 10 characters per inch
const LINE_H = 12; // 6 lines per inch
const IN = 72;

function styleOf(bold: boolean, italic: boolean): FontStyle {
  if (bold && italic) return "boldItalic";
  if (bold) return "bold";
  if (italic) return "italic";
  return "regular";
}

/**
 * Draw text on the 10-pitch grid in embedded Courier Prime. Each run is
 * placed at its own column so the grid never drifts, and characters Courier
 * Prime lacks fall back to Courier New.
 */
function put(doc: PDFKit.PDFDocument, text: string, x: number, y: number, style: FontStyle = "regular", underline = false): void {
  const faces = scriptFaces()[style];
  for (const run of fontRuns(text, faces)) {
    doc.font(run.face.name).text(run.text, x + run.at * CHAR_W, y, { lineBreak: false, lineGap: 0 });
  }
  if (underline && text.trim()) {
    doc
      .moveTo(x, y + 10.5)
      .lineTo(x + text.length * CHAR_W, y + 10.5)
      .lineWidth(0.6)
      .stroke();
  }
}

function drawLine(doc: PDFKit.PDFDocument, line: PageLine, x0: number, y: number): void {
  let pos = 0;
  const draw = (from: number, to: number, bold = false, italic = false, underline = false) => {
    if (to > from) put(doc, line.text.slice(from, to), x0 + (line.col + from) * CHAR_W, y, styleOf(bold, italic), underline);
  };
  for (const sp of line.spans) {
    draw(pos, sp.start);
    draw(sp.start, sp.end, sp.bold, sp.italic, sp.underline);
    pos = sp.end;
  }
  draw(pos, line.text.length);
}

function drawTitlePage(doc: PDFKit.PDFDocument, script: Script, widthPt: number, heightPt: number): void {
  const get = (k: string) => script.title.find((t) => t.key.toLowerCase() === k)?.value;
  const centered = (text: string, y: number) => {
    const lines = text.split("\n").map((l) => stripInline(l).trim());
    lines.forEach((l, i) => put(doc, l, (widthPt - l.length * CHAR_W) / 2, y + i * LINE_H));
    return y + lines.length * LINE_H;
  };
  let y = 3.5 * IN;
  const title = get("title");
  if (title) y = centered(title.toUpperCase(), y) + 4 * LINE_H;
  const author = get("author") ?? get("authors");
  const credit = get("credit") ?? (author ? "Written by" : undefined);
  if (credit) y = centered(credit, y) + LINE_H;
  if (author) y = centered(author, y) + 2 * LINE_H;
  const source = get("source");
  if (source) y = centered(source, y) + 2 * LINE_H;
  const notes = get("notes");
  if (notes) centered(notes, y);

  const bottom = heightPt - 1.5 * IN;
  const leftBlock = [get("contact"), get("copyright")].filter(Boolean).join("\n");
  if (leftBlock) {
    const lines = leftBlock.split("\n").map((l) => stripInline(l));
    lines.forEach((l, i) => put(doc, l, 1.5 * IN, bottom - (lines.length - 1 - i) * LINE_H));
  }
  const draft = get("draft date") ?? get("date");
  if (draft) {
    const lines = draft.split("\n");
    lines.forEach((l, i) => put(doc, l, widthPt - 1 * IN - l.length * CHAR_W, bottom - (lines.length - 1 - i) * LINE_H));
  }
}

export function writePdf(script: Script, pag: Pagination): Promise<Buffer> {
  const g = pag.geometry;
  const widthPt = g.widthIn * IN;
  const heightPt = g.heightIn * IN;
  const title = script.title.find((t) => t.key.toLowerCase() === "title")?.value;
  const author = script.title.find((t) => /^authors?$/i.test(t.key))?.value;
  const doc = new PDFDocument({
    size: [widthPt, heightPt],
    margin: 0,
    autoFirstPage: false,
    info: { Title: title ? stripInline(title).replace(/\n/g, " ") : "Screenplay", Author: author ?? "", Creator: "Scriptwright" },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  for (const faces of Object.values(scriptFaces())) for (const f of faces) doc.registerFont(f.name, f.data);

  if (script.title.length) {
    doc.addPage();
    doc.fontSize(12).fillColor("black");
    drawTitlePage(doc, script, widthPt, heightPt);
  }

  const x0 = g.leftIn * IN;
  const rightEdge = x0 + 60 * CHAR_W;
  const showNumbers = script.settings.sceneNumbers;
  const s = script.settings;
  for (const page of pag.pages) {
    doc.addPage();
    // A revised page takes its latest revision's colour (like the coloured
    // paper it would be printed on) and names the revision in its header.
    const rev = page.lines.map((l) => l.revised).filter((r): r is string => !!r).sort((a, b) => REVISION_ORDER.indexOf(b) - REVISION_ORDER.indexOf(a))[0];
    if (rev && s.colorRevisedPages && REVISION_COLORS[rev]) doc.rect(0, 0, widthPt, heightPt).fill(REVISION_COLORS[rev].paper);
    doc.fontSize(12).fillColor("black");
    if (page.number > 1) {
      const label = `${page.number}.`;
      put(doc, label, rightEdge - label.length * CHAR_W, 0.5 * IN);
    }
    if (rev) {
      const date = s.revisionDate ? ` ${s.revisionDate.slice(5, 7)}/${s.revisionDate.slice(8, 10)}/${s.revisionDate.slice(2, 4)}` : "";
      put(doc, `${rev} Rev.${date}`, x0, 0.5 * IN);
    }
    for (const line of page.lines) {
      const y = g.topIn * IN + line.row * LINE_H;
      drawLine(doc, line, x0, y);
      if (showNumbers && line.sceneNumber) {
        put(doc, line.sceneNumber, x0 - (line.sceneNumber.length + 4) * CHAR_W, y);
        put(doc, line.sceneNumber, rightEdge + 3 * CHAR_W, y);
      }
      if (line.revised) put(doc, "*", rightEdge + (showNumbers ? 9 : 4) * CHAR_W, y);
    }
  }
  doc.end();
  return done;
}

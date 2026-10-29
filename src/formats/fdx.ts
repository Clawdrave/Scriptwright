import { DEFAULT_SETTINGS, type Element, type ElementType, type Script, type TitleEntry, makeElement, parseInline } from "../model.js";
import { type XNode, child, childrenOf, esc, parseXml, runsToFountain, textContent } from "./xml.js";

const FDX_TO_TYPE: Record<string, ElementType> = {
  "Scene Heading": "scene_heading",
  Action: "action",
  Character: "character",
  Parenthetical: "parenthetical",
  Dialogue: "dialogue",
  Transition: "transition",
  Shot: "shot",
  General: "action",
  "New Act": "act_break",
  "End of Act": "act_break",
  Lyrics: "lyrics",
  "Cast List": "action",
};

const TYPE_TO_FDX: Partial<Record<ElementType, string>> = {
  scene_heading: "Scene Heading",
  action: "Action",
  character: "Character",
  parenthetical: "Parenthetical",
  dialogue: "Dialogue",
  transition: "Transition",
  shot: "Shot",
  act_break: "New Act",
  lyrics: "Lyrics",
  centered: "Action",
};

const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), "g");

function paragraphText(p: XNode): string {
  const runs = childrenOf(p, "Text").map((t) => {
    const style = t.attrs.Style ?? "";
    return {
      text: textContent(t).replace(LINE_SEPARATOR, "\n"),
      bold: /Bold/.test(style),
      italic: /Italic/.test(style),
      underline: /Underline/.test(style),
    };
  });
  return runsToFountain(runs);
}

function readParagraph(p: XNode, out: Element[], dual: boolean): void {
  for (const note of childrenOf(p, "ScriptNote")) {
    const text = childrenOf(note, "Paragraph").map(paragraphText).join("\n").trim();
    if (text) out.push(makeElement("note", text));
  }
  const dd = child(p, "DualDialogue");
  if (dd) {
    let cues = 0;
    for (const inner of childrenOf(dd, "Paragraph")) {
      const isCue = inner.attrs.Type === "Character";
      if (isCue) cues++;
      readParagraph(inner, out, isCue && cues === 2);
    }
    return;
  }
  if (p.attrs.StartsNewPage === "Yes" && out.length) out.push(makeElement("page_break", ""));
  const type = FDX_TO_TYPE[p.attrs.Type ?? ""] ?? "action";
  const text = paragraphText(p);
  if (!text.trim()) return;
  const extra: Partial<Element> = {};
  if (type === "scene_heading" && p.attrs.Number) extra.sceneNumber = p.attrs.Number;
  if (dual) extra.dual = true;
  const centered = type === "action" && p.attrs.Alignment === "Center";
  out.push(makeElement(centered ? "centered" : type, text, extra));
}

function readTitle(tp: XNode | undefined): TitleEntry[] {
  const lines = childrenOf(child(tp, "Content"), "Paragraph").map((p) => ({
    text: paragraphText(p).trim(),
    centered: p.attrs.Alignment === "Center",
  }));
  const entries: TitleEntry[] = [];
  const centered = lines.filter((l) => l.centered && l.text);
  const left = lines.filter((l) => !l.centered && l.text);
  const creditAt = centered.findIndex((l) => /^(written by|screenplay by|teleplay by|by)$/i.test(l.text));
  if (centered.length) entries.push({ key: "Title", value: centered.slice(0, creditAt > 0 ? creditAt : 1).map((l) => l.text).join("\n") });
  if (creditAt > 0) {
    entries.push({ key: "Credit", value: centered[creditAt].text });
    const authors = centered.slice(creditAt + 1).map((l) => l.text);
    if (authors.length) entries.push({ key: "Author", value: authors.join("\n") });
  }
  if (left.length) entries.push({ key: "Contact", value: left.map((l) => l.text).join("\n") });
  return entries;
}

export function readFdx(xml: string): Script {
  const root = parseXml(xml).find((n) => n.tag === "FinalDraft");
  if (!root) throw new Error("Not a Final Draft (.fdx) file");
  const elements: Element[] = [];
  for (const p of childrenOf(child(root, "Content"), "Paragraph")) readParagraph(p, elements, false);
  return { title: readTitle(child(root, "TitlePage")), elements, settings: { ...DEFAULT_SETTINGS } };
}

function textRuns(text: string): string {
  const { plain, spans } = parseInline(text);
  const parts: string[] = [];
  let pos = 0;
  const run = (s: string, sp?: { bold: boolean; italic: boolean; underline: boolean }) => {
    if (!s) return;
    const style = sp ? [sp.bold && "Bold", sp.italic && "Italic", sp.underline && "Underline"].filter(Boolean).join("+") : "";
    parts.push(`<Text${style ? ` Style="${style}"` : ""}>${esc(s)}</Text>`);
  };
  for (const sp of spans) {
    run(plain.slice(pos, sp.start));
    run(plain.slice(sp.start, sp.end), sp);
    pos = sp.end;
  }
  run(plain.slice(pos));
  return parts.join("") || "<Text></Text>";
}

function paragraphXml(el: Element, number?: string, newPage = false): string {
  const type = TYPE_TO_FDX[el.type] ?? "Action";
  const attrs = [`Type="${type}"`];
  if (number) attrs.push(`Number="${esc(number)}"`);
  if (el.type === "centered") attrs.push('Alignment="Center"');
  if (newPage) attrs.push('StartsNewPage="Yes"');
  return `<Paragraph ${attrs.join(" ")}>${textRuns(el.text)}</Paragraph>`;
}

export function writeFdx(script: Script, sceneNumbers?: Map<string, string>): string {
  const out: string[] = [];
  const els = script.elements;
  let newPage = false;
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    if (el.type === "section" || el.type === "synopsis" || el.type === "boneyard") continue;
    if (el.type === "note") {
      out.push(`<Paragraph Type="Action"><ScriptNote><Paragraph><Text>${esc(el.text)}</Text></Paragraph></ScriptNote></Paragraph>`);
      continue;
    }
    if (el.type === "page_break") {
      newPage = true;
      continue;
    }
    // Dual dialogue: wrap this block and the following dual block together.
    if (el.type === "character") {
      const blockEnd = (start: number) => {
        let j = start + 1;
        while (j < els.length && (els[j].type === "parenthetical" || els[j].type === "dialogue")) j++;
        return j;
      };
      const end = blockEnd(i);
      if (end < els.length && els[end].type === "character" && els[end].dual) {
        const end2 = blockEnd(end);
        const inner = els.slice(i, end2).map((e) => paragraphXml(e));
        out.push(`<Paragraph${newPage ? ' StartsNewPage="Yes"' : ""}><DualDialogue>${inner.join("")}</DualDialogue></Paragraph>`);
        newPage = false;
        i = end2 - 1;
        continue;
      }
    }
    out.push(paragraphXml(el, el.type === "scene_heading" ? sceneNumbers?.get(el.id) ?? el.sceneNumber : undefined, newPage));
    newPage = false;
  }

  const tp = (key: string) => script.title.find((t) => t.key.toLowerCase() === key)?.value;
  const centered = (s: string) => `<Paragraph Alignment="Center" Type="Action">${textRuns(s)}</Paragraph>`;
  const blank = `<Paragraph Type="Action"><Text></Text></Paragraph>`;
  const title: string[] = [];
  if (script.title.length) {
    title.push(...Array(16).fill(blank));
    for (const line of (tp("title") ?? "").split("\n")) title.push(centered(line));
    title.push(blank, centered(tp("credit") ?? "Written by"), blank);
    for (const line of (tp("authors") ?? tp("author") ?? "").split("\n")) title.push(centered(line));
    const contact = tp("contact");
    if (contact) {
      title.push(...Array(12).fill(blank));
      for (const line of contact.split("\n")) title.push(`<Paragraph Type="Action">${textRuns(line)}</Paragraph>`);
    }
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
<Content>
${out.join("\n")}
</Content>
<TitlePage>
<Content>
${title.join("\n")}
</Content>
</TitlePage>
</FinalDraft>
`;
}

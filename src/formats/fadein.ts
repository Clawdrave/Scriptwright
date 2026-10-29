import JSZip from "jszip";
import { randomUUID } from "node:crypto";
import { DEFAULT_SETTINGS, type Element, type ElementType, type Script, type TitleEntry, makeElement, parseInline } from "../model.js";
import { dualPairs } from "../paginate.js";
import { type XNode, child, childrenOf, esc, parseXml, runsToFountain, textContent } from "./xml.js";

// Fade In stores scripts as a zip holding document.xml in Open Screenplay Format.
// Fade In 5 writes version 50: paragraph styles name their style with
// `basestyle` (older files: `basestylename`), and per-paragraph flags such as
// `dualdialogue` and `pagebreakbefore` sit on the paragraph's <style>. Dual
// dialogue is flagged on every paragraph of both speeches.

const STYLE_TO_TYPE: Record<string, ElementType> = {
  "Scene Heading": "scene_heading",
  Action: "action",
  Character: "character",
  Parenthetical: "parenthetical",
  Dialogue: "dialogue",
  Transition: "transition",
  Shot: "shot",
  "New Act": "act_break",
  "End of Act": "act_break",
  "Teaser/Act One": "act_break",
  "Act Heading": "act_break",
  Lyrics: "lyrics",
};

const TYPE_TO_STYLE: Partial<Record<ElementType, string>> = {
  scene_heading: "Scene Heading",
  action: "Action",
  character: "Character",
  parenthetical: "Parenthetical",
  dialogue: "Dialogue",
  transition: "Transition",
  shot: "Shot",
  act_break: "New Act",
  lyrics: "Action",
  centered: "Action",
};

const truthy = (v: string | undefined) => v === "1" || v === "true";

function paraText(para: XNode): string {
  const runs = childrenOf(para, "text").map((t) => ({
    text: textContent(t).replace(/<br>/g, "\n"),
    bold: truthy(t.attrs.bold),
    italic: truthy(t.attrs.italic),
    underline: truthy(t.attrs.underline),
  }));
  return runsToFountain(runs).replace(/\r\n?/g, "\n");
}

const baseOf = (style: XNode | undefined) => style?.attrs.basestyle ?? style?.attrs.basestylename;

function paraType(para: XNode, styleTypes: Map<string, ElementType>): { type: ElementType; align?: string } {
  const style = child(para, "style");
  const name = baseOf(style) ?? style?.attrs.name ?? "Action";
  const type = STYLE_TO_TYPE[name] ?? styleTypes.get(name) ?? "action";
  return { type, align: style?.attrs.align };
}

function readTitlePage(titlepage: XNode | undefined): TitleEntry[] {
  const entries: TitleEntry[] = [];
  const contact: string[] = [];
  const notes: string[] = [];
  let creditNext = false;
  for (const para of childrenOf(titlepage, "para")) {
    const text = paraText(para).trim();
    if (!text) continue;
    const bookmark = para.attrs.bookmark;
    const align = child(para, "style")?.attrs.align;
    if (bookmark === "Title") entries.push({ key: "Title", value: text });
    else if (bookmark === "Author") entries.push({ key: "Author", value: text });
    else if (/^(written by|screenplay by|teleplay by|story by|by)$/i.test(text)) {
      entries.push({ key: "Credit", value: text });
      creditNext = true;
      continue;
    } else if (creditNext && align === "center") entries.push({ key: "Author", value: text });
    else if (align === "center") notes.push(text);
    else contact.push(text);
    creditNext = false;
  }
  if (contact.length) entries.push({ key: "Contact", value: contact.join("\n") });
  if (notes.length) entries.push({ key: "Notes", value: notes.join("\n") });
  return entries;
}

export async function readFadeIn(data: Uint8Array): Promise<Script> {
  const zip = await JSZip.loadAsync(data);
  const file = zip.file("document.xml");
  if (!file) throw new Error("Not a .fadein file: document.xml is missing");
  const root = parseXml(await file.async("string")).find((n) => n.tag === "document");
  if (!root) throw new Error("Not an Open Screenplay Format document");

  // Custom styles inherit from built-in ones through basestyle.
  const styleTypes = new Map<string, ElementType>();
  for (const st of childrenOf(child(root, "styles"), "style")) {
    const base = STYLE_TO_TYPE[baseOf(st) ?? ""] ?? STYLE_TO_TYPE[st.attrs.name ?? ""];
    if (st.attrs.actbreak === "1") styleTypes.set(st.attrs.name, "act_break");
    else if (base) styleTypes.set(st.attrs.name, base);
  }

  const elements: Element[] = [];
  // A flagged speech waits for the next flagged speech: that one is the right column.
  let leftOpen = false;
  for (const para of childrenOf(child(root, "paragraphs"), "para")) {
    const { type, align } = paraType(para, styleTypes);
    const style = child(para, "style");
    if (truthy(style?.attrs.pagebreakbefore) || truthy(para.attrs.page_break)) elements.push(makeElement("page_break", ""));
    if (para.attrs.synopsis) elements.push(makeElement("synopsis", para.attrs.synopsis));
    const text = paraText(para);
    if (para.attrs.note) elements.push(makeElement("note", para.attrs.note));
    if (!text.trim()) continue;
    const extra: Partial<Element> = {};
    if (type === "scene_heading" && para.attrs.number) extra.sceneNumber = para.attrs.number;
    if (type === "character") {
      if (truthy(para.attrs.dualdialogue)) extra.dual = true; // version 20: only the right cue is flagged
      else if (truthy(style?.attrs.dualdialogue)) {
        if (leftOpen) extra.dual = true;
        leftOpen = !leftOpen;
      } else leftOpen = false;
    } else if (type !== "parenthetical" && type !== "dialogue") leftOpen = false;
    const finalType: ElementType = type === "action" && align === "center" ? "centered" : type;
    elements.push(makeElement(finalType, text, extra));
  }

  const s = child(root, "settings")?.attrs ?? {};
  const settings = { ...DEFAULT_SETTINGS };
  if (s.more_text) settings.moreText = s.more_text;
  if (s.cont_text) settings.contdText = s.cont_text;
  if (s.dialogue_continues) settings.autoContd = truthy(s.dialogue_continues);
  if (s.break_on_sentences) settings.breakOnSentences = truthy(s.break_on_sentences);
  if (s.scenes_continue) settings.sceneContinueds = truthy(s.scenes_continue);
  if (s.scene_numbering) settings.sceneNumbers = truthy(s.scene_numbering);
  if (s.page_height && Number(s.page_height) > 2900) settings.paper = "a4";

  return { title: readTitlePage(child(root, "titlepage")), elements, settings };
}

/** Text runs in OSF form from Fountain inline markup. */
function runsXml(text: string): string {
  const { plain, spans } = parseInline(text);
  const out: string[] = [];
  let pos = 0;
  const run = (s: string, sp?: { bold: boolean; italic: boolean; underline: boolean }) => {
    if (!s) return;
    const attrs = sp ? `${sp.bold ? ' bold="1"' : ""}${sp.italic ? ' italic="1"' : ""}${sp.underline ? ' underline="1"' : ""}` : "";
    out.push(`<text${attrs}>${esc(s)}</text>`);
  };
  for (const sp of spans) {
    run(plain.slice(pos, sp.start));
    run(plain.slice(sp.start, sp.end), sp);
    pos = sp.end;
  }
  run(plain.slice(pos));
  return out.length ? out.join("") : "<text></text>";
}

// Indents in tenths of a millimetre, matching Scriptwright's Courier layout.
const STYLES = `  <styles>
    <style name="Normal Text" builtin="1" builtin_index="0" font="Courier New" size="12"/>
    <style name="Scene Heading" builtin="1" builtin_index="1" basestyle="Normal Text" style_enter="Action" style_tab_after="Action" font="Courier New" size="12" spacebefore="1.0" keepwithnext="1" allcaps="1"/>
    <style name="Action" builtin="1" builtin_index="2" basestyle="Normal Text" style_tab_before="Character" style_tab_after="Character" font="Courier New" size="12" spacebefore="1.0"/>
    <style name="Character" builtin="1" builtin_index="3" basestyle="Normal Text" style_enter="Dialogue" style_tab_before="Action" style_tab_after="Parenthetical" font="Courier New" size="12" spacebefore="1.0" keepwithnext="1" leftindent="559" allcaps="1"/>
    <style name="Parenthetical" builtin="1" builtin_index="4" basestyle="Normal Text" style_enter="Dialogue" style_tab_before="Dialogue" style_tab_after="Dialogue" font="Courier New" size="12" keepwithnext="1" leftindent="406" rightindent="483"/>
    <style name="Dialogue" builtin="1" builtin_index="5" basestyle="Normal Text" style_enter="Action" style_tab_before="Parenthetical" style_tab_after="Parenthetical" font="Courier New" size="12" leftindent="254" rightindent="381"/>
    <style name="Transition" builtin="1" builtin_index="6" basestyle="Normal Text" style_enter="Scene Heading" style_tab_after="Action" font="Courier New" size="12" spacebefore="1.0" align="right" allcaps="1"/>
    <style name="Shot" builtin="1" builtin_index="7" basestyle="Normal Text" style_enter="Action" style_tab_after="Action" font="Courier New" size="12" spacebefore="1.0" keepwithnext="1" allcaps="1"/>
    <style name="New Act" basestyle="Normal Text" style_enter="Scene Heading" style_tab_after="Scene Heading" font="Courier New" size="12" underline="1" spacebefore="1.0" keepwithnext="1" actbreak="1" align="center" allcaps="1"/>
    <header_style basestyle="Normal Text"/>
    <footer_style basestyle="Normal Text"/>
  </styles>`;

const b = (v: boolean) => (v ? "true" : "false");

export async function writeFadeIn(script: Script): Promise<Uint8Array> {
  const s = script.settings;
  const a4 = s.paper === "a4";
  const paras: string[] = [];
  let pendingSynopsis: string | null = null;
  let pendingNote: string | null = null;
  let pageBreak = false;
  const dual = new Set<number>();
  for (const p of dualPairs(script.elements)) for (let i = p.left[0]; i <= p.right[1]; i++) dual.add(i);
  script.elements.forEach((el, i) => {
    if (el.type === "synopsis") {
      pendingSynopsis = el.text;
      return;
    }
    if (el.type === "note") {
      pendingNote = pendingNote ? `${pendingNote}\n${el.text}` : el.text;
      return;
    }
    if (el.type === "section" || el.type === "boneyard") return;
    if (el.type === "page_break") {
      pageBreak = true;
      return;
    }
    const style = TYPE_TO_STYLE[el.type] ?? "Action";
    const attrs = [
      el.type === "scene_heading" && el.sceneNumber ? ` number="${esc(el.sceneNumber)}"` : "",
      pendingSynopsis !== null ? ` synopsis="${esc(pendingSynopsis)}"` : "",
      pendingNote !== null ? ` note="${esc(pendingNote)}"` : "",
    ].join("");
    const flags = [el.type === "centered" ? ' align="center"' : "", dual.has(i) ? ' dualdialogue="1"' : "", pageBreak ? ' pagebreakbefore="1"' : ""].join("");
    pendingSynopsis = null;
    pendingNote = null;
    pageBreak = false;
    paras.push(`    <para${attrs}>\n      <style basestyle="${style}"${flags}/>\n      ${runsXml(el.text)}\n    </para>`);
  });

  const tp = (key: string) => script.title.find((t) => t.key.toLowerCase() === key)?.value;
  const center = (text: string, bookmark?: string) =>
    `    <para${bookmark ? ` bookmark="${bookmark}"` : ""}>\n      <style basestyle="Normal Text" align="center"/>\n      ${runsXml(text)}\n    </para>`;
  const blank = `    <para>\n      <style basestyle="Normal Text"/>\n      <text></text>\n    </para>`;
  const title: string[] = Array(16).fill(blank);
  title.push(center(tp("title") ?? "Untitled", "Title"), blank, blank, blank);
  title.push(center(tp("credit") ?? "Written by"), blank, center(tp("authors") ?? tp("author") ?? "", "Author"));
  const contact = tp("contact");
  if (contact) {
    title.push(...Array(14).fill(blank));
    for (const line of contact.split("\n")) title.push(`    <para>\n      <style basestyle="Normal Text"/>\n      ${runsXml(line)}\n    </para>`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<document type="Open Screenplay Format document" version="50">
  <info uuid="${randomUUID()}" draft_uuid="${randomUUID()}" pagecount="1"/>
  <settings page_width="${a4 ? 2100 : 2159}" page_height="${a4 ? 2970 : 2794}" margin_top="254" margin_bottom="254" margin_left="381" margin_right="254" normal_linesperinch="6.0" element_spacing="1.00" break_on_sentences="${b(s.breakOnSentences)}" dialogue_continues="${b(s.autoContd)}" dialogue_pagebreaks="true" cont_text="${esc(s.contdText)}" more_text="${esc(s.moreText)}" scenes_continue="${b(s.sceneContinueds)}" continued_text="CONTINUED" scene_time_separator=" - " page_header="#." page_footer="" header_alignment="3" footer_alignment="3" header_first_page="false" footer_first_page="true" pagenumber_start="1" scene_numbering="${b(s.sceneNumbers)}" revision="0" show_revisions="true" show_all_revisions="false"/>
${STYLES}
  <paragraphs>
${paras.join("\n")}
  </paragraphs>
  <titlepage>
${title.join("\n")}
  </titlepage>
</document>
`;
  const zip = new JSZip();
  zip.file("document.xml", xml);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

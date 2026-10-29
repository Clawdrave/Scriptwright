import { XMLParser } from "fast-xml-parser";

/** Ordered XML node: tag name, attributes, children, or a text node. */
export interface XNode {
  tag: string;
  attrs: Record<string, string>;
  children: XNode[];
  text?: string;
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: true,
});

type RawNode = Record<string, unknown> & { ":@"?: Record<string, string> };

function convert(raw: RawNode[]): XNode[] {
  const out: XNode[] = [];
  for (const node of raw) {
    for (const key of Object.keys(node)) {
      if (key === ":@") continue;
      if (key === "#text") {
        out.push({ tag: "#text", attrs: {}, children: [], text: String(node[key]) });
        continue;
      }
      out.push({ tag: key, attrs: node[":@"] ?? {}, children: convert((node[key] as RawNode[]) ?? []) });
    }
  }
  return out;
}

export function parseXml(xml: string): XNode[] {
  return convert(parser.parse(xml) as RawNode[]);
}

export function child(node: XNode | undefined, tag: string): XNode | undefined {
  return node?.children.find((c) => c.tag === tag);
}

export function childrenOf(node: XNode | undefined, tag: string): XNode[] {
  return node ? node.children.filter((c) => c.tag === tag) : [];
}

export function textContent(node: XNode): string {
  if (node.tag === "#text") return node.text ?? "";
  return node.children.map(textContent).join("");
}

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Convert styled runs to Fountain inline markup. */
export function runsToFountain(runs: Array<{ text: string; bold?: boolean; italic?: boolean; underline?: boolean }>): string {
  return runs
    .map((r) => {
      if (!r.text.trim()) return r.text;
      const lead = r.text.match(/^\s*/)![0];
      const trail = r.text.match(/\s*$/)![0];
      let core = r.text.trim().replace(/([*_\\])/g, "\\$1");
      if (r.underline) core = `_${core}_`;
      if (r.bold && r.italic) core = `***${core}***`;
      else if (r.bold) core = `**${core}**`;
      else if (r.italic) core = `*${core}*`;
      return lead + core + trail;
    })
    .join("");
}

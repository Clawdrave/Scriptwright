import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Element, Script } from "./model.js";
import { parseFountain, serializeFountain } from "./fountain.js";
import { readFadeIn, writeFadeIn } from "./formats/fadein.js";
import { readFdx, writeFdx } from "./formats/fdx.js";
import { writePdf } from "./formats/pdf.js";
import { readPdf } from "./formats/pdfimport.js";
import { paginate } from "./paginate.js";

export type Format = "fountain" | "fadein" | "fdx" | "pdf";

export const WRITABLE: Format[] = ["fountain", "fadein", "fdx", "pdf"];

export function formatFromPath(path: string): Format {
  const ext = extname(path).toLowerCase();
  if (ext === ".fadein") return "fadein";
  if (ext === ".fdx") return "fdx";
  if (ext === ".pdf") return "pdf";
  return "fountain";
}

export async function readScript(path: string, format = formatFromPath(path)): Promise<Script> {
  const data = await readFile(path);
  switch (format) {
    case "fadein":
      return readFadeIn(data);
    case "fdx":
      return readFdx(data.toString("utf8"));
    case "pdf":
      return readPdf(data);
    default:
      return parseFountain(data.toString("utf8"));
  }
}

export async function encodeScript(script: Script, format: Format): Promise<Uint8Array> {
  switch (format) {
    case "fadein":
      return writeFadeIn(script);
    case "fdx":
      return Buffer.from(writeFdx(script, paginate(script).sceneNumbers), "utf8");
    case "pdf":
      return writePdf(script, paginate(script));
    default:
      return Buffer.from(serializeFountain(script), "utf8");
  }
}

export async function writeScript(script: Script, path: string, format = formatFromPath(path)): Promise<void> {
  await writeFile(path, await encodeScript(script, format));
}

/**
 * Carry element ids from an old element list onto a freshly parsed one, so
 * ids an AI is holding survive a reload after an outside edit.
 */
export function carryIds(oldEls: Element[], newEls: Element[]): void {
  const key = (e: Element) => `${e.type}\u0000${e.text}`;
  let p = 0;
  while (p < oldEls.length && p < newEls.length && key(oldEls[p]) === key(newEls[p])) {
    newEls[p].id = oldEls[p].id;
    p++;
  }
  let a = oldEls.length - 1;
  let b = newEls.length - 1;
  while (a >= p && b >= p && key(oldEls[a]) === key(newEls[b])) {
    newEls[b].id = oldEls[a].id;
    a--;
    b--;
  }
  const pool = new Map<string, string[]>();
  for (let i = p; i <= a; i++) {
    const k = key(oldEls[i]);
    pool.set(k, [...(pool.get(k) ?? []), oldEls[i].id]);
  }
  const used = new Set(newEls.slice(0, p).concat(newEls.slice(b + 1)).map((e) => e.id));
  for (let i = p; i <= b; i++) {
    const ids = pool.get(key(newEls[i]));
    const id = ids?.shift();
    if (id && !used.has(id)) {
      newEls[i].id = id;
      used.add(id);
    }
  }
}

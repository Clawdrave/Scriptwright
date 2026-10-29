import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as fontkit from "fontkit";

// Courier Prime (SIL OFL): the screenwriting Courier, bundled so the editor
// and the PDF use the exact same face on every machine.

export type FontStyle = "regular" | "bold" | "italic" | "boldItalic";

const FILE_STYLE: Record<FontStyle, string> = {
  regular: "400-normal",
  bold: "700-normal",
  italic: "400-italic",
  boldItalic: "700-italic",
};

export function courierPrimeDir(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("@fontsource/courier-prime/package.json")), "files");
}

/** System Courier New, for characters Courier Prime doesn't cover. */
const SYSTEM_FALLBACK: Record<FontStyle, string[]> = {
  regular: ["C:/Windows/Fonts/cour.ttf", "/System/Library/Fonts/Supplemental/Courier New.ttf", "/usr/share/fonts/truetype/msttcorefonts/Courier_New.ttf"],
  bold: ["C:/Windows/Fonts/courbd.ttf", "/System/Library/Fonts/Supplemental/Courier New Bold.ttf"],
  italic: ["C:/Windows/Fonts/couri.ttf", "/System/Library/Fonts/Supplemental/Courier New Italic.ttf"],
  boldItalic: ["C:/Windows/Fonts/courbi.ttf", "/System/Library/Fonts/Supplemental/Courier New Bold Italic.ttf"],
};

export interface FontFace {
  /** Name to register with pdfkit. */
  name: string;
  data: Buffer;
  font: fontkit.Font;
}

let cache: Record<FontStyle, FontFace[]> | null = null;

/** Faces per style, in fallback order: Latin, Latin Extended, system Courier New. */
export function scriptFaces(): Record<FontStyle, FontFace[]> {
  if (cache) return cache;
  const dir = courierPrimeDir();
  const out = {} as Record<FontStyle, FontFace[]>;
  for (const style of Object.keys(FILE_STYLE) as FontStyle[]) {
    const faces: FontFace[] = [];
    for (const subset of ["latin", "latin-ext"]) {
      const data = readFileSync(join(dir, `courier-prime-${subset}-${FILE_STYLE[style]}.woff`));
      faces.push({ name: `CourierPrime-${subset}-${style}`, data, font: fontkit.create(data) });
    }
    const sys = SYSTEM_FALLBACK[style].find((p) => existsSync(p));
    if (sys) {
      const data = readFileSync(sys);
      faces.push({ name: `CourierNew-${style}`, data, font: fontkit.create(data) });
    }
    out[style] = faces;
  }
  return (cache = out);
}

/** Split text into runs, each drawn with the first face that has its glyphs. */
export function fontRuns(text: string, faces: FontFace[]): Array<{ face: FontFace; text: string; at: number }> {
  const runs: Array<{ face: FontFace; text: string; at: number }> = [];
  let at = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const face = cp === 32 ? (runs[runs.length - 1]?.face ?? faces[0]) : (faces.find((f) => f.font.hasGlyphForCodePoint(cp)) ?? faces[0]);
    const last = runs[runs.length - 1];
    if (last && last.face === face) last.text += ch;
    else runs.push({ face, text: ch, at });
    at += ch.length;
  }
  return runs;
}

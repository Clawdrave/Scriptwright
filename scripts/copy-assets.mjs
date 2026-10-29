// Copy non-TypeScript desktop files into dist after tsc, and bundle Courier
// Prime for the editor so it renders exactly like the exported PDF.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  ["src/desktop/preload.cjs", "dist/desktop/preload.cjs"],
  ["src/desktop/renderer/index.html", "dist/desktop/renderer/index.html"],
  ["src/desktop/renderer/styles.css", "dist/desktop/renderer/styles.css"],
];
// The page imports ../../inline.js; app:// can't go above its root, so the
// browser asks for app://editor/inline.js.
files.push(["dist/inline.js", "dist/desktop/renderer/inline.js"]);
files.push(["assets/brand/png/icon-64.png", "dist/desktop/renderer/brand/icon-64.png"]);
files.push(["assets/brand/png/icon-32.png", "dist/desktop/renderer/brand/icon-32.png"]);
for (const [from, to] of files) {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  copyFileSync(join(root, from), join(root, to));
}

const pkg = dirname(createRequire(import.meta.url).resolve("@fontsource/courier-prime/package.json"));
const ranges = JSON.parse(readFileSync(join(pkg, "unicode.json"), "utf8"));
const out = join(root, "dist/desktop/renderer/fonts");
mkdirSync(out, { recursive: true });
const faces = [];
for (const [weight, style, tag] of [
  [400, "normal", "400-normal"],
  [700, "normal", "700-normal"],
  [400, "italic", "400-italic"],
  [700, "italic", "700-italic"],
]) {
  for (const subset of ["latin", "latin-ext"]) {
    const file = `courier-prime-${subset}-${tag}.woff2`;
    copyFileSync(join(pkg, "files", file), join(out, file));
    faces.push(
      `@font-face{font-family:"Courier Prime";font-style:${style};font-weight:${weight};font-display:block;` +
        `src:url(fonts/${file}) format("woff2");unicode-range:${ranges[subset]};}`,
    );
  }
}
writeFileSync(join(root, "dist/desktop/renderer/fonts.css"), faces.join("\n") + "\n");

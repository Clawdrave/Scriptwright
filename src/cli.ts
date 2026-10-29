#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { formatFromPath, readScript, writeScript } from "./io.js";
import { paginate, renderPageText } from "./paginate.js";
import { scenes, formatEighths } from "./reports.js";
import { importPdf } from "./formats/pdfimport.js";
import { wordCount } from "./model.js";

const USAGE = `scriptwright <command>

  info <script>                     page count, scenes, words
  pages <script> [from] [to]        print pages as laid out
  convert <script> <out>            convert by extension (.fountain .fadein .fdx .pdf)
  bench <pdf-dir> [limit]           import PDFs, re-paginate, compare page counts`;

async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case "info": {
      const script = await readScript(args[0]);
      const pag = paginate(script);
      const sc = scenes(script, pag);
      console.log(`${pag.pages.length} pages, ${sc.length} scenes, ${wordCount(script)} words`);
      for (const s of sc) console.log(`${s.number.padStart(4)}  p.${String(s.page).padEnd(4)} ${formatEighths(s.eighths).padEnd(6)} ${s.heading}`);
      return;
    }
    case "pages": {
      const script = await readScript(args[0]);
      const pag = paginate(script);
      const from = Number(args[1] ?? 1);
      const to = Number(args[2] ?? from);
      for (let p = from; p <= Math.min(to, pag.pages.length); p++) {
        console.log(`──────── page ${p} ────────`);
        console.log(renderPageText(pag.pages[p - 1], { sceneNumbers: script.settings.sceneNumbers }));
      }
      return;
    }
    case "convert": {
      const script = await readScript(args[0]);
      await writeScript(script, args[1], formatFromPath(args[1]));
      console.log(`Wrote ${args[1]}`);
      return;
    }
    case "bench": {
      const dir = args[0];
      const limit = Number(args[1] ?? 1e9);
      const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".pdf")).slice(0, limit);
      const rows: Array<{ file: string; orig: number; ours: number; ratio: number }> = [];
      for (const f of files) {
        try {
          const { script, pageCount, hasTitlePage } = await importPdf(await readFile(join(dir, f)));
          const orig = pageCount - (hasTitlePage ? 1 : 0);
          if (script.elements.length < 50 || orig < 20) continue;
          const ours = paginate(script).pages.length;
          rows.push({ file: f, orig, ours, ratio: ours / orig });
          console.log(`${f.padEnd(50)} ${String(orig).padStart(4)} → ${String(ours).padStart(4)}  ${((ours / orig - 1) * 100).toFixed(1).padStart(6)}%`);
        } catch (e) {
          console.log(`${f.padEnd(50)} skipped: ${e instanceof Error ? e.message : e}`);
        }
      }
      if (!rows.length) return;
      const errs = rows.map((r) => Math.abs(r.ratio - 1)).sort((a, b) => a - b);
      const median = errs[Math.floor(errs.length / 2)];
      const mean = rows.reduce((a, r) => a + r.ratio, 0) / rows.length;
      const within5 = errs.filter((e) => e <= 0.05).length;
      console.log(`\n${rows.length} scripts. Mean ours/original: ${mean.toFixed(3)}. Median |error|: ${(median * 100).toFixed(1)}%. Within 5%: ${within5}/${rows.length}.`);
      return;
    }
    default:
      console.log(USAGE);
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

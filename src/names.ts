import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Character-name database from Trelby (GPL-2.0): ~200k names tagged by
// origin and gender. Format per line: N<origin> | M<male name> | F<female name>.

export interface NameEntry {
  name: string;
  gender: "male" | "female";
  origin: string;
}

let cache: NameEntry[] | null = null;

function load(): NameEntry[] {
  if (cache) return cache;
  const here = dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(join(here, "..", "data", "names.txt"), "utf8");
  const out: NameEntry[] = [];
  let origin = "";
  for (const line of text.split(/\r?\n/)) {
    const tag = line[0];
    if (tag === "N") origin = line.slice(1).trim();
    else if (tag === "M" || tag === "F") out.push({ name: line.slice(1).trim(), gender: tag === "M" ? "male" : "female", origin });
  }
  return (cache = out);
}

export function origins(): string[] {
  return [...new Set(load().map((n) => n.origin))].sort();
}

export function suggestNames(opts: { gender?: "male" | "female"; origin?: string; startsWith?: string; count?: number; seed?: number }): NameEntry[] {
  const origin = opts.origin?.toLowerCase();
  const prefix = opts.startsWith?.toLowerCase();
  const pool = load().filter(
    (n) =>
      (!opts.gender || n.gender === opts.gender) &&
      (!origin || n.origin.toLowerCase().includes(origin)) &&
      (!prefix || n.name.toLowerCase().startsWith(prefix)),
  );
  const count = Math.min(opts.count ?? 10, 100, pool.length);
  // Deterministic shuffle when a seed is given, random otherwise.
  let state = opts.seed ?? Math.floor(Math.random() * 2 ** 31);
  const rand = () => ((state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const picked = new Set<number>();
  const out: NameEntry[] = [];
  while (out.length < count) {
    const i = Math.floor(rand() * pool.length);
    if (picked.has(i)) continue;
    picked.add(i);
    out.push(pool[i]);
  }
  return out;
}

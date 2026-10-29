// The writer's script library: a folder of produced screenplays (PDF, Fountain,
// Final Draft, Fade In) that agents search for reference, e.g. how a montage
// or a phone call is laid out. Scripts are imported once and cached as
// Fountain outside the folder; the folder itself is only read. Excerpts are
// kept short: the library is for learning the form, not for copying.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { parseFountain, serializeFountain, serializeFountainElements } from "./fountain.js";
import { readScript } from "./io.js";
import { type Element, type Script, speakerName, stripInline } from "./model.js";
import { paginate } from "./paginate.js";

const EXTENSIONS = new Set([".pdf", ".fountain", ".fdx", ".fadein"]);
/** Longest excerpt returned at once (characters). */
const MAX_EXCERPT = 6000;

export interface LibraryScript {
  id: string;
  /** Path relative to the library folder. */
  file: string;
  title: string;
  pages: number;
  scenes: number;
  /** Size and mtime of the source when imported, to notice changes. */
  stamp: string;
  error?: string;
}

/** "12-years-a-slave-2013.pdf" → "12 Years a Slave (2013)". */
export function titleFromFile(file: string): string {
  let name = basename(file, extname(file)).replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  let year = "";
  const m = /^(.*?)\s*\(?((?:19|20)\d\d)\)?$/.exec(name);
  if (m && m[1]) [name, year] = [m[1], m[2]];
  const small = new Set(["a", "an", "and", "the", "of", "in", "on", "at", "to", "for", "or", "vs", "with"]);
  const words = name.split(" ").map((w, i) => (i > 0 && small.has(w.toLowerCase()) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)));
  return words.join(" ") + (year ? ` (${year})` : "");
}

export interface LibraryStatus {
  dir: string;
  total: number;
  indexed: number;
  indexing: boolean;
}

export interface Hit {
  script: string;
  title: string;
  scene: string;
  sceneNumber: number;
  excerpt: string;
}

/** Formatting questions agents ask, as element tests. */
export const EXAMPLE_KINDS: Record<string, { about: string; test: (el: Element, els: Element[], i: number) => boolean }> = {
  montage: { about: "montages and series of shots", test: (e) => /\b(MONTAGE|SERIES OF SHOTS)\b/.test(e.text.toUpperCase()) && e.type !== "dialogue" },
  intercut: { about: "intercutting between locations", test: (e) => /\bINTERCUT\b/i.test(e.text) && e.type !== "dialogue" },
  phone: { about: "phone calls", test: (e) => (e.type === "parenthetical" && /\b(phone|into phone|on phone)\b/i.test(e.text)) || (e.type !== "dialogue" && /\bON THE PHONE\b|\bPHONE RINGS\b/i.test(e.text)) },
  flashback: { about: "flashbacks", test: (e) => e.type === "scene_heading" && /FLASHBACK|FLASH BACK/i.test(e.text) },
  dream: { about: "dreams and fantasies", test: (e) => e.type === "scene_heading" && /\b(DREAM|FANTASY|NIGHTMARE)\b/i.test(e.text) },
  "voice-over": { about: "voice-over narration", test: (e) => e.type === "character" && /\(V\.?\s?O\.?\)/i.test(e.text) },
  "off-screen": { about: "off-screen speakers", test: (e) => e.type === "character" && /\(O\.?\s?[SC]\.?\)/i.test(e.text) },
  "pre-lap": { about: "pre-lapped dialogue", test: (e) => e.type === "character" && /PRE-?LAP/i.test(e.text) },
  "dual dialogue": { about: "two characters speaking at once", test: (e) => e.type === "character" && !!e.dual },
  super: { about: "on-screen text (SUPER, TITLE CARD)", test: (e) => e.type !== "dialogue" && /^(SUPER|SUPERIMPOSE|TITLE CARD|TITLE|CHYRON|CARD)\s*:/i.test(stripInline(e.text).trim()) },
  insert: { about: "inserts", test: (e) => e.type !== "dialogue" && /^INSERT\b/i.test(stripInline(e.text).trim()) },
  pov: { about: "point-of-view shots", test: (e) => e.type !== "dialogue" && /\bPOV\b/.test(e.text) },
  text: { about: "text messages and screens", test: (e) => e.type !== "dialogue" && /\b(TEXT MESSAGE|ON SCREEN|ON THE SCREEN|SCREEN READS|TEXT READS)\b/i.test(e.text) },
  song: { about: "songs and lyrics", test: (e) => e.type === "lyrics" || (e.type === "parenthetical" && /\b(sings|singing)\b/i.test(e.text)) },
  transition: { about: "transitions (CUT TO:, MATCH CUT TO:, SMASH CUT TO:)", test: (e) => e.type === "transition" && !/^CUT TO:?$/i.test(e.text.trim()) },
  opening: { about: "how scripts open (the first page)", test: (_e, _els, i) => i === 0 },
  ending: { about: "how scripts end (the last page)", test: (_e, els, i) => i === els.length - 1 },
};

interface IndexFile {
  dir: string;
  scripts: LibraryScript[];
}

export class Library {
  private scripts: LibraryScript[] = [];
  private loaded = new Map<string, Script>();
  private indexing: Promise<void> | null = null;
  private total = 0;
  private ready: Promise<void>;
  onProgress: (s: LibraryStatus) => void = () => {};

  /** `dir`: the writer's folder (only read). `cacheDir`: where imports are cached. */
  constructor(
    readonly dir: string,
    readonly cacheDir: string,
  ) {
    this.ready = this.readIndex();
  }

  private get indexPath() {
    return join(this.cacheDir, "index.json");
  }

  private async readIndex() {
    try {
      const idx = JSON.parse(await readFile(this.indexPath, "utf8")) as IndexFile;
      if (idx.dir === this.dir) this.scripts = idx.scripts;
    } catch {
      /* no index yet */
    }
  }

  status(): LibraryStatus {
    return { dir: this.dir, total: Math.max(this.total, this.scripts.length), indexed: this.scripts.length, indexing: !!this.indexing };
  }

  private async files(dir = this.dir, out: string[] = []): Promise<string[]> {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!ent.name.startsWith(".") && ent.name !== "node_modules" && !ent.name.endsWith(" Drafts")) await this.files(full, out);
      } else if (EXTENSIONS.has(extname(ent.name).toLowerCase())) out.push(full);
    }
    return out;
  }

  /** Import new and changed scripts (once; later calls wait for the same run). */
  index(): Promise<void> {
    return (this.indexing ??= this.runIndex().finally(() => {
      this.indexing = null;
      this.onProgress(this.status());
    }));
  }

  private async runIndex() {
    await this.ready;
    if (!existsSync(this.dir)) throw new Error(`The library folder ${this.dir} doesn't exist.`);
    await mkdir(this.cacheDir, { recursive: true });
    const files = await this.files();
    this.total = files.length;
    const known = new Map(this.scripts.map((s) => [s.file, s]));
    const next: LibraryScript[] = [];
    // Keep what's already imported, then add the rest as they finish.
    const todo: string[] = [];
    for (const full of files) {
      const rel = relative(this.dir, full);
      const st = await stat(full);
      const stamp = `${st.size}:${Math.round(st.mtimeMs)}`;
      const k = known.get(rel);
      if (k && k.stamp === stamp && existsSync(this.cachePath(k.id))) next.push(k);
      else todo.push(full);
    }
    this.scripts = next;
    this.onProgress(this.status());
    let n = 0;
    for (const full of todo) {
      const rel = relative(this.dir, full);
      const st = await stat(full);
      const id = createHash("sha1").update(rel.toLowerCase()).digest("hex").slice(0, 10);
      const entry: LibraryScript = { id, file: rel, title: titleFromFile(rel), pages: 0, scenes: 0, stamp: `${st.size}:${Math.round(st.mtimeMs)}` };
      try {
        const script = await readScript(full);
        entry.pages = paginate(script).pages.length;
        entry.scenes = script.elements.filter((e) => e.type === "scene_heading").length;
        await writeFile(this.cachePath(id), serializeFountain(script));
        this.loaded.delete(id);
      } catch (e) {
        entry.error = e instanceof Error ? e.message : String(e);
      }
      this.scripts.push(entry);
      if (++n % 10 === 0) {
        await this.saveIndex();
        this.onProgress(this.status());
      }
    }
    this.scripts.sort((a, b) => a.title.localeCompare(b.title));
    await this.saveIndex();
  }

  private cachePath(id: string) {
    return join(this.cacheDir, `${id}.fountain`);
  }

  private async saveIndex() {
    await writeFile(this.indexPath, JSON.stringify({ dir: this.dir, scripts: this.scripts } satisfies IndexFile));
  }

  /** Scripts available now (indexing continues in the background). */
  async list(): Promise<LibraryScript[]> {
    await this.ready;
    if (!this.scripts.length) await this.index();
    else this.index().catch(() => {});
    return this.scripts.filter((s) => !s.error);
  }

  private async load(s: LibraryScript): Promise<Script> {
    let script = this.loaded.get(s.id);
    if (!script) {
      script = parseFountain(await readFile(this.cachePath(s.id), "utf8"));
      this.loaded.set(s.id, script);
    }
    return script;
  }

  /** A script by id, exact title, or the best partial title match. */
  async find(ref: string): Promise<LibraryScript> {
    const list = await this.list();
    const r = ref.trim().toLowerCase();
    const hit =
      list.find((s) => s.id === r) ??
      list.find((s) => s.title.toLowerCase() === r) ??
      list.find((s) => s.title.toLowerCase().replace(/\s*\(\d{4}\)$/, "") === r) ??
      list.find((s) => s.title.toLowerCase().includes(r)) ??
      list.find((s) => s.file.toLowerCase().includes(r));
    if (!hit) throw new Error(`No script in the library matches "${ref}". library_list shows what's there.`);
    return hit;
  }

  /** Scenes as [start, end) element ranges, with their headings. */
  private scenesOf(els: Element[]): Array<{ start: number; end: number; heading: string }> {
    const out: Array<{ start: number; end: number; heading: string }> = [];
    els.forEach((e, i) => {
      if (e.type !== "scene_heading") return;
      if (out.length) out[out.length - 1].end = i;
      out.push({ start: i, end: els.length, heading: stripInline(e.text) });
    });
    if (!out.length && els.length) out.push({ start: 0, end: els.length, heading: "" });
    return out;
  }

  private excerpt(els: Element[], start: number, end: number): string {
    const text = serializeFountainElements(els.slice(start, end));
    return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT)}\n[…excerpt cut]` : text;
  }

  /** Where element i sits: its scene heading and number. */
  private sceneOf(els: Element[], i: number) {
    const scenes = this.scenesOf(els);
    const k = scenes.findIndex((s) => i >= s.start && i < s.end);
    return { heading: scenes[k]?.heading ?? "", number: k + 1, start: scenes[k]?.start ?? 0, end: scenes[k]?.end ?? els.length };
  }

  /**
   * Find text across the library: words or a "quoted phrase", optionally only
   * in one element type (e.g. scene_heading) or one character's lines.
   */
  async search(query: string, opts: { type?: Element["type"]; character?: string; script?: string; limit?: number } = {}): Promise<Hit[]> {
    // Whole words: "rain" doesn't match "trains".
    const phrases = [...query.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => {
      const p = (m[1] ?? m[2]).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`${/^\w/.test(p) ? "\\b" : ""}${p}${/\w$/.test(p) ? "\\b" : ""}`);
    });
    const scripts = opts.script ? [await this.find(opts.script)] : await this.list();
    const limit = Math.min(opts.limit ?? 10, 30);
    const hits: Hit[] = [];
    for (const s of scripts) {
      const els = (await this.load(s)).elements;
      let speaker = "";
      let perScript = 0;
      for (let i = 0; i < els.length && perScript < 3; i++) {
        const e = els[i];
        if (e.type === "character") speaker = speakerName(e.text);
        if (opts.type && e.type !== opts.type) continue;
        if (opts.character && !(e.type === "dialogue" && speaker === opts.character.toUpperCase())) continue;
        const t = stripInline(e.text).toLowerCase();
        if (!phrases.every((p) => p.test(t))) continue;
        const sc = this.sceneOf(els, i);
        // The matching line with a little context, inside its scene.
        const from = Math.max(sc.start, i - 2);
        hits.push({ script: s.id, title: s.title, scene: sc.heading, sceneNumber: sc.number, excerpt: this.excerpt(els, from, Math.min(sc.end, i + 3)) });
        perScript++;
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  }

  /** Examples of a formatting construct from different scripts. */
  async examples(kind: string, limit = 4): Promise<Hit[]> {
    const k = EXAMPLE_KINDS[kind.toLowerCase()];
    if (!k) throw new Error(`Unknown kind "${kind}". Kinds: ${Object.keys(EXAMPLE_KINDS).join(", ")}.`);
    const scripts = await this.list();
    // Spread across the library instead of always starting at "A".
    const start = Math.floor(Math.random() * Math.max(1, scripts.length));
    const order = [...scripts.slice(start), ...scripts.slice(0, start)];
    const hits: Hit[] = [];
    for (const s of order) {
      const els = (await this.load(s)).elements;
      const i = els.findIndex((e, n) => k.test(e, els, n));
      if (i < 0) continue;
      const sc = this.sceneOf(els, i);
      const [from, to] = kind === "opening" ? [0, Math.min(els.length, 25)] : kind === "ending" ? [Math.max(0, els.length - 20), els.length] : [Math.max(sc.start, i - 3), Math.min(sc.end, i + 10)];
      const excerpt = this.excerpt(els, from, to);
      if (!readable(excerpt)) continue;
      hits.push({ script: s.id, title: s.title, scene: sc.heading, sceneNumber: sc.number, excerpt });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  /** One scene of a library script (by number or heading text), or its scene list. */
  async read(ref: string, scene?: string): Promise<string> {
    const s = await this.find(ref);
    const els = (await this.load(s)).elements;
    const scenes = this.scenesOf(els);
    if (!scene) {
      const lines = scenes.map((x, k) => `${String(k + 1).padStart(3)}  ${x.heading}`);
      return `${s.title} — ${s.pages} pages, ${scenes.length} scenes [${s.id}]\n\n${lines.slice(0, 400).join("\n")}${lines.length > 400 ? `\n… ${lines.length - 400} more` : ""}\n\nRead one scene with scene: its number or heading text.`;
    }
    const q = scene.trim();
    const k = /^\d+$/.test(q) ? Number(q) - 1 : scenes.findIndex((x) => x.heading.toUpperCase().includes(q.toUpperCase()));
    const sc = scenes[k];
    if (!sc) throw new Error(`${s.title} has no scene "${scene}" (it has ${scenes.length}).`);
    return `${s.title}, scene ${k + 1} of ${scenes.length}:\n\n${this.excerpt(els, sc.start, sc.end)}`;
  }
}

/** Mostly letters: badly scanned pages import as stray symbols, which teach nothing. */
function readable(text: string): boolean {
  const chars = text.replace(/\s/g, "");
  return chars.length > 0 && (chars.match(/[\p{L}\p{N}]/gu)?.length ?? 0) / chars.length > 0.8;
}

export function formatHits(hits: Hit[], empty: string): string {
  if (!hits.length) return empty;
  const where = (h: Hit) => (h.sceneNumber > 0 ? `scene ${h.sceneNumber}${h.scene ? `: ${h.scene}` : ""}` : "before the first scene");
  return hits.map((h) => `── ${h.title}, ${where(h)} [${h.script}]\n${h.excerpt}`).join("\n\n");
}

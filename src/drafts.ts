// Drafts: named copies of a script kept beside it ("Draft 2", "Before
// Claude's pass"), compared with the current script and restored as one
// undoable step. Each draft is a plain Fountain file in a "<script> Drafts"
// folder, so any Fountain app can open one.

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { EditSource, ScriptDocument } from "./document.js";
import { parseFountain, serializeFountain } from "./fountain.js";
import { plainOf } from "./inline.js";
import { type Element, type ElementType, type Script, wordCount } from "./model.js";
import { paginate } from "./paginate.js";
import { type DiffPart, wordDiff } from "./review.js";

export interface DraftInfo {
  id: string;
  name: string;
  time: string;
  /** Who saved it: the writer, Claude, or Scriptwright before a risky change. */
  by: "user" | "ai" | "auto";
  pages: number;
  words: number;
  /** File name inside the drafts folder. */
  file: string;
}

/** Automatic drafts kept per script; named ones stay until deleted. */
const KEEP_AUTO = 20;

export function draftsDir(scriptPath: string): string {
  return join(dirname(scriptPath), `${basename(scriptPath, extname(scriptPath))} Drafts`);
}

const stores = new Map<string, DraftStore>();

/** The draft store for a script (one per folder, so the editor and MCP share it). */
export function draftStore(scriptPath: string): DraftStore {
  const dir = draftsDir(scriptPath);
  let s = stores.get(dir);
  if (!s) stores.set(dir, (s = new DraftStore(dir)));
  return s;
}

export class DraftStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Called after a draft is saved or deleted (the editor refreshes its list). */
  onChange: () => void = () => {};

  constructor(readonly dir: string) {}

  private get index() {
    return join(this.dir, "drafts.json");
  }

  /** Index writes run one at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private async read(): Promise<DraftInfo[]> {
    try {
      const all = JSON.parse(await readFile(this.index, "utf8")) as DraftInfo[];
      return all.filter((d) => existsSync(join(this.dir, d.file)));
    } catch {
      return [];
    }
  }

  private async write(list: DraftInfo[]) {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.index, JSON.stringify(list, null, 2) + "\n");
  }

  /** Newest first. */
  async list(): Promise<DraftInfo[]> {
    return (await this.read()).reverse();
  }

  save(script: Script, name: string, by: DraftInfo["by"]): Promise<DraftInfo> {
    return this.serial(async () => {
      const list = await this.read();
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
      const safe = name.replace(/[\\/:*?"<>|\n\r\t]+/g, "-").trim().slice(0, 60) || "Draft";
      let file = `${stamp} ${safe}.fountain`;
      for (let n = 2; existsSync(join(this.dir, file)); n++) file = `${stamp} ${safe} (${n}).fountain`;
      let id = now.getTime().toString(36);
      while (list.some((d) => d.id === id)) id = (parseInt(id, 36) + 1).toString(36);
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, file), serializeFountain(script));
      const info: DraftInfo = { id, name: name.trim() || "Draft", time: now.toISOString(), by, pages: paginate(script).pages.length, words: wordCount(script), file };
      let next = [...list, info];
      const autos = next.filter((d) => d.by === "auto");
      for (const old of autos.slice(0, Math.max(0, autos.length - KEEP_AUTO))) {
        await rm(join(this.dir, old.file), { force: true });
        next = next.filter((d) => d !== old);
      }
      await this.write(next);
      this.onChange();
      return info;
    });
  }

  /** A draft by id, by name (newest with that name), or by its number in list() (1 = newest). */
  async find(ref: string): Promise<DraftInfo> {
    const list = await this.list();
    const r = ref.trim();
    const hit =
      list.find((d) => d.id === r) ??
      list.find((d) => d.name.toLowerCase() === r.toLowerCase()) ??
      (/^\d+$/.test(r) ? list[Number(r) - 1] : undefined) ??
      list.find((d) => d.name.toLowerCase().includes(r.toLowerCase()));
    if (!hit) throw new Error(list.length ? `No draft "${ref}". Drafts: ${list.map((d) => d.name).join(", ")}` : "This script has no drafts yet.");
    return hit;
  }

  async load(d: DraftInfo): Promise<Script> {
    return parseFountain(await readFile(join(this.dir, d.file), "utf8"));
  }

  remove(d: DraftInfo): Promise<void> {
    return this.serial(async () => {
      await rm(join(this.dir, d.file), { force: true });
      await this.write((await this.read()).filter((x) => x.id !== d.id));
      this.onChange();
    });
  }
}

// ───────────────────────── comparing ─────────────────────────

type Step = { op: "=" | "-" | "+"; a: number; b: number };

const key = (e: Element) => `${e.type}\u0000${e.text}\u0000${e.dual ? 1 : 0}\u0000${e.sceneNumber ?? ""}`;

/**
 * Element-level diff of two lists: "=" keeps a[a], "-" removes a[a], "+" adds
 * b[b] before a[a]. Longest common subsequence after trimming the shared
 * start and end; huge rewrites fall back to replace-everything-between.
 */
function diffSteps(A: Element[], B: Element[]): Step[] {
  const ka = A.map(key);
  const kb = B.map(key);
  let p = 0;
  while (p < ka.length && p < kb.length && ka[p] === kb[p]) p++;
  let s = 0;
  while (s < ka.length - p && s < kb.length - p && ka[ka.length - 1 - s] === kb[kb.length - 1 - s]) s++;
  const n = ka.length - p - s;
  const m = kb.length - p - s;
  const steps: Step[] = [];
  for (let i = 0; i < p; i++) steps.push({ op: "=", a: i, b: i });
  if (n * m <= 25_000_000) {
    const w = m + 1;
    const L = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) L[i * w + j] = ka[p + i] === kb[p + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && ka[p + i] === kb[p + j]) steps.push({ op: "=", a: p + i++, b: p + j++ });
      else if (i < n && (j >= m || L[(i + 1) * w + j] >= L[i * w + j + 1])) steps.push({ op: "-", a: p + i++, b: p + j });
      else steps.push({ op: "+", a: p + i, b: p + j++ });
    }
  } else {
    for (let i = 0; i < n; i++) steps.push({ op: "-", a: p + i, b: p });
    for (let j = 0; j < m; j++) steps.push({ op: "+", a: p + n, b: p + j });
  }
  for (let k = 0; k < s; k++) steps.push({ op: "=", a: p + n + k, b: p + m + k });
  return steps;
}

export type ElementEdit =
  | { kind: "added"; at: number; after: Element }
  | { kind: "removed"; at: number; before: Element }
  | { kind: "changed"; at: number; before: Element; after: Element };

/**
 * What turns `from` into `to`. Where lines were removed and others added in
 * the same place, lines of the same type pair up, in order, as changes (and
 * the rest pair by position when both sides have the same number left).
 * `at` indexes `from`: an added line goes before from[at]. Sorted by `at`,
 * with additions before the change or removal at the same index, so applying
 * the edits from last to first keeps every index valid.
 */
export function elementEdits(from: Element[], to: Element[]): ElementEdit[] {
  const steps = diffSteps(from, to);
  const out: ElementEdit[] = [];
  for (let k = 0; k < steps.length; ) {
    if (steps[k].op === "=") {
      k++;
      continue;
    }
    const removed: Step[] = [];
    const added: Step[] = [];
    while (k < steps.length && steps[k].op !== "=") (steps[k].op === "-" ? removed : added).push(steps[k++]);
    // partner[j]: the removed line that added line j replaces, if any.
    const partner: Array<number | undefined> = new Array(added.length);
    let from_ = 0;
    for (let j = 0; j < added.length; j++) {
      for (let i = from_; i < removed.length; i++) {
        if (from[removed[i].a].type === to[added[j].b].type) {
          partner[j] = i;
          from_ = i + 1;
          break;
        }
      }
    }
    const leftR = removed.map((_, i) => i).filter((i) => !partner.includes(i));
    const leftA = added.map((_, j) => j).filter((j) => partner[j] === undefined);
    if (leftR.length === leftA.length && leftR.every((i, n) => n === 0 || i > leftR[n - 1])) {
      // Pair the rest by position, but only where that keeps pairs in order.
      const ordered = leftA.every((j, n) => {
        const prev = partner.slice(0, j).filter((p) => p !== undefined) as number[];
        const next = partner.slice(j + 1).filter((p) => p !== undefined) as number[];
        return (!prev.length || leftR[n] > Math.max(...prev)) && (!next.length || leftR[n] < Math.min(...next));
      });
      if (ordered) leftA.forEach((j, n) => (partner[j] = leftR[n]));
    }
    const run: ElementEdit[] = [];
    const paired = new Set(partner.filter((p) => p !== undefined));
    for (let i = 0; i < removed.length; i++) if (!paired.has(i)) run.push({ kind: "removed", at: removed[i].a, before: from[removed[i].a] });
    let at = removed.length ? removed[0].a : (added[0]?.a ?? 0);
    for (let j = 0; j < added.length; j++) {
      const p = partner[j];
      if (p !== undefined) {
        run.push({ kind: "changed", at: removed[p].a, before: from[removed[p].a], after: to[added[j].b] });
        at = removed[p].a + 1;
      } else run.push({ kind: "added", at, after: to[added[j].b] });
    }
    // Stable sort keeps added lines at one index in order.
    const rank = (e: ElementEdit) => (e.kind === "added" ? 0 : 1);
    out.push(...run.map((e, n) => ({ e, n })).sort((x, y) => x.e.at - y.e.at || rank(x.e) - rank(y.e) || x.n - y.n).map((x) => x.e));
  }
  return out;
}

export interface DraftChange {
  kind: "added" | "removed" | "changed";
  type: ElementType;
  typeBefore?: ElementType;
  /** Visible text (emphasis markers removed). */
  text: string;
  diff: DiffPart[];
  /** Scene the line belongs to (heading, or "" before the first scene). */
  scene: string;
}

export interface Comparison {
  changes: DraftChange[];
  titleChanged: boolean;
  added: number;
  removed: number;
  changed: number;
  pagesFrom: number;
  pagesTo: number;
}

/** Scene heading in effect at each element index. */
function sceneAt(els: Element[]): string[] {
  let cur = "";
  return els.map((e) => (e.type === "scene_heading" ? (cur = plainOf(e.text) || "(untitled scene)") : cur));
}

/** The changes from `from` (e.g. a draft) to `to` (e.g. the script now). */
export function compareScripts(from: Script, to: Script): Comparison {
  const edits = elementEdits(from.elements, to.elements);
  const scenesFrom = sceneAt(from.elements);
  const scenesTo = sceneAt(to.elements);
  // Map each edit to the scene it lands in: added/changed lines by their place in `to`.
  const toIndex = new Map(to.elements.map((e, i) => [e, i]));
  const changes = edits.map((e): DraftChange => {
    if (e.kind === "removed") return { kind: "removed", type: e.before.type, text: plainOf(e.before.text), diff: [{ op: "-", text: plainOf(e.before.text) }], scene: scenesFrom[e.at] ?? "" };
    const scene = scenesTo[toIndex.get(e.after) ?? 0] ?? "";
    if (e.kind === "added") return { kind: "added", type: e.after.type, text: plainOf(e.after.text), diff: [{ op: "+", text: plainOf(e.after.text) }], scene };
    return {
      kind: "changed",
      type: e.after.type,
      ...(e.before.type !== e.after.type ? { typeBefore: e.before.type } : {}),
      text: plainOf(e.after.text),
      diff: wordDiff(plainOf(e.before.text), plainOf(e.after.text)),
      scene,
    };
  });
  const sameTitle = JSON.stringify(from.title) === JSON.stringify(to.title);
  return {
    changes,
    titleChanged: !sameTitle,
    added: changes.filter((c) => c.kind === "added").length,
    removed: changes.filter((c) => c.kind === "removed").length,
    changed: changes.filter((c) => c.kind === "changed").length,
    pagesFrom: paginate(from).pages.length,
    pagesTo: paginate(to).pages.length,
  };
}

/** A short text version of a comparison, for Claude. */
export function describeComparison(c: Comparison, fromName: string, toName: string): string {
  if (!c.changes.length && !c.titleChanged) return `${toName} is the same as ${fromName}.`;
  const lines = [
    `${fromName} → ${toName}: ${c.changed} changed, ${c.added} added, ${c.removed} removed line(s); ${c.pagesFrom} → ${c.pagesTo} pages.${c.titleChanged ? " Title page changed." : ""}`,
  ];
  let scene: string | null = null;
  for (const ch of c.changes.slice(0, 400)) {
    if (ch.scene !== scene) {
      scene = ch.scene;
      lines.push("", scene || "(before the first scene)");
    }
    const show = ch.diff.map((p) => (p.op === "=" ? p.text : p.op === "+" ? `{+${p.text}+}` : `[-${p.text}-]`)).join("");
    const type = ch.typeBefore ? `${ch.typeBefore}→${ch.type}` : ch.type;
    lines.push(`  ${ch.kind === "added" ? "+" : ch.kind === "removed" ? "-" : "~"} ${type}: ${show}`);
  }
  if (c.changes.length > 400) lines.push("", `(${c.changes.length - 400} more changes not shown)`);
  return lines.join("\n");
}

/**
 * Make the document match `target` in one undoable step, touching only the
 * lines that differ (so unchanged lines keep their ids and revision marks).
 * The title page is restored too; script settings stay as they are.
 */
export function restoreScript(doc: ScriptDocument, target: Script, label: string, source: EditSource): number {
  const edits = elementEdits(doc.script.elements, target.elements);
  const sameTitle = JSON.stringify(doc.script.title) === JSON.stringify(target.title);
  if (!edits.length && sameTitle) return 0;
  const current = [...doc.script.elements];
  doc.transact(label, source, (tx) => {
    // From the end, so earlier indices stay valid; equal-index inserts land in order.
    for (const e of [...edits].reverse()) {
      if (e.kind === "changed") {
        const t = e.after;
        tx.update(current[e.at].id, { type: t.type, text: t.text, dual: !!t.dual, sceneNumber: t.sceneNumber ?? null, ...(t.depth !== undefined ? { depth: t.depth } : {}) });
      } else if (e.kind === "removed") tx.remove(e.at, 1);
      else tx.insert(e.at, [{ ...e.after, revised: undefined }]);
    }
    if (!sameTitle) tx.title(target.title);
  });
  return edits.length + (sameTitle ? 0 : 1);
}

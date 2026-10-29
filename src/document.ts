import { type Element, type Script, type ScriptSettings, type TitleEntry, newId } from "./model.js";
import { type Pagination, paginate } from "./paginate.js";
import { type SceneInfo, scenes } from "./reports.js";

export type EditSource = "user" | "ai" | "system";

export type DocOp =
  | { kind: "insert"; index: number; elements: Element[] }
  | { kind: "delete"; index: number; elements: Element[] }
  | { kind: "update"; index: number; before: Element; after: Element }
  | { kind: "settings"; before: ScriptSettings; after: ScriptSettings }
  | { kind: "title"; before: TitleEntry[]; after: TitleEntry[] };
type Op = DocOp;

export interface HistoryEntry {
  seq: number;
  label: string;
  source: EditSource;
  time: string;
  ops: Op[];
  coalesce?: string;
  at?: number;
}

export interface DocumentChange {
  kind: "edit" | "undo" | "redo" | "replace";
  source: EditSource;
  /** Elements inserted or changed (empty for pure deletions). */
  ids: string[];
  /** The step's label and operations, in the order applied (not for "replace"). */
  label?: string;
  ops?: readonly DocOp[];
}

const COALESCE_MS = 1500;

function touchedIds(ops: Op[], undoing = false): string[] {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.kind === "update") ids.add(op.after.id);
    else if (op.kind === "insert" && !undoing) op.elements.forEach((e) => ids.add(e.id));
    else if (op.kind === "delete" && undoing) op.elements.forEach((e) => ids.add(e.id));
  }
  return [...ids];
}

export interface ElementPatch {
  type?: Element["type"];
  text?: string;
  dual?: boolean;
  sceneNumber?: string | null;
  depth?: number;
}

const clone = <T>(v: T): T => structuredClone(v);

/** Edits applied inside one undoable step. */
export class Transaction {
  readonly ops: Op[] = [];
  constructor(private doc: ScriptDocument) {}

  private mark(el: Element): Element {
    const rev = this.doc.script.settings.revision;
    return rev ? { ...el, revised: rev } : el;
  }

  insert(index: number, elements: Element[]): Element[] {
    const els = this.doc.script.elements;
    const at = Math.max(0, Math.min(index, els.length));
    const fresh = elements.map((e) => this.mark({ ...clone(e), id: this.doc.has(e.id) ? newId() : e.id }));
    els.splice(at, 0, ...fresh);
    this.ops.push({ kind: "insert", index: at, elements: clone(fresh) });
    this.doc.invalidate();
    return fresh;
  }

  remove(index: number, count: number): Element[] {
    const removed = this.doc.script.elements.splice(index, count);
    if (removed.length) this.ops.push({ kind: "delete", index, elements: clone(removed) });
    this.doc.invalidate();
    return removed;
  }

  update(id: string, patch: ElementPatch): Element {
    const index = this.doc.indexOf(id);
    if (index < 0) throw new Error(`No element with id ${id}`);
    const before = this.doc.script.elements[index];
    const after: Element = { ...before };
    if (patch.type !== undefined) after.type = patch.type;
    if (patch.text !== undefined) after.text = patch.text;
    if (patch.dual !== undefined) after.dual = patch.dual || undefined;
    if (patch.depth !== undefined) after.depth = patch.depth;
    if (patch.sceneNumber !== undefined) after.sceneNumber = patch.sceneNumber ?? undefined;
    if (after.type !== "character") delete after.dual;
    if (after.type !== "scene_heading") delete after.sceneNumber;
    const marked = this.mark(after);
    this.doc.script.elements[index] = marked;
    this.ops.push({ kind: "update", index, before: clone(before), after: clone(marked) });
    this.doc.invalidate();
    return marked;
  }

  /** Set or clear an element's revision mark directly. */
  updateRevision(id: string, revised: string | undefined): void {
    const index = this.doc.indexOf(id);
    if (index < 0) throw new Error(`No element with id ${id}`);
    const before = this.doc.script.elements[index];
    const after: Element = { ...before, revised };
    if (!revised) delete after.revised;
    this.doc.script.elements[index] = after;
    this.ops.push({ kind: "update", index, before: clone(before), after: clone(after) });
    this.doc.invalidate();
  }

  settings(patch: Partial<ScriptSettings>): void {
    const before = clone(this.doc.script.settings);
    const after = { ...before, ...patch };
    this.doc.script.settings = after;
    this.ops.push({ kind: "settings", before, after: clone(after) });
    this.doc.invalidate();
  }

  title(entries: TitleEntry[]): void {
    const before = clone(this.doc.script.title);
    this.doc.script.title = clone(entries);
    this.ops.push({ kind: "title", before, after: clone(entries) });
    this.doc.invalidate();
  }
}

/**
 * An open script: the element list plus undo/redo history. All mutations go
 * through transact() so every change — typed or made by an AI — is undoable
 * and attributed.
 */
export class ScriptDocument {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private seq = 0;
  private ids: Map<string, number> | null = null;
  private pag: Pagination | null = null;
  private sceneCache: SceneInfo[] | null = null;
  private listeners = new Set<(change: DocumentChange) => void>();
  private labelOverride: string | null = null;
  version = 0;
  savedVersion = 0;

  constructor(public script: Script) {}

  get modified(): boolean {
    return this.version !== this.savedVersion;
  }

  invalidate(): void {
    this.ids = null;
    this.pag = null;
    this.sceneCache = null;
  }

  private idMap(): Map<string, number> {
    if (!this.ids) {
      this.ids = new Map();
      this.script.elements.forEach((e, i) => this.ids!.set(e.id, i));
    }
    return this.ids;
  }

  has(id: string): boolean {
    return this.idMap().has(id);
  }

  indexOf(id: string): number {
    return this.idMap().get(id) ?? -1;
  }

  get(id: string): Element | undefined {
    const i = this.indexOf(id);
    return i < 0 ? undefined : this.script.elements[i];
  }

  pagination(): Pagination {
    return (this.pag ??= paginate(this.script));
  }

  scenes(): SceneInfo[] {
    return (this.sceneCache ??= scenes(this.script, this.pagination()));
  }

  onChange(listener: (change: DocumentChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: DocumentChange): void {
    for (const l of this.listeners) l(change);
  }

  /** Run fn with every step it makes labelled `label` (e.g. Claude's reason for an edit). */
  labelled<T>(label: string | undefined, fn: () => T): T {
    if (!label?.trim()) return fn();
    const prev = this.labelOverride;
    this.labelOverride = label.trim();
    try {
      return fn();
    } finally {
      this.labelOverride = prev;
    }
  }

  /**
   * Run edits as one undoable step. With coalesce, consecutive steps sharing
   * the key within a short window merge into one (typing a word is one undo).
   */
  transact<T>(label: string, source: EditSource, fn: (tx: Transaction) => T, opts: { coalesce?: string } = {}): T {
    label = this.labelOverride ?? label;
    const tx = new Transaction(this);
    let result: T;
    try {
      result = fn(tx);
    } catch (err) {
      for (const op of [...tx.ops].reverse()) this.applyOp(op, true);
      this.invalidate();
      throw err;
    }
    if (tx.ops.length) {
      const last = this.undoStack[this.undoStack.length - 1];
      const now = Date.now();
      if (opts.coalesce && last?.coalesce === opts.coalesce && last.source === source && now - (last.at ?? 0) < COALESCE_MS && !this.redoStack.length) {
        last.ops.push(...tx.ops);
        last.at = now;
      } else {
        this.undoStack.push({ seq: ++this.seq, label, source, time: new Date(now).toISOString(), ops: tx.ops, coalesce: opts.coalesce, at: now });
        if (this.undoStack.length > 500) this.undoStack.shift();
      }
      this.redoStack = [];
      this.version++;
      this.emit({ kind: "edit", source, ids: touchedIds(tx.ops), label, ops: tx.ops });
    }
    return result;
  }

  private applyOp(op: Op, invert: boolean): void {
    const els = this.script.elements;
    const insert = (o: { index: number; elements: Element[] }) => els.splice(o.index, 0, ...clone(o.elements));
    const remove = (o: { index: number; elements: Element[] }) => els.splice(o.index, o.elements.length);
    switch (op.kind) {
      case "insert":
        if (invert) remove(op);
        else insert(op);
        break;
      case "delete":
        if (invert) insert(op);
        else remove(op);
        break;
      case "update":
        els[op.index] = clone(invert ? op.before : op.after);
        break;
      case "settings":
        this.script.settings = clone(invert ? op.before : op.after);
        break;
      case "title":
        this.script.title = clone(invert ? op.before : op.after);
        break;
    }
    this.invalidate();
  }

  undo(): HistoryEntry | undefined {
    const entry = this.undoStack.pop();
    if (!entry) return undefined;
    for (const op of [...entry.ops].reverse()) this.applyOp(op, true);
    this.redoStack.push(entry);
    this.version++;
    this.emit({ kind: "undo", source: entry.source, ids: touchedIds(entry.ops, true), label: entry.label, ops: entry.ops });
    return entry;
  }

  redo(): HistoryEntry | undefined {
    const entry = this.redoStack.pop();
    if (!entry) return undefined;
    for (const op of entry.ops) this.applyOp(op, false);
    this.undoStack.push(entry);
    this.version++;
    this.emit({ kind: "redo", source: entry.source, ids: touchedIds(entry.ops), label: entry.label, ops: entry.ops });
    return entry;
  }

  history(limit = 20): Array<{ seq: number; label: string; source: EditSource; time: string; changes: number }> {
    return this.undoStack
      .slice(-limit)
      .reverse()
      .map(({ seq, label, source, time, ops }) => ({ seq, label, source, time, changes: ops.length }));
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Replace the whole script (e.g. external file change) without history. */
  replaceAll(script: Script): void {
    this.script = script;
    this.undoStack = [];
    this.redoStack = [];
    this.invalidate();
    this.emit({ kind: "replace", source: "system", ids: [] });
    this.version++;
    this.savedVersion = this.version;
  }
}

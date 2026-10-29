import type { DocOp, DocumentChange, ScriptDocument } from "./document.js";
import { plainOf } from "./inline.js";
import type { Element } from "./model.js";

// Review of Claude's edits. Claude's changes apply immediately (so pagination
// and Claude's next reads see them) and are tracked here as suggestions the
// writer accepts or rejects. Rejecting restores the original exactly. Editing
// a suggested element yourself accepts it with your changes; undoing Claude's
// edit removes the suggestion with it.

export interface Suggestion {
  id: number;
  kind: "insert" | "update" | "delete";
  /** The element added or changed, or the element removed. */
  elementId: string;
  /** The original element (update and delete). */
  before?: Element;
  /** The text Claude proposed (insert and update). */
  proposed?: string;
  /** Delete: the element the removed one followed (null: it was first), and its index as a fallback. */
  prevId?: string | null;
  index?: number;
  /** Claude's label for the edit. */
  label: string;
  time: string;
}

export type Verdict = "accepted" | "rejected" | "edited";

export interface ReviewNote {
  label: string;
  kind: Suggestion["kind"];
  verdict: Verdict;
  /** The text Claude proposed (insert/update) or removed (delete). */
  text: string;
  /** What the writer kept instead, when they edited Claude's version. */
  kept?: string;
  reason?: string;
  time: string;
}

export type DiffPart = { op: "=" | "+" | "-"; text: string };

/** Word-level diff of two strings (whitespace kept with the words). */
export function wordDiff(a: string, b: string): DiffPart[] {
  const A = a.match(/\s+|[^\s]+/g) ?? [];
  const B = b.match(/\s+|[^\s]+/g) ?? [];
  const n = A.length;
  const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (op: DiffPart["op"], text: string) => {
    const last = out[out.length - 1];
    if (last?.op === op) last.text += text;
    else out.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) {
      push("=", A[i]);
      i++;
      j++;
    } else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) push("-", A[i++]);
    else push("+", B[j++]);
  }
  return out;
}

const sameContent = (a: Element, b: Element) => a.type === b.type && a.text === b.text && !!a.dual === !!b.dual;

export class Review {
  private items: Suggestion[] = [];
  private notes: ReviewNote[] = [];
  private seq = 0;
  /** True while the review applies a rejection, so its own edit isn't taken as the writer's. */
  private restoring = false;
  private unsubscribe: () => void;

  constructor(private doc: ScriptDocument) {
    this.unsubscribe = doc.onChange((c) => this.observe(c));
  }

  dispose() {
    this.unsubscribe();
  }

  get pending(): readonly Suggestion[] {
    return this.items;
  }

  private find(elementId: string, kinds: Suggestion["kind"][] = ["insert", "update"]) {
    return this.items.find((s) => s.elementId === elementId && kinds.includes(s.kind));
  }

  private observe(c: DocumentChange) {
    if (c.kind === "replace") {
      this.items = [];
      return;
    }
    if ((c.kind === "edit" || c.kind === "redo") && c.source === "ai" && c.ops) this.track(c.ops, c.label ?? "Claude's edit");
    else if (c.kind === "edit" && c.source !== "ai" && !this.restoring) {
      // The writer edited Claude's text: accepted, with their changes. Deleting
      // it counts as a rejection.
      for (const id of c.ids) {
        const s = this.find(id);
        if (s) this.resolve(s, "edited");
      }
      for (const op of c.ops ?? []) {
        if (op.kind !== "delete") continue;
        for (const el of op.elements) {
          const s = this.find(el.id);
          if (s) this.resolve(s, "rejected", "deleted by the writer", el);
        }
      }
    }
    this.prune();
  }

  private track(ops: readonly DocOp[], label: string) {
    const time = new Date().toISOString();
    for (const op of ops) {
      if (op.kind === "insert") {
        for (const el of op.elements) this.items.push({ id: ++this.seq, kind: "insert", elementId: el.id, proposed: el.text, label, time });
      } else if (op.kind === "update") {
        const existing = this.find(op.after.id);
        if (existing) existing.proposed = op.after.text;
        else this.items.push({ id: ++this.seq, kind: "update", elementId: op.after.id, before: op.before, proposed: op.after.text, label, time });
      } else if (op.kind === "delete") {
        op.elements.forEach((el, k) => {
          const existing = this.find(el.id);
          if (existing?.kind === "insert") {
            this.items = this.items.filter((s) => s !== existing); // added then removed: nothing to review
            return;
          }
          const before = existing?.before ?? el;
          if (existing) this.items = this.items.filter((s) => s !== existing);
          // Restored in order, so each follows the one deleted before it.
          const prevId = k > 0 ? op.elements[k - 1].id : op.index > 0 ? (this.doc.script.elements[op.index - 1]?.id ?? null) : null;
          this.items.push({ id: ++this.seq, kind: "delete", elementId: el.id, before, prevId, index: op.index + k, label, time });
        });
      }
    }
  }

  /** Drop suggestions that no longer apply (undone, deleted, or back to the original). */
  private prune() {
    this.items = this.items.filter((s) => {
      const el = this.doc.get(s.elementId);
      if (s.kind === "delete") return !el;
      if (!el) return false;
      return !(s.kind === "update" && s.before && sameContent(el, s.before));
    });
  }

  private resolve(s: Suggestion, verdict: Verdict, reason?: string, current = this.doc.get(s.elementId)) {
    this.notes.push({
      label: s.label,
      kind: s.kind,
      verdict,
      text: s.kind === "delete" ? (s.before?.text ?? "") : (s.proposed ?? ""),
      ...(verdict === "edited" && current ? { kept: current.text } : {}),
      ...(reason ? { reason } : {}),
      time: new Date().toISOString(),
    });
    this.items = this.items.filter((x) => x !== s);
  }

  accept(ids?: number[]) {
    for (const s of this.items.filter((x) => !ids || ids.includes(x.id))) this.resolve(s, "accepted");
  }

  /** Put the original back for these suggestions (all when ids is omitted), as one undo step. */
  reject(ids?: number[], reason?: string) {
    const chosen = this.items.filter((x) => !ids || ids.includes(x.id));
    if (!chosen.length) return;
    this.restoring = true;
    try {
      this.doc.transact(chosen.length === 1 ? "Reject Claude's change" : `Reject ${chosen.length} Claude changes`, "user", (tx) => {
        // Take out Claude's additions and restore changed lines first, then put
        // deleted lines back in their original order.
        for (const s of chosen) {
          if (s.kind === "insert") {
            const i = this.doc.indexOf(s.elementId);
            if (i >= 0) tx.remove(i, 1);
          } else if (s.kind === "update" && s.before && this.doc.has(s.elementId)) {
            const b = s.before;
            tx.update(s.elementId, { type: b.type, text: b.text, dual: !!b.dual, sceneNumber: b.sceneNumber ?? null });
          }
        }
        for (const s of chosen) {
          if (s.kind !== "delete" || !s.before) continue;
          const after = s.prevId ? this.doc.indexOf(s.prevId) : -1;
          const at = s.prevId === null ? 0 : after >= 0 ? after + 1 : Math.min(s.index ?? 0, this.doc.script.elements.length);
          tx.insert(at, [s.before]);
        }
      });
    } finally {
      this.restoring = false;
    }
    for (const s of chosen) this.resolve(s, "rejected", reason);
    this.prune();
  }

  /** What the writer decided since the last call, for Claude. */
  takeNotes(): ReviewNote[] {
    const out = this.notes;
    this.notes = [];
    return out;
  }

  /** Suggestions with a word diff, for the editor. */
  describe(): Array<{ id: number; kind: Suggestion["kind"]; elementId: string; prevId?: string | null; label: string; typeBefore?: string; diff: DiffPart[] }> {
    return this.items.map((s) => {
      const el = this.doc.get(s.elementId);
      const now = el ? plainOf(el.text) : "";
      const was = s.before ? plainOf(s.before.text) : "";
      const diff: DiffPart[] = s.kind === "insert" ? [{ op: "+", text: now }] : s.kind === "delete" ? [{ op: "-", text: was }] : wordDiff(was, now);
      return {
        id: s.id,
        kind: s.kind,
        elementId: s.elementId,
        ...(s.kind === "delete" ? { prevId: s.prevId } : {}),
        label: s.label,
        ...(s.kind === "update" && s.before && el && s.before.type !== el.type ? { typeBefore: s.before.type } : {}),
        diff,
      };
    });
  }
}

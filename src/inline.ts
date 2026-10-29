// Inline emphasis as styled runs. Scripts store Fountain markup (**bold**,
// *italic*, _underline_); the editor shows formatting and offsets count only
// the visible characters. Shared by the engine, the main process and the
// editor page, so it must not import anything.

export interface Style {
  b?: boolean;
  i?: boolean;
  u?: boolean;
}

export interface Run extends Style {
  text: string;
}

export type StyleKey = "b" | "i" | "u";

export const sameStyle = (a: Style, b: Style) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.u === !!b.u;
const styleOf = (s: Style): Style => ({ ...(s.b ? { b: true } : {}), ...(s.i ? { i: true } : {}), ...(s.u ? { u: true } : {}) });

/** Fountain markup to runs. [[notes]] stay as literal text. */
export function toRuns(src: string): Run[] {
  const runs: Run[] = [];
  let text = "";
  let bold = false;
  let italic = false;
  let underline = false;
  const flush = () => {
    if (text) runs.push({ text, ...styleOf({ b: bold, i: italic, u: underline }) });
    text = "";
  };
  // An opening marker needs a non-space after it and a matching marker later.
  const closes = (marker: string, from: number) => {
    const at = src.indexOf(marker, from);
    return at > from && !/\s/.test(src[from]) && src[at - 1] !== "\\";
  };
  for (let k = 0; k < src.length; k++) {
    const c = src[k];
    if (c === "[" && src[k + 1] === "[") {
      const end = src.indexOf("]]", k + 2);
      if (end >= 0) {
        text += src.slice(k, end + 2);
        k = end + 1;
        continue;
      }
    }
    if (c === "\\" && k + 1 < src.length && "*_\\".includes(src[k + 1])) {
      text += src[++k];
      continue;
    }
    if (c === "_") {
      if (underline || closes("_", k + 1)) {
        flush();
        underline = !underline;
        continue;
      }
    } else if (c === "*") {
      let n = 1;
      while (src[k + n] === "*" && n < 3) n++;
      let after = k + n;
      let toggleB = false;
      let toggleI = false;
      if (n === 3 && bold !== italic) {
        // One style closes and the other opens (***), or failing that the open one just closes.
        if (closes(bold ? "*" : "**", after)) toggleB = toggleI = true;
        else {
          toggleB = bold;
          toggleI = italic;
          after = k + (bold ? 2 : 1);
        }
      } else if (n === 3) {
        // Both on: close both. Both off: open both if they close together or one by one.
        toggleB = toggleI = bold || closes("***", after) || (closes("*", after) && closes("**", after));
      } else if (n === 2) {
        toggleB = bold || closes("**", after);
      } else {
        toggleI = italic || closes("*", after);
      }
      if (toggleB || toggleI) {
        flush();
        if (toggleB) bold = !bold;
        if (toggleI) italic = !italic;
        k = after - 1;
        continue;
      }
    }
    text += c;
  }
  flush();
  return normalizeRuns(runs);
}

/**
 * Merge neighbours with the same style and drop empty runs. A style can't open
 * on whitespace in Fountain, so leading spaces stay in the previous style.
 */
export function normalizeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  const push = (text: string, s: Style) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && sameStyle(last, s)) last.text += text;
    else out.push({ text, ...styleOf(s) });
  };
  for (const r of runs) {
    let text = r.text;
    const prev: Style = out[out.length - 1] ?? {};
    if ((r.b && !prev.b) || (r.i && !prev.i) || (r.u && !prev.u)) {
      const lead = /^\s+/.exec(text)?.[0];
      if (lead) {
        push(lead, { b: r.b && prev.b, i: r.i && prev.i, u: r.u && prev.u });
        text = text.slice(lead.length);
      }
    }
    push(text, r);
  }
  return out;
}

export function runsEqual(a: Run[], b: Run[], ignoreCase = false): boolean {
  if (a.length !== b.length) return false;
  const t = (s: string) => (ignoreCase ? s.toUpperCase() : s);
  return a.every((r, k) => t(r.text) === t(b[k].text) && sameStyle(r, b[k]));
}

function markers(from: Style, to: Style): string {
  const b = !!from.b !== !!to.b;
  const i = !!from.i !== !!to.i;
  return (from.u && !to.u ? "_" : "") + (b && i ? "***" : b ? "**" : i ? "*" : "") + (!from.u && to.u ? "_" : "");
}

function serialize(runs: Run[], escape: boolean): string {
  let out = "";
  let cur: Style = {};
  for (const r of runs) {
    out += markers(cur, r) + (escape ? r.text.replace(/[*_\\]/g, "\\$&") : r.text);
    cur = r;
  }
  return out + markers(cur, {});
}

/** Runs to Fountain markup, escaping * _ \ only where they would be misread. */
export function fromRuns(runs: Run[]): string {
  const clean = normalizeRuns(runs);
  const plain = serialize(clean, false);
  if (runsEqual(toRuns(plain), clean)) return plain;
  return serialize(clean, true);
}

export const plainText = (runs: Run[]) => runs.map((r) => r.text).join("");

/** Visible text of Fountain markup (notes kept). */
export const plainOf = (markup: string) => plainText(toRuns(markup));

/** The runs covering visible characters [start, end). */
export function sliceRuns(runs: Run[], start: number, end = Infinity): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const a = Math.max(start, at);
    const z = Math.min(end, at + r.text.length);
    if (z > a) out.push({ ...r, text: r.text.slice(a - at, z - at) });
    at += r.text.length;
  }
  return out;
}

/** The style typing at `offset` picks up: the character before it, else after. */
export function styleAt(runs: Run[], offset: number): Style {
  let at = 0;
  for (const r of runs) {
    if (offset > at && offset <= at + r.text.length) return styleOf(r);
    at += r.text.length;
  }
  return runs[0] && offset === 0 ? styleOf(runs[0]) : {};
}

/** Insert text at a visible offset, styled like its surroundings unless a style is given. */
export function insertRuns(runs: Run[], offset: number, insert: string | Run[], style?: Style): Run[] {
  const added = typeof insert === "string" ? [{ text: insert, ...(style ?? styleAt(runs, offset)) }] : insert;
  return normalizeRuns([...sliceRuns(runs, 0, offset), ...added, ...sliceRuns(runs, offset)]);
}

export const deleteRuns = (runs: Run[], start: number, end: number) => normalizeRuns([...sliceRuns(runs, 0, start), ...sliceRuns(runs, end)]);

/** Whether every visible character in [start, end) has the style. */
export function hasStyle(runs: Run[], start: number, end: number, key: StyleKey): boolean {
  const part = sliceRuns(runs, start, end);
  return part.length > 0 && part.every((r) => r[key]);
}

/** Set or clear bold/italic/underline on [start, end). */
export function setStyle(runs: Run[], start: number, end: number, key: StyleKey, on: boolean): Run[] {
  const mid = sliceRuns(runs, start, end).map((r) => ({ ...r, [key]: on }));
  return normalizeRuns([...sliceRuns(runs, 0, start), ...mid, ...sliceRuns(runs, end)]);
}

/** Bold/italic/underline [start, end), or remove it when the whole range already has it. */
export const toggleStyle = (runs: Run[], start: number, end: number, key: StyleKey) => setStyle(runs, start, end, key, !hasStyle(runs, start, end, key));

// Scriptwright editor page. The document lives in the main process; this page
// is a view that sends keyboard-level operations and reconciles state pushes
// (its own edits, undo, and Claude's edits through MCP) by element id.
// Emphasis shows as formatting; offsets count visible characters only.

import { type Run, type Style, type StyleKey, deleteRuns, fromRuns, insertRuns, normalizeRuns, plainText, runsEqual, setStyle, sliceRuns, styleAt } from "../../inline.js";

type ElementType =
  | "scene_heading" | "action" | "character" | "parenthetical" | "dialogue" | "transition" | "shot"
  | "centered" | "lyrics" | "act_break" | "page_break" | "section" | "synopsis" | "note" | "boneyard";

interface ScriptElement {
  id: string;
  type: ElementType;
  /** Visible text (the main process sends markup; reconcile replaces it). */
  text: string;
  runs?: Run[];
  dual?: boolean;
  sceneNumber?: string;
  depth?: number;
  revised?: string;
}

interface Format {
  indent: number;
  width: number;
  spaceBefore: number;
  caps: boolean;
  align: "left" | "center" | "right";
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

/** Dual dialogue columns, in characters (layout.ts DUAL). */
interface DualFormat {
  columnWidth: number;
  rightColumn: number;
  character: { indent: number; width: number };
  parenthetical: { indent: number; width: number };
  dialogue: { indent: number; width: number };
}

interface State {
  path: string;
  name: string;
  format: string;
  autosaves: boolean;
  modified: boolean;
  pages: number;
  words: number;
  elements?: ScriptElement[];
  breaks: Array<{ page: number; id: string; line: number }>;
  sceneNumbers: Record<string, string>;
  cues: Record<string, string>;
  revised: Record<string, string>;
  pairs: Array<{ left: string[]; right: string[] }>;
  review: ReviewItem[];
  scenes: Array<{ id: string; number: string; heading: string; page: number; length: string; synopsis?: string }>;
  characters: Array<{ name: string; speeches: number; words: number }>;
  history: Array<{ seq: number; label: string; source: string; time: string }>;
  settings: { sceneNumbers: boolean; revision: string | null };
  change?: { kind: string; source: string; ids: string[] };
}

interface Caret {
  id: string;
  offset: number;
}

/** One of Claude's edits awaiting review. */
interface ReviewItem {
  id: number;
  kind: "insert" | "update" | "delete";
  elementId: string;
  prevId?: string | null;
  label: string;
  typeBefore?: string;
  diff: Array<{ op: "=" | "+" | "-"; text: string }>;
}

interface Api {
  state(): Promise<State | null>;
  formats(): Promise<{ elements: Record<string, Format>; dual: DualFormat; revisions: Record<string, { paper: string; ink: string }> }>;
  live(): Promise<{ url: string; clients: number }>;
  op(op: Record<string, unknown>): Promise<{ caret?: Caret }>;
  undo(): Promise<unknown>;
  title(entries?: Array<{ key: string; value: string }>): Promise<Array<{ key: string; value: string }>>;
  redo(): Promise<unknown>;
  complete(q: { type: ElementType; text: string; id?: string }): Promise<string[]>;
  command(name: string): Promise<unknown>;
  context(ctx: { elementId?: string; offset?: number; selection?: string }): void;
  review(action: { do: "accept" | "reject"; ids?: number[]; reason?: string }): Promise<void>;
  drafts(action: { do: "list" | "save" | "compare" | "restore" | "delete"; id?: string; name?: string }): Promise<any>;
  ask(req: { instruction: string; ids: string[] }): Promise<void>;
  askStop(): Promise<void>;
  ai(action: { do: "status" | "refresh" | "use" | "signin" | "cancel-signin" | "open-url" | "locate"; provider?: string }): Promise<unknown>;
  on(channel: string, cb: (payload: any) => void): void;
}

const api = (window as unknown as { sw: Api }).sw;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const root = $("script");
const overlay = $("overlay");
const desk = $("desk");
const typeSelect = $<HTMLSelectElement>("type-select");
const ac = $("ac");

const CAPS: ElementType[] = ["scene_heading", "character", "transition", "shot", "act_break"];
const PLACEHOLDER: Partial<Record<ElementType, string>> = {
  scene_heading: "INT. LOCATION - DAY",
  action: "Action",
  character: "CHARACTER",
  parenthetical: "(beat)",
  dialogue: "Dialogue",
  transition: "CUT TO:",
  shot: "CLOSE ON",
  section: "Section",
  synopsis: "Synopsis",
  note: "Note",
};

let elements: ScriptElement[] = [];
const byId = new Map<string, ScriptElement>();
const order = new Map<string, number>();
const blocks = new Map<string, HTMLDivElement>();
/** Elements with typing in flight; state pushes must not overwrite their text. */
const pending = new Map<string, number>();
/** Claude's pending inserts and rewrites, by element. */
const suggested = new Map<string, ReviewItem>();
let state: State | null = null;
/** Lines the AI is working on for an Ask request. */
const asking = new Set<string>();
/** The AI the writer uses (ChatGPT or Claude), for labels. */
let ai = "ChatGPT";
/** Last caret position inside the script, for actions started from the sidebar or toolbar. */
let lastCaret: Caret | null = null;

// ───────────────────────── text & caret helpers ─────────────────────────

function blockOf(node: Node | null): HTMLDivElement | null {
  let n: Node | null = node;
  while (n && n !== root) {
    if (n instanceof HTMLDivElement && n.dataset.id) return n;
    n = n.parentNode;
  }
  return null;
}

function textOf(b: HTMLElement): string {
  return b.textContent ?? "";
}

const STYLE_KEYS: StyleKey[] = ["b", "i", "u"];

/** Show styled runs: plain text nodes, and a span per styled run. */
function setRuns(b: HTMLElement, runs: Run[]) {
  b.textContent = "";
  for (const r of runs) {
    const keys = STYLE_KEYS.filter((k) => r[k]);
    if (!keys.length) {
      b.append(r.text);
      continue;
    }
    const span = document.createElement("span");
    span.className = keys.map((k) => `s-${k}`).join(" ");
    span.textContent = r.text;
    b.append(span);
  }
  const text = plainText(runs);
  // Chromium can't hold a caret in an empty block (it moves it to the previous
  // line), and a trailing newline (Shift+Enter at the end) shows no new line,
  // unless a <br> follows. textContent ignores the <br>.
  if (!text || text.endsWith("\n")) b.append(document.createElement("br"));
  b.classList.toggle("empty", !text);
}

function setText(b: HTMLElement, text: string) {
  setRuns(b, text ? [{ text }] : []);
}

/** The styled runs a block shows, including formatting the browser added itself. */
function runsOf(b: HTMLElement): Run[] {
  const runs: Run[] = [];
  const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s: Style = {};
    for (let p = n.parentElement; p && p !== b; p = p.parentElement) {
      const tag = p.tagName;
      if (p.classList.contains("s-b") || tag === "B" || tag === "STRONG" || Number(p.style.fontWeight) >= 600 || p.style.fontWeight === "bold") s.b = true;
      if (p.classList.contains("s-i") || tag === "I" || tag === "EM" || p.style.fontStyle === "italic") s.i = true;
      if (p.classList.contains("s-u") || tag === "U" || p.style.textDecoration.includes("underline")) s.u = true;
    }
    runs.push({ text: (n as Text).data, ...s });
  }
  return normalizeRuns(runs);
}

/** Only text nodes, our style spans and a trailing <br> belong in an element block. */
function isClean(b: HTMLElement): boolean {
  const kids = b.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType === Node.TEXT_NODE) continue;
    if (k.nodeName === "BR" && i === kids.length - 1) continue;
    if (k instanceof HTMLSpanElement && /^s-[biu]( s-[biu])*$/.test(k.className) && !k.getAttribute("style") && k.childNodes.length === 1 && k.firstChild!.nodeType === Node.TEXT_NODE) continue;
    return false;
  }
  return true;
}

const HEADING_START = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[./ ]/i;

/** Typing INT./EXT. at the start of action makes it a scene heading. */
function maybeHeading(b: HTMLDivElement, before: string): boolean {
  const el = byId.get(b.dataset.id!);
  const text = textOf(b);
  if (el?.type !== "action" || !HEADING_START.test(text) || text.includes("\n") || before.length > 5) return false;
  run({ kind: "setType", id: el.id, type: "scene_heading" });
  return true;
}

function offsetIn(b: HTMLElement, node: Node, off: number): number {
  const r = document.createRange();
  r.selectNodeContents(b);
  try {
    r.setEnd(node, off);
  } catch {
    return textOf(b).length;
  }
  return r.toString().length;
}

function caret(): (Caret & { block: HTMLDivElement }) | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !sel.focusNode) return null;
  const block = blockOf(sel.focusNode);
  if (!block) return null;
  return { id: block.dataset.id!, offset: offsetIn(block, sel.focusNode, sel.focusOffset), block };
}

/** The selection as ordered endpoints, or null when collapsed. */
function span(): { from: Caret; to: Caret; multi: boolean } | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) return null;
  const a = blockOf(sel.anchorNode);
  const f = blockOf(sel.focusNode);
  if (!a || !f) return null;
  const pa = { id: a.dataset.id!, offset: offsetIn(a, sel.anchorNode, sel.anchorOffset) };
  const pf = { id: f.dataset.id!, offset: offsetIn(f, sel.focusNode, sel.focusOffset) };
  const before = order.get(pa.id)! < order.get(pf.id)! || (pa.id === pf.id && pa.offset <= pf.offset);
  const [from, to] = before ? [pa, pf] : [pf, pa];
  return { from, to, multi: from.id !== to.id };
}

/** DOM position of a visible offset. At a style boundary it stays in the run before. */
function pointIn(b: HTMLElement, offset: number): [Node, number] {
  let left = Math.max(0, Math.min(offset, textOf(b).length));
  const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (left <= node.length) return [node, left];
    left -= node.length;
  }
  return [b, 0]; // empty element: before its placeholder <br>
}

function place(id: string, offset: number, scroll = true) {
  const b = blocks.get(id);
  if (!b) return;
  const r = document.createRange();
  r.setStart(...pointIn(b, offset));
  r.collapse(true);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  root.focus({ preventScroll: true });
  if (scroll) scrollToCaret(b);
}

function select(from: Caret, to: Caret) {
  const a = blocks.get(from.id);
  const z = blocks.get(to.id);
  if (!a || !z) return;
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.setBaseAndExtent(...pointIn(a, from.offset), ...pointIn(z, to.offset));
  root.focus({ preventScroll: true });
}

function scrollToCaret(b: HTMLElement) {
  const rect = b.getBoundingClientRect();
  const d = desk.getBoundingClientRect();
  if (rect.top < d.top + 60 || rect.bottom > d.bottom - 60) b.scrollIntoView({ block: "center" });
}

// ───────────────────────── rendering ─────────────────────────

function applyAttrs(b: HTMLDivElement, el: ScriptElement) {
  b.dataset.type = el.type;
  b.dataset.placeholder = PLACEHOLDER[el.type] ?? "";
  const num = state?.sceneNumbers[el.id];
  if (el.type === "scene_heading" && num) b.dataset.num = num;
  else delete b.dataset.num;
  const cue = state?.cues[el.id];
  if (cue && cue.toUpperCase().startsWith(el.text.toUpperCase())) b.dataset.contd = cue.slice(el.text.length);
  else delete b.dataset.contd;
  if (el.dual) b.dataset.dual = "1";
  else delete b.dataset.dual;
  if (el.revised) b.dataset.revised = el.revised;
  else delete b.dataset.revised;
  b.classList.toggle("ai-touched", suggested.has(el.id));
  b.classList.toggle("asking", asking.has(el.id));
}

function sameRuns(el: ScriptElement, b: HTMLElement): boolean {
  return runsEqual(el.runs ?? [], runsOf(b), CAPS.includes(el.type));
}

/** Dual dialogue wrappers (two side-by-side columns), keyed by the left column's first element. */
const pairWraps = new Map<string, { wrap: HTMLDivElement; cols: HTMLDivElement[] }>();

function pairWrap(key: string) {
  let w = pairWraps.get(key);
  if (!w) {
    const wrap = document.createElement("div");
    wrap.className = "dual-pair";
    const cols = [0, 1].map(() => wrap.appendChild(document.createElement("div")));
    cols.forEach((col) => (col.className = "dual-col"));
    w = { wrap, cols };
    pairWraps.set(key, w);
  }
  return w;
}

/** Move node to just after `after` in parent (or first), if it isn't there already. */
function putAfter(parent: HTMLElement, node: HTMLElement, after: ChildNode | null) {
  const want = after ? after.nextSibling : parent.firstChild;
  if (want !== node) parent.insertBefore(node, want);
}

function reconcile(next: ScriptElement[]) {
  const c = caret();
  const keep = new Map(blocks);
  let prev: ChildNode | null = null;
  let caretTextChanged = false;
  const column = new Map<string, { key: string; col: number }>();
  for (const p of state?.pairs ?? []) {
    for (const id of p.left) column.set(id, { key: p.left[0], col: 0 });
    for (const id of p.right) column.set(id, { key: p.left[0], col: 1 });
  }
  const usedWraps = new Set<string>();
  const lastIn = new Map<HTMLElement, ChildNode>();
  elements = next;
  byId.clear();
  order.clear();
  for (const el of next) {
    el.runs ??= el.text ? [{ text: el.text }] : [];
    el.text = plainText(el.runs);
  }
  next.forEach((el, i) => {
    byId.set(el.id, el);
    order.set(el.id, i);
    let b = keep.get(el.id);
    if (b) keep.delete(el.id);
    else {
      b = document.createElement("div");
      b.className = "el";
      b.dataset.id = el.id;
      blocks.set(el.id, b);
      setRuns(b, el.runs!);
    }
    applyAttrs(b, el);
    if (!pending.has(el.id) && !sameRuns(el, b)) {
      setRuns(b, el.runs!);
      if (c?.id === el.id) caretTextChanged = true;
    }
    const col = column.get(el.id);
    if (!col) {
      putAfter(root, b, prev);
      prev = b;
      return;
    }
    const w = pairWrap(col.key);
    if (!usedWraps.has(col.key)) {
      usedWraps.add(col.key);
      putAfter(root, w.wrap, prev);
      prev = w.wrap;
    }
    const parent = w.cols[col.col];
    putAfter(parent, b, lastIn.get(parent) ?? null);
    lastIn.set(parent, b);
  });
  for (const [id, b] of keep) {
    b.remove();
    blocks.delete(id);
  }
  for (const [key, w] of pairWraps) {
    if (usedWraps.has(key)) continue;
    w.wrap.remove();
    pairWraps.delete(key);
  }
  // Moving a block between columns drops the selection; put the caret back.
  const focus = getSelection()?.focusNode ?? null;
  const cb = c && blocks.get(c.id);
  if (c && cb && (caretTextChanged || !cb.contains(focus))) place(c.id, c.offset, false);
}

function refreshAttrs() {
  for (const el of elements) {
    const b = blocks.get(el.id);
    if (b) applyAttrs(b, el);
  }
}

function lineHeight(): number {
  return parseFloat(getComputedStyle(root).lineHeight) || 16;
}

let revisionOrder: string[] = [];

function drawOverlay() {
  if (!state) return;
  overlay.textContent = "";
  const lh = lineHeight();
  const base = root.offsetTop;
  // Each page takes its latest revision's colour, as printed.
  const pageRev = new Map<number, string>();
  for (const el of elements) {
    if (!el.revised) continue;
    const page = currentPage(el.id);
    const have = pageRev.get(page);
    if (!have || revisionOrder.indexOf(el.revised) > revisionOrder.indexOf(have)) pageRev.set(page, el.revised);
  }
  for (const br of state.breaks) {
    const b = blocks.get(br.id);
    if (!b) continue;
    const gap = br.line === 0 ? parseFloat(getComputedStyle(b).marginTop) / 2 : 0;
    const top = base + b.offsetTop + br.line * lh - gap;
    const mark = document.createElement("div");
    mark.className = "pb";
    mark.style.top = `${top}px`;
    const label = document.createElement("span");
    const rev = pageRev.get(br.page);
    label.textContent = rev ? `${br.page}. ${rev} rev.` : `${br.page}.`;
    if (rev) mark.dataset.rev = rev;
    mark.append(label);
    overlay.append(mark);
  }
  for (const el of elements) {
    const b = blocks.get(el.id);
    if (!b) continue;
    if (el.revised) {
      const mark = document.createElement("div");
      mark.className = "rev";
      mark.dataset.rev = el.revised;
      mark.title = `${el.revised} revision`;
      mark.textContent = "*";
      mark.style.top = `${base + b.offsetTop}px`;
      overlay.append(mark);
    }
    if (suggested.has(el.id)) {
      const bar = document.createElement("div");
      bar.className = "ai-bar";
      bar.style.top = `${base + b.offsetTop}px`;
      bar.style.height = `${b.offsetHeight}px`;
      overlay.append(bar);
    }
  }
}

function applyFormats({ elements: formats, dual, revisions }: { elements: Record<string, Format>; dual: DualFormat; revisions: Record<string, { paper: string; ink: string }> }) {
  const css: string[] = [];
  // Revision colours: marks in the revision's ink, revised pages labelled on its paper.
  revisionOrder = Object.keys(revisions);
  for (const [name, c] of Object.entries(revisions)) {
    css.push(`.rev[data-rev="${name}"]{color:${c.ink}}.pb[data-rev="${name}"] span{background:${c.paper};color:${c.ink}}#st-rev[data-rev="${name}"]::before{background:${c.paper};border-color:${c.ink}}`);
  }
  for (const [type, f] of Object.entries(formats)) {
    css.push(
      `.el[data-type="${type}"]{margin-left:${f.indent}ch;width:${f.width}ch;margin-top:calc(${f.spaceBefore} * var(--lh));` +
        `text-transform:${f.caps ? "uppercase" : "none"};text-align:${f.align};` +
        `${f.italic ? "font-style:italic;" : ""}${f.underline ? "text-decoration:underline;" : ""}}`,
    );
  }
  for (const t of ["section", "synopsis", "note", "boneyard"]) css.push(`.el[data-type="${t}"]{margin-left:0;width:60ch;margin-top:var(--lh)}`);
  // Dual dialogue: two columns side by side, as printed.
  css.push(`.dual-col{width:${dual.columnWidth}ch}.dual-col+.dual-col{margin-left:${dual.rightColumn - dual.columnWidth}ch}`);
  for (const t of ["character", "parenthetical", "dialogue"] as const) {
    css.push(`.dual-col .el[data-type="${t}"]{margin-left:${dual[t].indent}ch;width:${dual[t].width}ch}`);
  }
  const style = document.createElement("style");
  style.textContent = css.join("\n");
  document.head.append(style);
}

// ───────────────────────── sidebar & status ─────────────────────────

function currentScene(id: string | undefined): string | undefined {
  if (!id || !state) return undefined;
  const at = order.get(id) ?? 0;
  let found: string | undefined;
  for (const s of state.scenes) if ((order.get(s.id) ?? Infinity) <= at) found = s.id;
  return found;
}

function currentPage(id: string | undefined): number {
  if (!id || !state) return 1;
  const at = order.get(id) ?? 0;
  let page = 1;
  for (const br of state.breaks) if ((order.get(br.id) ?? Infinity) <= at) page = br.page;
  return page;
}

/** A navigator row: number, title, meta and an optional second line. */
function row(num: string, title: string, meta: string, sub?: string): HTMLDivElement {
  const r = document.createElement("div");
  r.className = "row";
  for (const cls of ["num", "title", "meta", "sub"]) {
    const span = document.createElement("span");
    span.className = cls;
    r.append(span);
  }
  return fillRow(r, num, title, meta, sub);
}

function fillRow(r: HTMLDivElement, num: string, title: string, meta: string, sub?: string): HTMLDivElement {
  const [n, t, m, s] = r.children as unknown as HTMLElement[];
  if (n.textContent !== num) n.textContent = num;
  if (t.textContent !== title) t.textContent = title;
  if (m.textContent !== meta) m.textContent = meta;
  if (s.textContent !== (sub ?? "")) s.textContent = sub ?? "";
  s.hidden = !sub;
  return r;
}

/**
 * Keep a list's rows in step with the data, reusing row elements. State
 * arrives with every keystroke and every edit Claude makes, and rebuilding
 * the rows would swallow a click that lands mid-rebuild.
 */
function syncRows<T>(list: HTMLElement, items: T[], fill: (r: HTMLDivElement, item: T) => void, make: () => HTMLDivElement) {
  const rows = [...list.children].filter((c): c is HTMLDivElement => c instanceof HTMLDivElement && c.classList.contains("row"));
  items.forEach((item, i) => {
    let r = rows[i];
    if (!r) list.append((r = make()));
    fill(r, item);
  });
  for (const r of rows.slice(items.length)) r.remove();
}

function sceneRow(): HTMLDivElement {
  const r = row("", "", "");
  r.onclick = () => {
    const id = r.dataset.id!;
    if (dragJustEnded || !blocks.has(id)) return;
    blocks.get(id)!.scrollIntoView({ block: "start" });
    place(id, textOf(blocks.get(id)!).length, false);
  };
  r.onmousedown = (e) => {
    if (e.button === 0) sceneDrag = { id: r.dataset.id!, y: e.clientY, active: false };
  };
  return r;
}

function characterRow(): HTMLDivElement {
  const r = row("", "", "");
  r.title = "Jump to this character's next line";
  r.onclick = () => jumpToCharacter(r.dataset.name!);
  return r;
}

function renderSidebar() {
  if (!state) return;
  const cur = currentScene(caret()?.id);
  syncRows(
    $("tab-scenes"),
    state.scenes,
    (r, s) => {
      fillRow(r, s.number, s.heading || "(untitled scene)", `p.${s.page} · ${s.length}`, s.synopsis);
      r.dataset.id = s.id;
      r.classList.toggle("current", s.id === cur);
    },
    sceneRow,
  );
  syncRows(
    $("tab-characters"),
    state.characters,
    (r, c) => {
      fillRow(r, "", c.name, `${c.speeches} · ${c.words}w`);
      r.dataset.name = c.name;
    },
    characterRow,
  );

  const hist = $("tab-history");
  hist.textContent = "";
  const actions = document.createElement("div");
  actions.className = "history-actions";
  const undo = document.createElement("button");
  undo.textContent = "Undo";
  undo.onclick = () => doUndo();
  const redo = document.createElement("button");
  redo.textContent = "Redo";
  redo.onclick = () => doRedo();
  actions.append(undo, redo);
  hist.append(actions);
  for (const h of state.history) {
    const r = row("", h.label, new Date(h.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    const badge = document.createElement("span");
    badge.className = `badge ${h.source === "ai" ? "ai" : ""}`;
    badge.textContent = h.source === "ai" ? ai : h.source === "user" ? "You" : h.source;
    r.querySelector(".num")!.replaceWith(badge);
    hist.append(r);
  }
}

function renderStatus() {
  if (!state) return;
  const c = caret();
  const el = c ? byId.get(c.id) : undefined;
  $("file-name").textContent = state.name;
  $("file-state").textContent = state.autosaves ? "Saved automatically" : state.modified ? "Unsaved — File › Save" : state.format.toUpperCase();
  $("st-page").textContent = `Page ${currentPage(c?.id)} of ${state.pages}`;
  const sc = state.scenes.find((s) => s.id === currentScene(c?.id));
  $("st-scene").textContent = sc ? `Scene ${sc.number}` : "";
  $("st-words").textContent = `${state.words.toLocaleString()} words`;
  $("st-rev").textContent = state.settings.revision ? `Revision: ${state.settings.revision}` : "";
  if (state.settings.revision) $("st-rev").dataset.rev = state.settings.revision;
  else delete $("st-rev").dataset.rev;
  if (el && typeSelect.value !== el.type) typeSelect.value = el.type;
  document.body.classList.toggle("show-numbers", state.settings.sceneNumbers);
  root.classList.toggle("show-numbers", state.settings.sceneNumbers);
}

let toastTimer = 0;
function toast(text: string) {
  $("st-toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($("st-toast").textContent = ""), 6000);
}

function onState(s: State) {
  state = s;
  suggested.clear();
  for (const r of s.review) if (r.kind !== "delete") suggested.set(r.elementId, r);
  if (s.elements) {
    reconcile(s.elements);
    for (const [id, waiters] of blockWaiters) {
      if (!blocks.has(id)) continue;
      blockWaiters.delete(id);
      waiters.forEach((w) => w());
    }
  } else {
    // Typing updates don't resend elements; revision marks still change.
    for (const el of elements) el.revised = s.revised[el.id];
    refreshAttrs();
  }
  const change = s.change;
  if (change?.source === "ai" && change.ids.length) {
    for (const id of change.ids) {
      const b = blocks.get(id);
      if (!b) continue;
      b.classList.remove("flash");
      void b.offsetWidth;
      b.classList.add("flash");
    }
    toast(`${ai}: ${s.history[0]?.label ?? "edited the script"}`);
  }
  if ((change?.kind === "undo" || change?.kind === "redo") && change.ids.length) {
    const id = change.ids.find((x) => blocks.has(x));
    if (id) place(id, textOf(blocks.get(id)!).length);
  }
  if (change?.kind === "replace" && !caret() && elements.length) place(elements[0].id, 0, false);
  // Synchronous: offsetTop forces layout anyway, and rAF is throttled in background windows.
  drawOverlay();
  drawReview();
  renderNotes();
  renderSidebar();
  renderStatus();
}

// ───────────────────────── operations ─────────────────────────

// Structural edits (Enter, Tab, joins) round-trip to the main process before
// the caret moves. They run one at a time, and keystrokes typed meanwhile are
// queued so they land in the new element, not the old one.
let chain: Promise<void> = Promise.resolve();
let inFlight = 0;

/** Resolvers waiting for a state push that contains a given element. */
const blockWaiters = new Map<string, Array<() => void>>();

/**
 * The reply to an op can arrive before the state push that creates its new
 * element, so wait for the element before placing the caret in it.
 */
function whenBlock(id: string): Promise<void> {
  if (blocks.has(id)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    blockWaiters.set(id, [...(blockWaiters.get(id) ?? []), done]);
    setTimeout(done, 1000);
  });
}

function run(op: Record<string, unknown> | (() => Record<string, unknown> | null)): Promise<void> {
  hideAc();
  inFlight++;
  chain = chain
    .then(async () => {
      const o = typeof op === "function" ? op() : op;
      if (!o) return;
      const r = await api.op(o);
      if (!r?.caret) return;
      await whenBlock(r.caret.id);
      place(r.caret.id, r.caret.offset);
    })
    .catch((e) => toast(String(e?.message ?? e)))
    .finally(() => inFlight--);
  return chain;
}

/** Run a keyboard action after any queued structural edits. */
function later(fn: () => void) {
  chain = chain.then(fn).catch(() => {});
}

/** Send a block's text after local edits. A label makes it its own undo step. */
function sendText(b: HTMLDivElement, label?: string) {
  const id = b.dataset.id!;
  const runs = runsOf(b);
  const text = plainText(runs);
  b.classList.toggle("empty", !text);
  const el = byId.get(id);
  if (!el || runsEqual(el.runs ?? [], runs)) return;
  el.runs = runs;
  el.text = text;
  // Editing Claude's line accepts it (with your changes); the main process records that.
  if (suggested.delete(id)) {
    b.classList.remove("ai-touched");
    drawOverlay();
  }
  pending.set(id, (pending.get(id) ?? 0) + 1);
  api.op({ kind: "setText", id, runs, ...(label ? { label } : {}) }).finally(() => {
    const n = (pending.get(id) ?? 1) - 1;
    if (n <= 0) pending.delete(id);
    else pending.set(id, n);
  });
}

async function doUndo() {
  await api.undo();
}

async function doRedo() {
  await api.redo();
}

/** Insert text at the caret inside one element (Shift+Enter, queued typing). */
function insertInBlock(str: string, style?: Style) {
  const c = caret();
  if (!c) return;
  const t = textOf(c.block);
  setRuns(c.block, insertRuns(runsOf(c.block), c.offset, str, style));
  place(c.id, c.offset + str.length, false);
  sendText(c.block);
  maybeHeading(c.block, t);
}

// ───────────────────────── autocomplete ─────────────────────────

let acItems: string[] = [];
let acIndex = 0;
let acFor = "";

function hideAc() {
  ac.hidden = true;
  acItems = [];
  acFor = "";
}

async function updateAc(b: HTMLDivElement) {
  const el = byId.get(b.dataset.id!);
  if (!el || !["character", "scene_heading", "transition"].includes(el.type)) return hideAc();
  const c = caret();
  const text = textOf(b);
  if (!c || c.offset !== text.length) return hideAc();
  const items = await api.complete({ type: el.type, text, id: el.id });
  if (caret()?.id !== el.id || textOf(b) !== text) return;
  if (!items.length) return hideAc();
  acItems = items;
  acIndex = 0;
  acFor = el.id;
  drawAc(b);
}

function drawAc(b: HTMLDivElement) {
  ac.textContent = "";
  acItems.forEach((item, i) => {
    const d = document.createElement("div");
    d.textContent = item;
    if (i === acIndex) d.className = "sel";
    d.onmousedown = (e) => {
      e.preventDefault();
      acIndex = i;
      acceptAc();
    };
    ac.append(d);
  });
  const sel = getSelection();
  const rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : b.getBoundingClientRect();
  const r = rect.width || rect.height ? rect : b.getBoundingClientRect();
  ac.style.left = `${r.left}px`;
  ac.style.top = `${r.bottom + 4}px`;
  ac.hidden = false;
}

function acceptAc() {
  const b = blocks.get(acFor);
  const item = acItems[acIndex];
  hideAc();
  if (!b || !item) return;
  setText(b, item);
  place(b.dataset.id!, item.length, false);
  sendText(b);
}

// ───────────────────────── input handling ─────────────────────────

root.addEventListener("keydown", (e) => {
  // Chromium takes these as its own editing commands in the script and never
  // passes them to the menu, so they're handled here (preventing the default
  // also stops the menu from running them a second time).
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if ((k === "b" || k === "i" || k === "u") && !e.shiftKey) {
      e.preventDefault();
      emphasis(k);
      return;
    }
    if (k === "z" || k === "y") {
      e.preventDefault();
      if (k === "z" && !e.shiftKey) doUndo();
      else doRedo();
      return;
    }
  }
  if (!ac.hidden) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      acIndex = (acIndex + (e.key === "ArrowDown" ? 1 : acItems.length - 1)) % acItems.length;
      drawAc(blocks.get(acFor)!);
      return;
    }
    if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      acceptAc();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hideAc();
      return;
    }
  }

  if (!caret()) return;
  const deleteSel = () => {
    const sp = span();
    return sp ? { kind: "deleteSpan", fromId: sp.from.id, fromOffset: sp.from.offset, toId: sp.to.id, toOffset: sp.to.offset } : null;
  };

  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (e.shiftKey) return later(() => insertInBlock("\n"));
    run(deleteSel);
    run(() => {
      const k = caret();
      return k ? { kind: "enter", id: k.id, offset: k.offset } : null;
    });
    return;
  }

  if (e.key === "Tab") {
    e.preventDefault();
    const shift = e.shiftKey;
    run(() => {
      const k = caret();
      return k ? { kind: "tab", id: k.id, offset: k.offset, shift } : null;
    });
    return;
  }

  if (e.key === "Backspace" || e.key === "Delete") {
    const sp = span();
    const c = caret()!;
    const atEdge = e.key === "Backspace" ? c.offset === 0 : c.offset === textOf(c.block).length;
    if (!inFlight && !sp?.multi && (sp || !atEdge)) return; // ordinary in-element delete: let the browser do it
    e.preventDefault();
    if (sp) {
      run(deleteSel);
      return;
    }
    const backward = e.key === "Backspace";
    run(() => {
      const k = caret();
      if (!k) return null;
      const len = textOf(k.block).length;
      if (backward && k.offset === 0) return { kind: "merge", id: k.id };
      if (!backward && k.offset === len) return { kind: "mergeNext", id: k.id };
      const at = backward ? k.offset - 1 : k.offset;
      setRuns(k.block, deleteRuns(runsOf(k.block), at, at + 1));
      place(k.id, at, false);
      sendText(k.block);
      return null;
    });
  }
});

root.addEventListener("beforeinput", (e) => {
  const t = e.inputType;
  if (t === "historyUndo" || t === "historyRedo" || t.startsWith("format") || t === "insertParagraph" || t === "insertLineBreak") {
    e.preventDefault();
    return;
  }
  const sp = span();
  if (sp?.multi && (t.startsWith("insert") || t.startsWith("delete"))) {
    e.preventDefault();
    run({ kind: "deleteSpan", fromId: sp.from.id, fromOffset: sp.from.offset, toId: sp.to.id, toOffset: sp.to.offset, insert: e.data ?? "" });
    return;
  }
  // Ctrl+B/I/U with no selection styles the next thing typed at that spot.
  const c = caret();
  if (typingStyle && t === "insertText" && e.data && !sp && c && c.id === typingStyle.id && c.offset === typingStyle.offset) {
    e.preventDefault();
    const { style } = typingStyle;
    const data = e.data;
    typingStyle = null;
    later(() => insertInBlock(data, style));
    return;
  }
  // Typing while Enter/Tab is still in flight: hold it for the new element.
  if (inFlight && (t === "insertText" || t === "insertReplacementText") && e.data) {
    e.preventDefault();
    const data = e.data;
    later(() => {
      insertInBlock(data);
      const k = caret();
      if (k) updateAc(k.block);
    });
  }
});

root.addEventListener("input", () => {
  const c = caret();
  if (!c) return;
  const b = c.block;
  // Keep each element to text and style spans; browsers sometimes inject markup.
  if (!isClean(b)) {
    const off = c.offset;
    setRuns(b, runsOf(b));
    place(c.id, off, false);
  }
  const before = byId.get(c.id)?.text ?? "";
  sendText(b);
  if (maybeHeading(b, before)) return;
  updateAc(b);
});

/** Copied text keeps its emphasis as Fountain markup, for pasting back in. */
const FOUNTAIN_MIME = "application/x-scriptwright-fountain";

function copySelection(e: ClipboardEvent): boolean {
  const sp = span();
  if (!sp || sp.multi || !e.clipboardData) return false;
  const runs = sliceRuns(runsOf(blocks.get(sp.from.id)!), sp.from.offset, sp.to.offset);
  e.clipboardData.setData("text/plain", plainText(runs));
  e.clipboardData.setData(FOUNTAIN_MIME, fromRuns(runs));
  e.preventDefault();
  return true;
}

root.addEventListener("copy", (e) => copySelection(e));

root.addEventListener("paste", (e) => {
  e.preventDefault();
  const markup = e.clipboardData?.getData(FOUNTAIN_MIME) ?? "";
  const text = markup || (e.clipboardData?.getData("text/plain") ?? "");
  if (!text) return;
  const sp = span();
  const go = (id: string, offset: number) => run({ kind: "paste", id, offset, text, markup: !!markup });
  if (sp) {
    api.op({ kind: "deleteSpan", fromId: sp.from.id, fromOffset: sp.from.offset, toId: sp.to.id, toOffset: sp.to.offset }).then((r) => r.caret && go(r.caret.id, r.caret.offset));
    return;
  }
  const c = caret();
  if (c) go(c.id, c.offset);
});

root.addEventListener("cut", (e) => {
  const sp = span();
  if (sp && !sp.multi && copySelection(e)) {
    const b = blocks.get(sp.from.id)!;
    setRuns(b, deleteRuns(runsOf(b), sp.from.offset, sp.to.offset));
    place(sp.from.id, sp.from.offset, false);
    sendText(b, "Cut");
    return;
  }
  if (!sp?.multi) return;
  e.preventDefault();
  e.clipboardData?.setData("text/plain", getSelection()?.toString() ?? "");
  run({ kind: "deleteSpan", fromId: sp.from.id, fromOffset: sp.from.offset, toId: sp.to.id, toOffset: sp.to.offset });
});

root.addEventListener("drop", (e) => e.preventDefault());

let ctxTimer = 0;
document.addEventListener("selectionchange", () => {
  const c = caret();
  if (c) lastCaret = { id: c.id, offset: c.offset };
  if (typingStyle && (c?.id !== typingStyle.id || c.offset !== typingStyle.offset)) typingStyle = null;
  if (acFor && c?.id !== acFor) hideAc();
  renderStatus();
  clearTimeout(ctxTimer);
  ctxTimer = window.setTimeout(() => {
    const k = caret();
    api.context({ elementId: k?.id, offset: k?.offset, selection: getSelection()?.toString() || undefined });
    syncCard();
    const cur = currentScene(k?.id);
    document.querySelectorAll("#tab-scenes .row").forEach((r) => r.classList.toggle("current", (r as HTMLElement).dataset.id === cur));
  }, 150);
});

typeSelect.addEventListener("change", () => {
  const c = caret() ?? lastCaret;
  if (!c || !blocks.has(c.id)) return;
  place(c.id, c.offset, false);
  run({ kind: "setType", id: c.id, type: typeSelect.value });
});

// Sidebar and toolbar clicks must not take the text selection away from the script.
for (const id of ["sidebar", "toolbar", "status"]) {
  $(id).addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest("select, input, textarea")) e.preventDefault();
  });
}

$("desk").addEventListener("mousedown", (e) => {
  if (e.target === desk || (e.target as HTMLElement).classList.contains("page")) {
    e.preventDefault();
    const last = elements[elements.length - 1];
    if (last) place(last.id, last.text.length);
  }
});

// ───────────────────────── menu commands ─────────────────────────

api.on("state", onState);
api.on("undo", doUndo);
api.on("redo", doRedo);
api.on("set-type", (type: ElementType) => {
  const c = caret();
  if (c) run({ kind: "setType", id: c.id, type });
});
api.on("toggle-dual", () => {
  const c = caret();
  if (c) run({ kind: "toggleDual", id: c.id });
});
/** Style for the next typed text, set by Ctrl+B/I/U without a selection. */
let typingStyle: (Caret & { style: Style }) | null = null;

api.on("emphasis", (key: StyleKey) => emphasis(key));

function emphasis(key: StyleKey) {
  const sp = span();
  if (!sp) {
    const c = caret();
    if (!c) return;
    const base = typingStyle?.id === c.id && typingStyle.offset === c.offset ? typingStyle.style : styleAt(runsOf(c.block), c.offset);
    typingStyle = { id: c.id, offset: c.offset, style: { ...base, [key]: !base[key] } };
    return;
  }
  // Format the selection here at once so it stays selected; the main process
  // applies the same change as one undo step.
  const from = order.get(sp.from.id)!;
  const to = order.get(sp.to.id)!;
  const ranges = elements.slice(from, to + 1).map((el) => {
    const b = blocks.get(el.id)!;
    return { el, b, runs: runsOf(b), start: el.id === sp.from.id ? sp.from.offset : 0, end: el.id === sp.to.id ? sp.to.offset : Infinity };
  });
  const parts = ranges.flatMap((r) => sliceRuns(r.runs, r.start, r.end));
  const on = !(parts.length && parts.every((r) => r[key]));
  for (const r of ranges) {
    const runs = setStyle(r.runs, r.start, r.end, key, on);
    setRuns(r.b, runs);
    r.el.runs = runs;
    r.el.text = plainText(runs);
  }
  select(sp.from, sp.to);
  run({ kind: "emphasis", from: sp.from, to: sp.to, style: key, on });
}
api.on("toggle-sidebar", () => $("body").classList.toggle("no-sidebar"));
api.on("reveal", (id: string) => {
  const b = blocks.get(id);
  if (!b) return;
  b.scrollIntoView({ block: "center" });
  const r = document.createRange();
  r.selectNodeContents(b);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  b.classList.remove("flash");
  void b.offsetWidth;
  b.classList.add("flash");
});
api.on("live", (l: { url: string; clients: number }) => renderLive(l));
api.on("toast", (t: string) => toast(t));
api.on("select-all", () => {
  const r = document.createRange();
  r.selectNodeContents(root);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  root.focus({ preventScroll: true });
});
api.on("next-change", () => nextChange());
api.on("review-current", (how: "accept" | "reject") => {
  const ids = cardFor ?? (suggested.get(caret()?.id ?? "") ? [suggested.get(caret()!.id)!.id] : null);
  if (ids) decide(how, ids);
  else toast(`Put the cursor in one of ${ai}'s changes`);
});

// ───────────────────────── notes ─────────────────────────

interface ScriptNote {
  id: string;
  text: string;
  /** Inline notes: which [[note]] in the line, and where it starts. Note elements: -1. */
  nth: number;
  offset: number;
}

const INLINE_NOTE = /\[\[([\s\S]*?)\]\]/g;

/** Note elements and [[inline notes]], in script order. */
function scriptNotes(): ScriptNote[] {
  const out: ScriptNote[] = [];
  for (const el of elements) {
    if (el.type === "note") out.push({ id: el.id, text: el.text, nth: -1, offset: 0 });
    else if (el.text.includes("[[")) [...el.text.matchAll(INLINE_NOTE)].forEach((m, k) => out.push({ id: el.id, text: m[1], nth: k, offset: m.index! }));
  }
  return out;
}

function noteRow(): HTMLDivElement {
  const r = row("", "", "");
  const done = document.createElement("button");
  done.className = "resolve";
  done.textContent = "✓";
  done.title = "Resolve (remove the note)";
  done.onclick = (e) => {
    e.stopPropagation();
    run({ kind: "removeNote", id: r.dataset.id!, nth: Number(r.dataset.nth) });
  };
  r.append(done);
  r.onclick = () => {
    const b = blocks.get(r.dataset.id!);
    if (!b) return;
    b.scrollIntoView({ block: "center" });
    place(r.dataset.id!, Number(r.dataset.offset), false);
  };
  return r;
}

function renderNotes() {
  const tab = $("tab-notes");
  const notes = scriptNotes();
  $("notes-count").textContent = notes.length ? String(notes.length) : "";
  if (!tab.querySelector(".notes-actions")) {
    const bar = document.createElement("div");
    bar.className = "notes-actions review-actions";
    const add = document.createElement("button");
    add.textContent = "+ Add note";
    add.title = "Insert a note after the current line (Ctrl+Shift+M)";
    add.onclick = insertNote;
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "Notes stay in the script but never print. Type [[like this]] inside any line, or add a note line.";
    bar.append(add);
    tab.append(bar, empty);
  }
  (tab.querySelector(".empty-note") as HTMLElement).hidden = notes.length > 0;
  syncRows(
    tab,
    notes,
    (r, n) => {
      const scene = state?.scenes.find((s) => s.id === currentScene(n.id));
      fillRow(r, scene?.number ?? "", n.text.trim() || "(empty note)", `p.${currentPage(n.id)}`);
      r.dataset.id = n.id;
      r.dataset.nth = String(n.nth);
      r.dataset.offset = String(n.offset);
    },
    noteRow,
  );
  // Inline notes are marked in the text the way note lines are.
  const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  if (highlights && "Highlight" in window) {
    const ranges: Range[] = [];
    for (const n of notes) {
      const b = blocks.get(n.id);
      if (n.nth < 0 || !b) continue;
      const range = document.createRange();
      range.setStart(...pointIn(b, n.offset));
      range.setEnd(...pointIn(b, n.offset + n.text.length + 4));
      ranges.push(range);
    }
    highlights.set("script-note", new (window as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight(...ranges));
  }
}

/** A new note line after the cursor's line. */
function insertNote() {
  const c = caret() ?? lastCaret;
  const afterId = c && blocks.has(c.id) ? c.id : elements[elements.length - 1]?.id;
  run({ kind: "insert", ...(afterId ? { afterId } : {}), type: "note" });
}

api.on("insert-note", insertNote);

// ───────────────────────── reordering scenes ─────────────────────────

// Drag a scene in the navigator to move it. Done by hand rather than with
// HTML drag and drop, so the script keeps its selection.
let sceneDrag: { id: string; y: number; active: boolean } | null = null;
let dragJustEnded = false;

/** Where a drop at y lands: before a row, or after the last one. */
function sceneSlot(y: number): { index: number; row: HTMLElement; before: boolean } | null {
  const rows = [...document.querySelectorAll<HTMLElement>("#tab-scenes .row")];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) return { index: i, row: rows[i], before: true };
  }
  return rows.length ? { index: rows.length, row: rows[rows.length - 1], before: false } : null;
}

function clearDropMarks() {
  document.querySelectorAll("#tab-scenes .drop-before, #tab-scenes .drop-after, #tab-scenes .dragging").forEach((r) => r.classList.remove("drop-before", "drop-after", "dragging"));
}

document.addEventListener("mousemove", (e) => {
  if (!sceneDrag) return;
  if (!sceneDrag.active && Math.abs(e.clientY - sceneDrag.y) < 5) return;
  sceneDrag.active = true;
  document.body.classList.add("dragging-scene");
  clearDropMarks();
  document.querySelector(`#tab-scenes .row[data-id="${sceneDrag.id}"]`)?.classList.add("dragging");
  const slot = sceneSlot(e.clientY);
  slot?.row.classList.add(slot.before ? "drop-before" : "drop-after");
});

document.addEventListener("mouseup", (e) => {
  const d = sceneDrag;
  sceneDrag = null;
  if (!d?.active) return;
  document.body.classList.remove("dragging-scene");
  clearDropMarks();
  dragJustEnded = true;
  setTimeout(() => (dragJustEnded = false), 0);
  const slot = sceneSlot(e.clientY);
  const ids = state?.scenes.map((s) => s.id) ?? [];
  const from = ids.indexOf(d.id);
  if (!slot || from < 0 || slot.index === from || slot.index === from + 1) return;
  run(slot.index < ids.length ? { kind: "moveScene", scene: d.id, before: ids[slot.index] } : { kind: "moveScene", scene: d.id, after: ids[ids.length - 1] });
});

// ───────────────────────── review of Claude's edits ─────────────────────────

const reviewLayer = $("review-layer");
const card = $("review-card");
/** Suggestion ids the review card is showing. */
let cardFor: number[] | null = null;

const reviewItems = () => state?.review ?? [];

/** Where a deleted line was: the block it followed (through other deleted lines), or null for the top. */
function ghostAnchor(item: ReviewItem): string | null {
  const deleted = new Map(reviewItems().filter((r) => r.kind === "delete").map((r) => [r.elementId, r]));
  let prev = item.prevId ?? null;
  const seen = new Set<string>();
  while (prev && !blocks.has(prev) && deleted.has(prev) && !seen.has(prev)) {
    seen.add(prev);
    prev = deleted.get(prev)!.prevId ?? null;
  }
  return prev && blocks.has(prev) ? prev : null;
}

/** Lines Claude deleted, grouped by where they were. */
function ghosts(): Array<{ anchor: string | null; items: ReviewItem[] }> {
  const groups = new Map<string, { anchor: string | null; items: ReviewItem[] }>();
  for (const r of reviewItems()) {
    if (r.kind !== "delete") continue;
    const anchor = ghostAnchor(r);
    const g = groups.get(anchor ?? "") ?? { anchor, items: [] };
    g.items.push(r);
    groups.set(anchor ?? "", g);
  }
  return [...groups.values()];
}

/** Position in the script, for ordering and "next change". */
function itemPos(r: ReviewItem): number {
  if (r.kind !== "delete") return order.get(r.elementId) ?? Infinity;
  const a = ghostAnchor(r);
  return (a ? order.get(a)! : -1) + 0.5;
}

const ghostTop = (anchor: string | null) => {
  const b = anchor ? blocks.get(anchor) : null;
  return root.offsetTop + (b ? b.offsetTop + b.offsetHeight + 2 : 0);
};

/** Removed-line markers, inline highlights of Claude's words, the card and the Review tab. */
function drawReview() {
  reviewLayer.textContent = "";
  for (const g of ghosts()) {
    const mark = document.createElement("div");
    mark.className = "ai-ghost";
    mark.style.top = `${ghostTop(g.anchor)}px`;
    const pill = document.createElement("button");
    const first = g.items[0].diff[0]?.text ?? "";
    pill.textContent = g.items.length === 1 ? `${ai} removed: ${first.length > 40 ? first.slice(0, 40) + "…" : first}` : `${ai} removed ${g.items.length} lines`;
    pill.onmousedown = (e) => {
      e.preventDefault();
      showCard(g.items.map((i) => i.id));
    };
    mark.append(pill);
    reviewLayer.append(mark);
  }
  const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  if (highlights && "Highlight" in window) {
    const ranges: Range[] = [];
    for (const r of reviewItems()) {
      const b = blocks.get(r.elementId);
      if (r.kind !== "update" || !b) continue;
      let off = 0;
      for (const p of r.diff) {
        if (p.op === "-") continue;
        if (p.op === "+" && p.text.trim()) {
          const range = document.createRange();
          range.setStart(...pointIn(b, off));
          range.setEnd(...pointIn(b, off + p.text.length));
          ranges.push(range);
        }
        off += p.text.length;
      }
    }
    highlights.set("claude-ins", new (window as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight(...ranges));
  }
  renderReviewTab();
  if (cardFor) {
    const still = cardFor.filter((id) => reviewItems().some((r) => r.id === id));
    if (still.length) showCard(still);
    else hideCard();
  }
}

const TYPE_NAMES: Record<string, string> = { scene_heading: "Scene Heading", parenthetical: "Parenthetical", act_break: "Act Break", page_break: "Page Break" };
const typeName = (t: string) => TYPE_NAMES[t] ?? t[0].toUpperCase() + t.slice(1);

/** Claude's change as struck-out and added words. */
function diffView(r: ReviewItem, compact = false): HTMLElement {
  const d = document.createElement("div");
  d.className = "diff";
  if (r.kind !== "update") {
    const tag = document.createElement("span");
    tag.className = "what";
    tag.textContent = r.kind === "insert" ? `Added ${typeName(byId.get(r.elementId)?.type ?? "line").toLowerCase()}: ` : "Removed: ";
    d.append(tag);
  } else if (r.typeBefore) {
    const tag = document.createElement("span");
    tag.className = "what";
    tag.textContent = `${typeName(r.typeBefore)} → ${typeName(byId.get(r.elementId)?.type ?? "")}. `;
    d.append(tag);
  }
  for (const p of r.diff) {
    const s = document.createElement(p.op === "+" ? "ins" : p.op === "-" ? "del" : "span");
    const keep = compact ? 12 : 30;
    s.textContent = p.op === "=" && p.text.length > keep * 2 + 3 ? `${p.text.slice(0, keep)}…${p.text.slice(-keep)}` : p.text;
    d.append(s);
  }
  return d;
}

function showCard(ids: number[]) {
  const items = reviewItems().filter((r) => ids.includes(r.id));
  if (!items.length) return hideCard();
  const same = cardFor && cardFor.join() === ids.join() && !card.hidden;
  cardFor = ids;
  const first = items[0];
  const block = first.kind === "delete" ? null : blocks.get(first.elementId);
  card.style.top = `${block ? root.offsetTop + block.offsetTop + block.offsetHeight + 6 : ghostTop(ghostAnchor(first)) + 14}px`;
  if (same) return; // keep a reason the writer is typing
  card.textContent = "";
  const head = document.createElement("div");
  head.className = "card-head";
  head.textContent = `${ai} · ${first.label}`;
  card.append(head);
  for (const r of items) card.append(diffView(r));
  const reason = document.createElement("input");
  reason.id = "review-reason";
  reason.placeholder = `Why? (optional, ${ai} sees this if you reject)`;
  reason.onkeydown = (e) => {
    if (e.key === "Enter") decide("reject", ids);
    if (e.key === "Escape") hideCard();
  };
  const actions = document.createElement("div");
  actions.className = "card-actions";
  const accept = document.createElement("button");
  accept.className = "primary";
  accept.textContent = "Accept";
  accept.title = "Accept (Ctrl+Shift+Y)";
  accept.onclick = () => decide("accept", ids);
  const reject = document.createElement("button");
  reject.textContent = "Reject";
  reject.title = "Reject (Ctrl+Shift+N)";
  reject.onclick = () => decide("reject", ids);
  actions.append(reason, accept, reject);
  card.append(actions);
  card.hidden = false;
}

function hideCard() {
  card.hidden = true;
  cardFor = null;
}

async function decide(how: "accept" | "reject", ids: number[]) {
  const reason = how === "reject" ? ($<HTMLInputElement>("review-reason")?.value ?? "") : undefined;
  const c = caret() ?? lastCaret;
  hideCard();
  await api.review({ do: how, ids, reason });
  if (c && blocks.has(c.id)) place(c.id, Math.min(c.offset, textOf(blocks.get(c.id)!).length), false);
}

function goToChange(r: ReviewItem) {
  if (r.kind === "delete") {
    const a = ghostAnchor(r);
    (a ? blocks.get(a) : root.firstElementChild)?.scrollIntoView({ block: "center" });
    if (a) place(a, textOf(blocks.get(a)!).length, false);
    showCard(ghosts().find((g) => g.items.includes(r))!.items.map((i) => i.id));
    return;
  }
  const b = blocks.get(r.elementId);
  if (!b) return;
  b.scrollIntoView({ block: "center" });
  place(r.elementId, 0, false);
  showCard([r.id]);
}

/** F8: the next change after the cursor, wrapping around. */
function nextChange() {
  const items = [...reviewItems()].sort((a, b) => itemPos(a) - itemPos(b));
  if (!items.length) return toast(`No changes from ${ai} to review`);
  const at = order.get(caret()?.id ?? "") ?? -1;
  const current = cardFor?.[0];
  const next = items.find((r) => itemPos(r) > at && r.id !== current && !(r.kind !== "delete" && r.elementId === caret()?.id)) ?? items[0];
  goToChange(next);
}

/** The card follows the cursor into and out of Claude's lines. */
function syncCard() {
  const k = caret();
  const r = k ? suggested.get(k.id) : undefined;
  if (r) showCard([r.id]);
  else if (cardFor && document.activeElement?.id !== "review-reason") {
    const showingGhost = reviewItems().some((x) => cardFor!.includes(x.id) && x.kind === "delete");
    if (!showingGhost) hideCard();
  }
}

card.addEventListener("mousedown", (e) => {
  if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
});

function renderReviewTab() {
  const tab = $("tab-review");
  const items = [...reviewItems()].sort((a, b) => itemPos(a) - itemPos(b));
  $("review-count").textContent = items.length ? String(items.length) : "";
  tab.textContent = "";
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "empty-note";
    p.textContent = `${ai}'s edits show up here for you to accept or reject. ${ai} sees your decisions and reasons.`;
    tab.append(p);
    return;
  }
  const bar = document.createElement("div");
  bar.className = "review-actions";
  const all = (how: "accept" | "reject", label: string) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => api.review({ do: how });
    return b;
  };
  bar.append(all("accept", `Accept all ${items.length}`), all("reject", "Reject all"));
  tab.append(bar);
  for (const r of items) {
    const rowEl = document.createElement("div");
    rowEl.className = "review-row";
    rowEl.dataset.id = String(r.id);
    const label = document.createElement("div");
    label.className = "title";
    label.textContent = r.label;
    const buttons = document.createElement("span");
    buttons.className = "row-buttons";
    for (const [how, sym, tip] of [["accept", "✓", "Accept"], ["reject", "✕", "Reject"]] as const) {
      const b = document.createElement("button");
      b.textContent = sym;
      b.title = tip;
      b.onclick = (e) => {
        e.stopPropagation();
        api.review({ do: how, ids: [r.id] });
      };
      buttons.append(b);
    }
    label.append(buttons);
    rowEl.append(label, diffView(r, true));
    rowEl.onclick = () => goToChange(r);
    tab.append(rowEl);
  }
}

/** Next cue for a character after the caret, wrapping around. */
function jumpToCharacter(name: string) {
  const speaker = (t: string) => t.replace(/\(.*?\)/g, "").replace(/\^$/, "").trim().toUpperCase();
  const cues = elements.filter((e) => e.type === "character" && speaker(e.text) === name);
  if (!cues.length) return;
  const at = order.get(caret()?.id ?? "") ?? -1;
  const next = cues.find((e) => order.get(e.id)! > at) ?? cues[0];
  place(next.id, next.text.length, false);
  blocks.get(next.id)?.scrollIntoView({ block: "center" });
}

// Title page
const titleDialog = $<HTMLDialogElement>("title-dialog");
const titleForm = $<HTMLFormElement>("title-form");
let titleExtra: Array<{ key: string; value: string }> = [];
api.on("title-page", async () => {
  const entries = await api.title();
  const fields = [...titleForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")];
  const names = new Set(fields.map((f) => f.name.toLowerCase()));
  const value = (key: string) => entries.find((e) => e.key.toLowerCase() === key.toLowerCase() || (key === "Author" && e.key.toLowerCase() === "authors"))?.value ?? "";
  for (const f of fields) f.value = value(f.name);
  titleExtra = entries.filter((e) => !names.has(e.key.toLowerCase()) && e.key.toLowerCase() !== "authors");
  titleDialog.showModal();
  fields[0].focus();
});
titleDialog.addEventListener("close", async () => {
  if (titleDialog.returnValue !== "save") return root.focus();
  const fields = [...titleForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")];
  const entries = fields.map((f) => ({ key: f.name, value: f.value.trim() })).filter((e) => e.value);
  await api.title([...entries, ...titleExtra]);
  toast("Title page saved");
  root.focus();
});

/** AI apps connected to the live MCP server (besides Ask), shown on the AI button's tooltip. */
let liveClients = 0;
function renderLive(l: { url: string; clients: number }) {
  liveClients = l.clients;
  if (aiState) renderAi(aiState);
}
$("live").addEventListener("click", () => openAiDialog());

// A newer build is ready: offer it in the toolbar.
api.on("update", (u: { version: string } | null) => {
  const btn = $<HTMLButtonElement>("update");
  btn.hidden = !u;
  if (u) btn.textContent = `Update to ${u.version}`;
});
$("update").addEventListener("click", () => {
  toast("Installing the update; Scriptwright will restart");
  api.command("install-update");
});

function showTab(name: string) {
  document.querySelectorAll(".tabs button, .tab").forEach((x) => x.classList.remove("active"));
  document.querySelector(`.tabs button[data-tab="${name}"]`)?.classList.add("active");
  $(`tab-${name}`).classList.add("active");
  document.body.classList.remove("no-sidebar");
}
document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((btn) => {
  btn.onclick = () => showTab(btn.dataset.tab!);
});

// ───────────────────────── drafts ─────────────────────────

interface Draft {
  id: string;
  name: string;
  time: string;
  by: "user" | "ai" | "auto";
  pages: number;
  words: number;
}

interface DraftComparison {
  draft: Draft;
  changes: Array<{ kind: "added" | "removed" | "changed"; type: string; typeBefore?: string; text: string; diff: Array<{ op: "=" | "+" | "-"; text: string }>; scene: string }>;
  titleChanged: boolean;
  added: number;
  removed: number;
  changed: number;
  pagesFrom: number;
  pagesTo: number;
}

let drafts: Draft[] = [];
const SAVED_BY = { user: "You", ai: "AI", auto: "Auto" };
const draftTime = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};

function draftRow(): HTMLDivElement {
  const r = row("", "", "");
  r.title = "Compare with the script now";
  r.onclick = () => openDraft(r.dataset.id!);
  return r;
}

function renderDrafts() {
  const tab = $("tab-drafts");
  if (!tab.querySelector(".draft-save")) {
    const form = document.createElement("form");
    form.className = "draft-save review-actions";
    const input = document.createElement("input");
    input.id = "draft-name";
    input.autocomplete = "off";
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Save draft";
    form.onsubmit = async (e) => {
      e.preventDefault();
      await api.drafts({ do: "save", name: input.value });
      input.value = "";
      root.focus();
    };
    input.onkeydown = (e) => {
      if (e.key === "Escape") root.focus();
      if (e.key === "Enter") {
        e.preventDefault();
        form.requestSubmit();
      }
    };
    form.append(input, save);
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "A draft is a copy of the script to compare with and go back to. Scriptwright also saves one before each of the AI's passes.";
    tab.append(form, empty);
  }
  $<HTMLInputElement>("draft-name").placeholder = `Draft ${drafts.filter((d) => d.by !== "auto").length + 1}`;
  (tab.querySelector(".empty-note") as HTMLElement).hidden = drafts.length > 0;
  syncRows(
    tab,
    drafts,
    (r, d) => {
      fillRow(r, SAVED_BY[d.by], d.name, `${d.pages} pp`, draftTime(d.time));
      r.dataset.id = d.id;
      (r.children[0] as HTMLElement).className = `num by-${d.by}`;
    },
    draftRow,
  );
}

api.on("drafts", (list: Draft[]) => {
  drafts = list;
  renderDrafts();
});
api.on("show-drafts", () => showTab("drafts"));
api.on("save-draft", () => {
  showTab("drafts");
  renderDrafts();
  $("draft-name").focus();
});

const draftDialog = $<HTMLDialogElement>("draft-dialog");
let shownDraft = "";

/** Compare a draft with the script now: what changed since, scene by scene. */
async function openDraft(id: string) {
  const c = (await api.drafts({ do: "compare", id })) as DraftComparison;
  shownDraft = id;
  $("draft-title").textContent = c.draft.name;
  const n = c.changes.length;
  const since = [`${c.changed} changed`, `${c.added} added`, `${c.removed} removed`].filter((x) => !x.startsWith("0 "));
  const who = { user: "you", ai: "the AI", auto: "Scriptwright" }[c.draft.by];
  $("draft-summary").textContent =
    `Saved ${draftTime(c.draft.time)} by ${who}. ` +
    (n || c.titleChanged
      ? `Since then: ${since.length ? `${since.join(", ")} line${n === 1 ? "" : "s"}` : "no line changes"}${c.titleChanged ? ", title page changed" : ""} · ${c.pagesFrom} → ${c.pagesTo} pages.`
      : "The script now is the same as this draft.");
  const list = $("draft-changes");
  list.textContent = "";
  let scene: string | null = null;
  for (const ch of c.changes.slice(0, 600)) {
    if (ch.scene !== scene) {
      scene = ch.scene;
      const h = document.createElement("h3");
      h.textContent = scene || "Before the first scene";
      list.append(h);
    }
    const d = document.createElement("div");
    d.className = `diff draft-change ${ch.kind}`;
    const tag = document.createElement("span");
    tag.className = "what";
    tag.textContent = ch.kind === "added" ? "Added: " : ch.kind === "removed" ? "Removed: " : ch.typeBefore ? `${typeName(ch.typeBefore)} → ${typeName(ch.type)}: ` : "";
    d.append(tag);
    for (const p of ch.diff) {
      const s = document.createElement(p.op === "+" ? "ins" : p.op === "-" ? "del" : "span");
      s.textContent = p.text;
      d.append(s);
    }
    list.append(d);
  }
  if (n > 600) {
    const more = document.createElement("p");
    more.className = "empty-note";
    more.textContent = `${n - 600} more changes not shown.`;
    list.append(more);
  }
  $<HTMLButtonElement>("draft-restore").disabled = !n && !c.titleChanged;
  if (!draftDialog.open) draftDialog.showModal();
}

$("draft-close").onclick = () => draftDialog.close();
$("draft-restore").onclick = async () => {
  draftDialog.close();
  await api.drafts({ do: "restore", id: shownDraft });
  root.focus();
};
$("draft-delete").onclick = async () => {
  if (await api.drafts({ do: "delete", id: shownDraft })) draftDialog.close();
};

// ───────────────────────── asking the AI ─────────────────────────

const askBox = $("ask-box");
const askInput = $<HTMLInputElement>("ask-input");
let askIds: string[] = [];

/** Ctrl+K: ask the AI to do something with the selected lines (or the cursor's line). */
function openAsk() {
  const sel = span();
  const c = caret() ?? lastCaret;
  if (sel) {
    const [a, b] = [order.get(sel.from.id)!, order.get(sel.to.id)!];
    askIds = elements.slice(a, b + 1).map((e) => e.id);
  } else if (c && blocks.has(c.id)) askIds = [c.id];
  else return toast(`Put the cursor in a line, or select lines, to ask ${ai} about them`);
  $("ask-head").textContent = askIds.length === 1 ? `Ask ${ai} about this line` : `Ask ${ai} about these ${askIds.length} lines`;
  $<HTMLInputElement>("ask-input").placeholder = `What should ${ai} do? e.g. tighten this`;
  const last = blocks.get(askIds[askIds.length - 1])!;
  askBox.style.top = `${root.offsetTop + last.offsetTop + last.offsetHeight + 6}px`;
  hideCard();
  for (const id of askIds) blocks.get(id)?.classList.add("ask-target");
  askBox.hidden = false;
  askInput.value = "";
  askInput.focus();
}

function closeAsk() {
  askBox.hidden = true;
  document.querySelectorAll(".ask-target").forEach((x) => x.classList.remove("ask-target"));
}

function sendAsk(instruction: string) {
  if (!instruction.trim()) return askInput.focus();
  closeAsk();
  root.focus();
  api.ask({ instruction, ids: askIds });
}

askInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendAsk(askInput.value);
  if (e.key === "Escape") {
    closeAsk();
    root.focus();
  }
});
// Clicking the presets keeps focus in the box; clicking away closes it.
askBox.addEventListener("mousedown", (e) => {
  if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
});
askInput.addEventListener("blur", closeAsk);
askBox.querySelectorAll<HTMLButtonElement>("[data-ask]").forEach((b) => (b.onclick = () => sendAsk(b.dataset.ask!)));
$("ask-send").onclick = () => sendAsk(askInput.value);
api.on("ask-ai", openAsk);
// The toolbar button keeps the script's selection: pressing it doesn't take focus.
$("ask-btn").addEventListener("mousedown", (e) => e.preventDefault());
$("ask-btn").addEventListener("click", () => openAsk());

interface AskStatus {
  id: number;
  /** ChatGPT or Claude. */
  name: string;
  instruction: string;
  state: "running" | "done" | "failed" | "stopped";
  detail: string;
  ids: string[];
}

api.on("ask", (st: AskStatus) => {
  const running = st.state === "running";
  $("ask-status").hidden = !running;
  $("ask-text").textContent = `${st.name}: ${st.detail}`;
  $("ask-stop").title = `Stop ${st.name}`;
  $("ask-status").title = st.instruction;
  asking.clear();
  if (running) st.ids.forEach((id) => asking.add(id));
  for (const [id, b] of blocks) b.classList.toggle("asking", asking.has(id));
  const said = st.detail.length > 160 ? `${st.detail.slice(0, 157)}…` : st.detail;
  if (st.state === "done") toast(`${st.name}: ${said}${reviewItems().length ? " — review with F8" : ""}`);
  if (st.state === "failed") toast(`${st.name} couldn't finish: ${said}`);
  if (st.state === "stopped") toast(st.detail === "Stopped" ? `Stopped ${st.name}` : st.detail);
});
$("ask-stop").onclick = () => api.askStop();

// ───────────────────────── choosing and signing in to the AI ─────────────────────────

type ProviderId = "chatgpt" | "claude";
interface AiStatus {
  provider: ProviderId;
  name: string;
  firstRun: boolean;
  signingIn: ProviderId | null;
  signInUrl?: string;
  providers: Record<ProviderId, { name: string; app: string; installed: boolean; signedIn: boolean | null }>;
}

let aiState: AiStatus | null = null;
const aiDialog = $<HTMLDialogElement>("ai-dialog");

function renderAi(st: AiStatus) {
  aiState = st;
  ai = st.name;
  const me = st.providers[st.provider];
  $("ask-btn").textContent = `Ask ${st.name}`;
  const btn = $("live");
  btn.textContent = me.signedIn === false || !me.installed ? `Set up ${st.name}` : st.name;
  btn.classList.toggle("connected", !!me.signedIn && me.installed);
  btn.title = `${st.name}: ${me.signedIn ? "signed in" : me.installed ? "not signed in" : `needs ${me.app}`}${liveClients ? ` · ${liveClients} AI app(s) connected` : ""}. Click to choose or sign in.`;
  for (const card of aiDialog.querySelectorAll<HTMLElement>(".ai-choice")) {
    const id = card.dataset.provider as ProviderId;
    const p = st.providers[id];
    const chosen = st.provider === id;
    card.classList.toggle("chosen", chosen);
    const state = card.querySelector<HTMLElement>(".ai-state")!;
    state.textContent = !p.installed ? `Needs ${p.app}` : st.signingIn === id ? "Signing in…" : p.signedIn === null ? "Checking…" : p.signedIn ? "✓ Signed in" : "Not signed in";
    state.classList.toggle("ok", !!p.signedIn && p.installed);
    const use = card.querySelector<HTMLButtonElement>(".ai-use")!;
    use.textContent = chosen ? "In use" : `Use ${p.name}`;
    use.disabled = chosen || !p.installed;
    const signIn = card.querySelector<HTMLButtonElement>(".ai-signin")!;
    signIn.hidden = !p.installed || !!p.signedIn || st.signingIn === id;
    card.querySelector<HTMLElement>(".ai-get")!.hidden = p.installed;
  }
  $("ai-signing").hidden = !st.signingIn;
  $("ai-signing-name").textContent = st.signingIn ? st.providers[st.signingIn].name : "";
  $("ai-url").hidden = !st.signInUrl;
}

api.on("ai", renderAi);

/** The AI setup dialog; on first run it's the welcome. */
function openAiDialog(welcome = false, reason = "") {
  $("ai-title").textContent = welcome ? "Welcome to Scriptwright" : "Your AI co-writer";
  $("ai-reason").textContent = reason;
  $("ai-reason").hidden = !reason;
  if (aiState) renderAi(aiState);
  if (!aiDialog.open) aiDialog.showModal();
  api.ai({ do: "refresh" });
}

api.on("ai-setup", (p?: { reason?: string }) => openAiDialog(false, p?.reason ?? ""));
for (const card of aiDialog.querySelectorAll<HTMLElement>(".ai-choice")) {
  const id = card.dataset.provider as ProviderId;
  card.querySelector<HTMLButtonElement>(".ai-use")!.onclick = async () => {
    const st = (await api.ai({ do: "use", provider: id })) as AiStatus;
    // Choosing an AI you aren't signed in to starts signing in.
    if (st.providers[id].installed && st.providers[id].signedIn === false) api.ai({ do: "signin", provider: id });
  };
  card.querySelector<HTMLButtonElement>(".ai-signin")!.onclick = () => api.ai({ do: "signin", provider: id });
  card.querySelector<HTMLButtonElement>(".ai-locate")!.onclick = () => api.ai({ do: "locate", provider: id });
}
$("ai-url").onclick = (e) => {
  e.preventDefault();
  api.ai({ do: "open-url" });
};
$("ai-cancel").onclick = () => api.ai({ do: "cancel-signin" });
$("ai-connect").onclick = () => api.command("connect");
$("ai-close").onclick = () => aiDialog.close();
// Closing the welcome keeps the AI shown as chosen, so it doesn't ask again.
aiDialog.addEventListener("close", () => {
  if (aiState?.firstRun) api.ai({ do: "use", provider: aiState.provider });
  root.focus();
});

// Find
const findBox = $("find");
const findInput = $<HTMLInputElement>("find-input");
let findFrom = -1;
api.on("find", () => {
  findBox.hidden = false;
  findInput.focus();
  findInput.select();
});
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    findBox.hidden = true;
    document.querySelectorAll(".find-hit").forEach((x) => x.classList.remove("find-hit"));
    root.focus();
    return;
  }
  if (e.key !== "Enter") return;
  const q = findInput.value.toLowerCase();
  if (!q) return;
  const hits = elements.map((el, i) => ({ el, i })).filter(({ el }) => el.text.toLowerCase().includes(q));
  $("find-count").textContent = `${hits.length} found`;
  if (!hits.length) return;
  const next = hits.find((h) => h.i > findFrom) ?? hits[0];
  findFrom = next.i;
  document.querySelectorAll(".find-hit").forEach((x) => x.classList.remove("find-hit"));
  const b = blocks.get(next.el.id)!;
  b.classList.add("find-hit");
  b.scrollIntoView({ block: "center" });
});

window.addEventListener("resize", () => requestAnimationFrame(drawOverlay));

// ───────────────────────── boot ─────────────────────────

(async () => {
  applyFormats(await api.formats());
  const s = await api.state();
  if (s) onState(s);
  renderLive(await api.live());
  const st = (await api.ai({ do: "status" })) as AiStatus;
  renderAi(st);
  if (st.firstRun) openAiDialog(true);
  else api.ai({ do: "refresh" });
  drafts = (await api.drafts({ do: "list" })) ?? [];
  renderDrafts();
  if (elements.length) place(elements[elements.length - 1].id, elements[elements.length - 1].text.length);
})();

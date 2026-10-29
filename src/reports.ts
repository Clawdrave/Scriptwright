import { type Script, speakerName, stripInline } from "./model.js";
import type { Pagination } from "./paginate.js";

export interface SceneInfo {
  id: string;
  index: number;
  number: string;
  heading: string;
  location: string;
  time: string;
  interior: "INT" | "EXT" | "INT/EXT" | "";
  page: number;
  /** Length in eighths of a page, the production standard. */
  eighths: number;
  characters: string[];
  /** Element index range [start, end) covering the scene. */
  start: number;
  end: number;
  synopsis?: string;
}

export function parseHeading(heading: string): { interior: SceneInfo["interior"]; location: string; time: string } {
  const h = stripInline(heading).toUpperCase().trim();
  const m = /^(INT\.?\/EXT\.?|EXT\.?\/INT\.?|I\/E\.?|INT\.?|EXT\.?|EST\.?)\s*(.*)$/.exec(h);
  let interior: SceneInfo["interior"] = "";
  let rest = h;
  if (m) {
    const p = m[1].replace(/\./g, "");
    interior = p === "INT" ? "INT" : p === "EXT" || p === "EST" ? "EXT" : "INT/EXT";
    rest = m[2];
  }
  const parts = rest.split(/\s+[-–—]\s+/);
  const time = parts.length > 1 ? parts[parts.length - 1].trim() : "";
  const location = (parts.length > 1 ? parts.slice(0, -1).join(" - ") : rest).trim();
  return { interior, location, time };
}

export function formatEighths(eighths: number): string {
  const whole = Math.floor(eighths / 8);
  const rem = eighths % 8;
  if (!whole) return `${rem}/8`;
  return rem ? `${whole} ${rem}/8` : `${whole}`;
}

export function scenes(script: Script, pag: Pagination): SceneInfo[] {
  const els = script.elements;
  const out: SceneInfo[] = [];
  const starts: number[] = [];
  els.forEach((e, i) => e.type === "scene_heading" && starts.push(i));
  const rowsByScene = sceneRows(script, pag);
  starts.forEach((start, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : els.length;
    const el = els[start];
    const chars = new Set<string>();
    let synopsis: string | undefined;
    for (let i = start + 1; i < end; i++) {
      if (els[i].type === "character") chars.add(speakerName(els[i].text));
      if (els[i].type === "synopsis" && !synopsis) synopsis = els[i].text;
    }
    const rows = rowsByScene.get(el.id) ?? 0;
    out.push({
      id: el.id,
      index: start,
      number: pag.sceneNumbers.get(el.id) ?? String(k + 1),
      heading: stripInline(el.text),
      ...parseHeading(el.text),
      page: pag.elementPages.get(el.id)?.first ?? 0,
      eighths: Math.max(1, Math.round((rows / pag.geometry.linesPerPage) * 8)),
      characters: [...chars],
      start,
      end,
      synopsis,
    });
  });
  return out;
}

/** Rows each scene occupies across all pages, for eighths-of-a-page lengths. */
function sceneRows(script: Script, pag: Pagination): Map<string, number> {
  const sceneOf = new Map<string, string>();
  let current = "";
  for (const el of script.elements) {
    if (el.type === "scene_heading") current = el.id;
    if (current) sceneOf.set(el.id, current);
  }
  const rows = new Map<string, number>();
  for (const page of pag.pages) {
    let scene = "";
    let from = 0;
    const lines = [...page.lines].sort((a, b) => a.row - b.row);
    for (const l of lines) {
      const s = l.elementId ? sceneOf.get(l.elementId) : undefined;
      if (s && s !== scene) {
        if (scene) rows.set(scene, (rows.get(scene) ?? 0) + (l.row - from));
        scene = s;
        from = l.row;
      }
    }
    if (scene) rows.set(scene, (rows.get(scene) ?? 0) + (page.rows - from));
  }
  return rows;
}

export interface CharacterInfo {
  name: string;
  speeches: number;
  words: number;
  scenes: number;
  firstScene: string;
}

export function characters(script: Script, sceneList: SceneInfo[]): CharacterInfo[] {
  const map = new Map<string, CharacterInfo & { sceneSet: Set<string> }>();
  let scene = "";
  let speaker = "";
  const sceneNum = new Map(sceneList.map((s) => [s.id, s.number]));
  for (const el of script.elements) {
    if (el.type === "scene_heading") scene = sceneNum.get(el.id) ?? "";
    if (el.type === "character") {
      speaker = speakerName(el.text);
      if (!speaker) continue;
      let c = map.get(speaker);
      if (!c) {
        c = { name: speaker, speeches: 0, words: 0, scenes: 0, firstScene: scene, sceneSet: new Set() };
        map.set(speaker, c);
      }
      c.speeches++;
      c.sceneSet.add(scene);
    } else if (el.type === "dialogue" && speaker) {
      map.get(speaker)!.words += (stripInline(el.text).match(/\S+/g) ?? []).length;
    } else if (el.type !== "parenthetical") {
      speaker = "";
    }
  }
  return [...map.values()]
    .map(({ sceneSet, ...c }) => ({ ...c, scenes: sceneSet.size }))
    .sort((a, b) => b.words - a.words);
}

export interface LocationInfo {
  location: string;
  scenes: number;
  eighths: number;
  interiors: string[];
  times: string[];
}

export function locations(sceneList: SceneInfo[]): LocationInfo[] {
  const map = new Map<string, LocationInfo>();
  for (const s of sceneList) {
    const key = s.location || s.heading;
    let l = map.get(key);
    if (!l) map.set(key, (l = { location: key, scenes: 0, eighths: 0, interiors: [], times: [] }));
    l.scenes++;
    l.eighths += s.eighths;
    if (s.interior && !l.interiors.includes(s.interior)) l.interiors.push(s.interior);
    if (s.time && !l.times.includes(s.time)) l.times.push(s.time);
  }
  return [...map.values()].sort((a, b) => b.eighths - a.eighths);
}

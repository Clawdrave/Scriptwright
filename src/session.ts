import { copyFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ScriptDocument } from "./document.js";
import { type Format, carryIds, formatFromPath, readScript, writeScript } from "./io.js";
import { emptyScript, type Script } from "./model.js";

async function fileStamp(path: string): Promise<string> {
  const st = await stat(path);
  return `${st.mtimeMs}:${st.size}`;
}

/**
 * A script bound to a file on disk.
 *
 * Fountain files autosave after every edit (with a one-time .bak). Other
 * formats are never overwritten implicitly: Fade In and Final Draft files
 * hold data Scriptwright doesn't model, so writing them back needs an
 * explicit save with overwrite.
 */
export class ScriptSession {
  doc: ScriptDocument;
  path: string;
  format: Format;
  /** mtime and size of the file as we last wrote or read it. */
  private stamp = "";
  private backedUp = false;
  /**
   * Saves and disk checks run one at a time. Otherwise a check that lands
   * between a save's write and its stamp update mistakes our own write for an
   * outside edit and reloads, losing undo history.
   */
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private constructor(script: Script, path: string, format: Format) {
    this.doc = new ScriptDocument(script);
    this.path = path;
    this.format = format;
  }

  static async open(path: string, opts: { create?: boolean } = {}): Promise<ScriptSession> {
    const full = resolve(path);
    const format = formatFromPath(full);
    if (!existsSync(full)) {
      if (!opts.create) throw new Error(`File not found: ${full}`);
      if (format !== "fountain") throw new Error("New scripts must use the .fountain extension");
      const s = new ScriptSession(emptyScript(), full, format);
      await s.save();
      return s;
    }
    const s = new ScriptSession(await readScript(full, format), full, format);
    s.stamp = await fileStamp(full);
    return s;
  }

  get autosaves(): boolean {
    return this.format === "fountain";
  }

  /**
   * Reload when the file changed on disk (e.g. edited in another app). Keeps
   * element ids where content is unchanged. Returns a note for the caller.
   */
  syncFromDisk(): Promise<string | null> {
    return this.serial(() => this.reloadIfChanged());
  }

  private async reloadIfChanged(): Promise<string | null> {
    if (!existsSync(this.path)) return null;
    const m = await fileStamp(this.path);
    if (m === this.stamp) return null;
    if (this.doc.modified && !this.autosaves) {
      return `Warning: ${this.path} changed on disk, but there are unsaved edits here. Not reloaded; save to a new path to keep both.`;
    }
    const fresh = await readScript(this.path, this.format);
    carryIds(this.doc.script.elements, fresh.elements);
    fresh.settings = { ...fresh.settings, ...this.doc.script.settings };
    this.doc.replaceAll(fresh);
    this.stamp = m;
    return `Reloaded: ${this.path} was changed outside this session. Unchanged elements kept their ids.`;
  }

  /**
   * Write the script. Overwriting anything other than this session's own
   * Fountain file requires overwrite: true; the old file is kept as .bak.
   * rebind (default: same file, or saving as Fountain) makes the target the
   * session's file; export a copy with rebind: false.
   */
  save(opts: { path?: string; format?: Format; overwrite?: boolean; rebind?: boolean } = {}): Promise<string> {
    return this.serial(() => this.write(opts));
  }

  private async write(opts: { path?: string; format?: Format; overwrite?: boolean; rebind?: boolean }): Promise<string> {
    const target = resolve(opts.path ?? this.path);
    const format = opts.format ?? formatFromPath(target);
    const sameFile = target === this.path;
    const native = sameFile && format === this.format && this.autosaves;
    if (existsSync(target)) {
      if (!native && !opts.overwrite) throw new Error(`${target} exists. Pass overwrite: true to replace it.`);
      if (!(native && this.backedUp)) await copyFile(target, `${target}.bak`);
      if (native) this.backedUp = true;
    }
    await writeScript(this.doc.script, target, format);
    const rebind = opts.rebind ?? (sameFile || format === "fountain");
    if (rebind) {
      if (!sameFile) this.backedUp = true;
      this.path = target;
      this.format = format;
      this.stamp = await fileStamp(target);
      this.doc.savedVersion = this.doc.version;
    }
    return target;
  }

  /** Called after every edit: autosave Fountain files. */
  async afterEdit(): Promise<void> {
    if (this.autosaves) await this.save();
  }
}

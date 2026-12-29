import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Updates from local builds. `npm run dist:local` bumps the version, builds the
// installer into release/ and writes release/latest.json; the installed app
// watches that folder and offers to install a newer build. No server, and the
// installer is only run when its SHA-512 matches what the build recorded.

export interface ReleaseInfo {
  version: string;
  /** Installer file name, in the same folder. */
  path: string;
  /** Base64 SHA-512 of the installer. */
  sha512: string;
}

export interface Update {
  version: string;
  installer: string;
}

/** a > b for dotted numeric versions. */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

export function sha512(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    createReadStream(path)
      .on("data", (d) => hash.update(d))
      .on("end", () => resolve(hash.digest("base64")))
      .on("error", reject);
  });
}

/** Installers already checked, so a 150 MB file is hashed once per build. */
const verified = new Map<string, boolean>();

/** A newer, intact build in dir, or null. */
export async function findUpdate(dir: string, current: string): Promise<Update | null> {
  const file = join(dir, "latest.json");
  if (!existsSync(file)) return null;
  const info = JSON.parse(readFileSync(file, "utf8")) as ReleaseInfo;
  if (!info.version || !info.path || !info.sha512 || !newer(info.version, current)) return null;
  const installer = join(dir, info.path);
  if (!existsSync(installer)) return null;
  const key = `${installer}:${statSync(installer).mtimeMs}:${info.sha512}`;
  if (!verified.has(key)) verified.set(key, (await sha512(installer)) === info.sha512);
  return verified.get(key) ? { version: info.version, installer } : null;
}

/** Run the installer silently; it closes this app, installs, and starts the new version. */
export function installUpdate(u: Update): void {
  spawn(u.installer, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
}

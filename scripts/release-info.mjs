// Release bookkeeping around `electron-builder`, so installed copies can update
// themselves from this machine's builds (see src/desktop/update.ts).
//   node scripts/release-info.mjs before   writes dist/build-info.json (where updates come from)
//   node scripts/release-info.mjs after    writes release/latest.json (version, installer, SHA-512)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const release = join(root, pkg.build.directories.output);

if (process.argv[2] === "before") {
  writeFileSync(join(root, "dist", "build-info.json"), JSON.stringify({ version: pkg.version, updateDir: release, built: new Date().toISOString() }, null, 2) + "\n");
} else {
  const path = pkg.build.nsis.artifactName.replace("${version}", pkg.version).replace("${ext}", "exe");
  const sha512 = createHash("sha512").update(readFileSync(join(release, path))).digest("base64");
  writeFileSync(join(release, "latest.json"), JSON.stringify({ version: pkg.version, path, sha512 }, null, 2) + "\n");
  console.log(`Release ${pkg.version}: ${path}`);
}

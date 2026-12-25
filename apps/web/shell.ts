// Identifies one build of the offline shell so the service worker can tell
// builds apart and precache the content-hashed chunks that belong to this one.
import { createHash } from "node:crypto";

export interface ShellBuild {
  /** Changes whenever any file of the shell changes. */
  version: string;
  /** Changes only with the vendored MapLibre, PMTiles and font packages. */
  assets: string;
  chunks: string[];
}

export interface ShellFile {
  path: string;
  data: string | Uint8Array;
}

export function shellBuild(files: readonly ShellFile[], vendoredPackages: string): ShellBuild {
  const assets = createHash("sha256").update(vendoredPackages).digest("hex").slice(0, 12);
  const digest = createHash("sha256").update(assets);
  const ordered = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const { path, data } of ordered) {
    digest.update(`\0${path}\0`).update(createHash("sha256").update(data).digest());
  }
  return {
    version: digest.digest("hex").slice(0, 12),
    assets,
    chunks: ordered.map(file => file.path).filter(path => path.startsWith("/chunks/")),
  };
}

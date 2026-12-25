#!/usr/bin/env python3
"""Copy a verified Talus trip pack into an app's Packs directory and activate it.

Usage: install_trip_pack.py PACK_DIR PACKS_ROOT
"""

import hashlib
import json
import shutil
import sys
from pathlib import Path


def main(pack_dir: Path, packs_root: Path) -> None:
    manifest = json.loads((pack_dir / "manifest.json").read_text(encoding="utf-8"))
    for entry in manifest["files"]:
        path = pack_dir / Path(entry["name"]).name
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            while chunk := handle.read(1 << 20):
                digest.update(chunk)
        if digest.hexdigest() != entry["sha256"]:
            raise SystemExit(f"ERROR: {path} does not match its manifest checksum.")

    # The app accepts any lowercase SHA-256 name; hash the manifest so one pack
    # always lands in the same directory.
    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    version_id = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    destination = packs_root / version_id
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(pack_dir / "manifest.json", destination / "manifest.json")
    for entry in manifest["files"]:
        name = Path(entry["name"]).name
        shutil.copyfile(pack_dir / name, destination / name)
    (packs_root / "active").write_text(version_id, encoding="utf-8")
    print(f"Installed {manifest['map']['title']} as {version_id[:12]}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]))

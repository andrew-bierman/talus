#!/usr/bin/env python3
"""Validate Talus App Store Connect config and iOS/watchOS AppIcon catalogs."""
from __future__ import annotations

import json
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
ASC_LIMITS = {
    "subtitle": 30,
    "keywords": 100,
    "promotional_text": 170,
    "description": 4000,
}
ICONSETS = (
    "apps/ios/AppHost/Assets.xcassets/AppIcon.appiconset",
    "apps/ios/Watch/Assets.xcassets/AppIcon.appiconset",
)


def png_info(path: Path) -> tuple[int, int, int]:
    """Return (width, height, color_type) from a PNG IHDR chunk without external dependencies."""
    data = path.read_bytes()
    if len(data) < 26 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        raise ValueError(f"Not a valid PNG file: {path}")
    width, height, _bit_depth, color_type = struct.unpack(">IIBB", data[16:26])
    return width, height, color_type


def validate_asc_submit(root: Path) -> list[str]:
    problems: list[str] = []
    asc_path = root / ".github/asc-submit.json"
    if not asc_path.is_file():
        return ["Missing .github/asc-submit.json"]
    try:
        asc = json.loads(asc_path.read_text(encoding="utf-8"))
    except ValueError as err:
        return [f"Invalid JSON in .github/asc-submit.json: {err}"]

    bundle_id = str(asc.get("bundle_id") or "").strip()
    project_yml = root / "apps/ios/project.yml"
    if not bundle_id:
        problems.append("asc-submit.json: missing bundle_id")
    elif project_yml.is_file() and f"PRODUCT_BUNDLE_IDENTIFIER: {bundle_id}" not in project_yml.read_text(encoding="utf-8"):
        problems.append(f"asc-submit.json: bundle_id {bundle_id!r} not found in apps/ios/project.yml")

    if not str((asc.get("age_rating") or {}).get("preset") or "").strip():
        problems.append("asc-submit.json: missing age_rating.preset")

    metadata = asc.get("metadata") or {}
    for field, limit in ASC_LIMITS.items():
        val = metadata.get(field)
        if isinstance(val, str):
            val = val.strip()
            if not val:
                problems.append(f"asc-submit.json: metadata.{field} is empty")
            elif len(val) > limit:
                problems.append(f"asc-submit.json: metadata.{field} length {len(val)} exceeds ASC limit {limit}")

    for url_field in ("privacy_url", "support_url"):
        val = metadata.get(url_field)
        if isinstance(val, str) and not val.startswith("https://"):
            problems.append(f"asc-submit.json: metadata.{url_field} must start with https://")

    platforms = asc.get("platforms") or {}
    if "ios" not in platforms:
        problems.append("asc-submit.json: missing platform 'ios'")

    return problems


def validate_app_icons(root: Path) -> list[str]:
    problems: list[str] = []
    for rel_iconset in ICONSETS:
        iconset = root / rel_iconset
        contents_path = iconset / "Contents.json"
        if not contents_path.is_file():
            problems.append(f"Missing {rel_iconset}/Contents.json")
            continue
        try:
            contents = json.loads(contents_path.read_text(encoding="utf-8"))
        except ValueError as err:
            problems.append(f"Invalid JSON in {rel_iconset}/Contents.json: {err}")
            continue

        images = contents.get("images") or []
        if not images:
            problems.append(f"{rel_iconset}/Contents.json has no image entries")
            continue

        referenced: set[str] = set()
        for entry in images:
            filename = entry.get("filename")
            if not filename:
                problems.append(f"{rel_iconset}: entry missing filename: {entry}")
                continue
            referenced.add(filename)
            png_path = iconset / filename
            if not png_path.is_file():
                problems.append(f"{rel_iconset}: missing file {filename}")
                continue

            match = re.fullmatch(r"(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)", str(entry.get("size") or ""))
            scale_match = re.fullmatch(r"(\d+)x", str(entry.get("scale") or "1x"))
            if not match or not scale_match:
                problems.append(f"{rel_iconset}/{filename}: invalid size/scale {entry.get('size')} @ {entry.get('scale')}")
                continue

            scale = int(scale_match.group(1))
            expected = (int(round(float(match.group(1)) * scale)), int(round(float(match.group(2)) * scale)))
            try:
                width, height, color_type = png_info(png_path)
            except ValueError as err:
                problems.append(str(err))
                continue

            if (width, height) != expected:
                problems.append(f"{rel_iconset}/{filename}: dimensions {(width, height)} do not match expected {expected}")

            plat = entry.get("platform") or entry.get("idiom")
            if plat in ("ios", "iphone", "ipad", "ios-marketing", "watchos", "watch-marketing") and color_type in (4, 6):
                problems.append(
                    f"{rel_iconset}/{filename}: iOS/watchOS icon must be opaque (no alpha channel), got PNG color_type={color_type}"
                )

        for png in sorted(iconset.glob("*.png")):
            if png.name not in referenced:
                problems.append(f"{rel_iconset}: unreferenced PNG file {png.name}")

    return problems


def validate_all(root: Path = ROOT) -> list[str]:
    return validate_asc_submit(root) + validate_app_icons(root)


def main() -> int:
    problems = validate_all(ROOT)
    if problems:
        for problem in problems:
            print(f"ERROR: {problem}", file=sys.stderr)
        return 1
    print("OK: Talus ASC config and AppIcon catalogs are valid.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

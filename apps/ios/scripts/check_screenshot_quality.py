#!/usr/bin/env python3
"""Reject App Store screenshots whose map area is blank (no map tiles).

A map slide that rendered before MapKit tiles loaded is a flat, nearly
single-color area with a few pins. This checker crops the "map area",
quantizes it to a coarse palette and fails when one color dominates or the
luminance barely varies.

Usage:
  check_screenshot_quality.py [--slide map] [--preset auto|raw-ios|raw-macos|
      framed-ios|framed-macos] [--region x0,y0,x1,y1] FILE...
  check_screenshot_quality.py --stable PREV CUR [--preset ...]
      exit 0 only if CUR is non-blank and nearly identical to PREV.

Exit codes: 0 ok, 1 check failed, 2 usage/IO error.
Requires Pillow (see ensure_pillow_python in app_store_screenshots.sh).

Not implemented: "window looks active" (traffic-light color) detection. The
framed macOS image alone cannot distinguish an inactive window reliably, so
that check is skipped; the blank-map check already fails the known bad image.
"""
from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None  # type: ignore[assignment]

# Fractions (x0, y0, x1, y1) of the image that hold the map. Framed presets
# exclude the headline, device bezel, sidebar and overlaid chips; raw presets
# exclude status bar / toolbars / tab bar.
PRESETS: dict[str, tuple[float, float, float, float]] = {
    "framed-macos": (0.33, 0.37, 0.83, 0.92),
    "framed-ios": (0.14, 0.38, 0.86, 0.86),
    "raw-macos": (0.33, 0.25, 0.97, 0.92),
    "raw-ios": (0.02, 0.38, 0.98, 0.86),
}
# Per-slide region tables; only 'map' is checked today.
SLIDE_PRESETS = {"map": PRESETS}

QUANT_STEP = 16  # 16 levels per channel
MAX_DOMINANT_FRACTION = 0.85  # fail above this share of one quantized color
MIN_LUMA_STDDEV = 4.0  # fail below this (0-255 scale)
STABLE_MAX_MEAN_DIFF = 3.0  # mean abs luma diff (0-255) between captures
SAMPLE_SIZE = 256  # longest side after downscale


def auto_preset(size: tuple[int, int]) -> str:
    # The only framed macOS output is 2880x1800; anything else is treated as
    # a raw iOS capture unless a preset is passed explicitly.
    return "framed-macos" if size == (2880, 1800) else "raw-ios"


def _crop(img, region):
    w, h = img.size
    box = (int(region[0] * w), int(region[1] * h), int(region[2] * w), int(region[3] * h))
    crop = img.convert("RGB").crop(box)
    crop.thumbnail((SAMPLE_SIZE, SAMPLE_SIZE))
    return crop


def measure_map_area(img, region):
    """Return (dominant_fraction, luma_stddev, distinct_colors) for the region."""
    px = list(_crop(img, region).getdata())
    n = len(px)
    counts = Counter((r // QUANT_STEP, g // QUANT_STEP, b // QUANT_STEP) for r, g, b in px)
    dominant = counts.most_common(1)[0][1] / n
    lum = [0.299 * r + 0.587 * g + 0.114 * b for r, g, b in px]
    mean = sum(lum) / n
    std = (sum((v - mean) ** 2 for v in lum) / n) ** 0.5
    return dominant, std, len(counts)


def is_blank_map(
    img,
    region,
    max_dominant=MAX_DOMINANT_FRACTION,
    min_std=MIN_LUMA_STDDEV,
):
    """Return (blank, reason, metrics)."""
    dominant, std, colors = measure_map_area(img, region)
    metrics = {"dominant": dominant, "luma_std": std, "colors": colors}
    if dominant > max_dominant:
        return True, f"one color covers {dominant:.1%} of map area (max {max_dominant:.0%})", metrics
    if std < min_std:
        return True, f"luminance stddev {std:.2f} below {min_std}", metrics
    return False, "ok", metrics


def mean_luma_diff(a, b, region):
    ca, cb = _crop(a, region), _crop(b, region)
    if ca.size != cb.size:
        return float("inf")
    la, lb = ca.convert("L"), cb.convert("L")
    pa, pb = list(la.getdata()), list(lb.getdata())
    return sum(abs(x - y) for x, y in zip(pa, pb)) / len(pa)


def resolve_region(args, size):
    if args.region:
        parts = [float(p) for p in args.region.split(",")]
        if len(parts) != 4:
            raise ValueError("--region needs x0,y0,x1,y1 fractions")
        return tuple(parts)
    table = SLIDE_PRESETS.get(args.slide)
    if table is None:
        return None
    name = auto_preset(size) if args.preset == "auto" else args.preset
    return table[name]


def check_file(path: Path, args) -> bool:
    img = Image.open(path)
    region = resolve_region(args, img.size)
    if region is None:
        print(f"SKIP {path}: no checks defined for slide '{args.slide}'")
        return True
    blank, reason, m = is_blank_map(img, region, args.max_dominant, args.min_std)
    summary = f"dominant={m['dominant']:.3f} luma_std={m['luma_std']:.2f} colors={m['colors']}"
    if blank:
        print(f"FAIL {path} [{args.slide}]: blank map: {reason} ({summary})", file=sys.stderr)
        return False
    print(f"OK   {path} [{args.slide}] {summary}")
    return True


def parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("files", nargs="*", type=Path)
    p.add_argument("--slide", default="map")
    p.add_argument("--preset", default="auto", choices=["auto", *PRESETS])
    p.add_argument("--region", help="x0,y0,x1,y1 fractions; overrides --preset")
    p.add_argument("--max-dominant", type=float, default=MAX_DOMINANT_FRACTION)
    p.add_argument("--min-std", type=float, default=MIN_LUMA_STDDEV)
    p.add_argument("--stable", nargs=2, type=Path, metavar=("PREV", "CUR"))
    p.add_argument("--max-diff", type=float, default=STABLE_MAX_MEAN_DIFF)
    return p.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if Image is None:
        print("Pillow (PIL) is required for check_screenshot_quality.py", file=sys.stderr)
        return 2
    try:
        if args.stable:
            prev, cur = args.stable
            cur_img = Image.open(cur)
            region = resolve_region(args, cur_img.size)
            if region is None:
                return 0
            blank, reason, _ = is_blank_map(cur_img, region, args.max_dominant, args.min_std)
            if blank:
                print(f"blank: {reason}", file=sys.stderr)
                return 1
            diff = mean_luma_diff(Image.open(prev), cur_img, region)
            if diff > args.max_diff:
                print(f"still changing: mean luma diff {diff:.2f} > {args.max_diff}", file=sys.stderr)
                return 1
            return 0
        if not args.files:
            print("no files given", file=sys.stderr)
            return 2
        results = [check_file(f, args) for f in args.files]
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())

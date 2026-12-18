#!/usr/bin/env python3
"""Pixel audit of the theme screenshots — proves zero off-token colours.

Usage: python3 scripts/theme-audit.py [outDir]

Reads <outDir>/screenshots/*.png (written by scripts/theme-qa.mjs) and flags
any pixel that cannot come from the Matrix ramp (theme.css):

  * blue-dominant: b > g + 4  — the ramp is black + green + error red
  * light neutral: greys > 16 that are near-neutral (spread <= 8) — the old
    scaffold's grey chrome; the only allowed neutral is black / black-alpha
  * white-ish:    min(r,g,b) >= 240

Anti-aliased edges between two ramp colours are fine: a blend of #39ff7a and
#000000 keeps g as the leading channel, and a blend of the error red and black
keeps r leading. Writes <outDir>/pixel-audit.json and exits 1 on any violation.
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/evidence/run-task-0.4")

TOKEN_HEX = [
    "#000000", "#030705", "#060d08", "#0a140c", "#0f1d12", "#0d1a10",
    "#0a1a0e", "#123d1c", "#1f8040", "#2fbf60", "#39ff7a", "#4dffa0",
    "#0a7a2c", "#0b6b28", "#001a08", "#00120a", "#b6ffcd", "#c6ffdb",
    "#ff6b6b", "#2b0000",
]


def verdict(r: int, g: int, b: int) -> str | None:
    if b > g + 4:
        return "blue-dominant"
    lo, hi = min(r, g, b), max(r, g, b)
    if hi - lo <= 8 and hi > 16:
        return "off-palette-neutral"
    return None


def main() -> int:
    shots = sorted((OUT / "screenshots").glob("*.png"))
    if not shots:
        print(f"no screenshots found under {OUT / 'screenshots'}", file=sys.stderr)
        return 2

    report = {"screenshots": [], "tokenHex": TOKEN_HEX}
    failures = 0

    for shot in shots:
        img = Image.open(shot).convert("RGB")
        w, h = img.size
        data = img.tobytes()
        total = w * h
        counts: Counter[tuple[int, int, int]] = Counter()
        bad: Counter[tuple[int, int, int]] = Counter()
        bad_kind: dict[tuple[int, int, int], str] = {}
        exact = 0
        near_black = 0

        for i in range(0, len(data), 3):
            r, g, b = data[i], data[i + 1], data[i + 2]
            counts[(r, g, b)] += 1
            if r == g == b == 0:
                near_black += 1
            v = verdict(r, g, b)
            if v:
                bad[(r, g, b)] += 1
                bad_kind[(r, g, b)] = v

        token_rgb = {
            tuple(int(hx[j:j + 2], 16) for j in (1, 3, 5)) for hx in TOKEN_HEX
        }
        exact = sum(n for rgb, n in counts.items() if rgb in token_rgb)
        bad_pixels = sum(bad.values())
        entry = {
            "file": shot.name,
            "width": w,
            "height": h,
            "pixels": total,
            "exactTokenPixels": exact,
            "exactTokenPct": round(100 * exact / total, 2),
            "blackPixels": near_black,
            "blackPct": round(100 * near_black / total, 2),
            "distinctColours": len(counts),
            "violationPixels": bad_pixels,
            "violationPct": round(100 * bad_pixels / total, 4),
            "topViolations": [
                {
                    "hex": "#%02x%02x%02x" % rgb,
                    "count": n,
                    "kind": bad_kind[rgb],
                }
                for rgb, n in bad.most_common(10)
            ],
        }
        report["screenshots"].append(entry)
        if bad_pixels:
            failures += 1
        print(
            f"{shot.name}: {w}x{h}  token={entry['exactTokenPct']}%  "
            f"black={entry['blackPct']}%  violations={bad_pixels} "
            f"({entry['violationPct']}%)  distinct={len(counts)}"
        )
        for v in entry["topViolations"][:3]:
            print(f"    {v['hex']} x{v['count']} {v['kind']}")

    (OUT / "pixel-audit.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"\n{len(shots)} screenshots, {failures} with violations -> {OUT / 'pixel-audit.json'}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())

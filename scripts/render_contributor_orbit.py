#!/usr/bin/env python3
"""Render contributor avatars orbiting the logo mark for the README top.

Companion to render_contributors.py (which renders the grid further down
the README — that section and its assets are untouched). This renders the
same manifest's avatars on two counter-rotating elliptical rings around
the Quasnooze logo, as a transparent animated GIF plus a static PNG frame
for prefers-reduced-motion. Avatar fetching, caching, and GIF palette
handling are reused from render_contributors.py.

Requires Pillow and requests (developer/workflow dependencies, not npm
runtime dependencies):
    python3 scripts/render_contributor_orbit.py \
      --manifest site/data/contributors.json --output-dir assets
"""
from __future__ import annotations

import argparse
import json
import math
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

from render_contributors import gif_frame, load_avatars

WIDTH, HEIGHT = 1080, 540
CX, CY = WIDTH // 2, HEIGHT // 2
OUTER_RADII = (468, 215)
INNER_RADII = (315, 132)
OUTER_SIZE, INNER_SIZE = 96, 80
LOGO_PX = 176
OUTER_COUNT = 14
DEFAULT_FRAMES = 24
DEFAULT_DURATION_MS = 200
REPO_ROOT = Path(__file__).resolve().parent.parent
RING_RGB = (118, 6, 254)


def ellipse_arc_table(radii: tuple[int, int], samples: int = 720) -> list[float]:
    """Cumulative arc length at each parametric sample (for even spacing)."""
    rx, ry = radii
    table = [0.0]
    prev = (rx, 0.0)
    for index in range(1, samples + 1):
        angle = 2 * math.pi * index / samples
        point = (rx * math.cos(angle), ry * math.sin(angle))
        table.append(table[-1] + math.dist(prev, point))
        prev = point
    return table


def ring_positions(count: int, radii: tuple[int, int], table: list[float], turn: float) -> list[tuple[float, float]]:
    """Evenly arc-spaced points, rotated by `turn` (0..1 of a full lap)."""
    rx, ry = radii
    total = table[-1]
    samples = len(table) - 1
    positions = []
    for index in range(count):
        target = (turn * total + total * index / count) % total
        lo, hi = 0, samples
        while lo < hi:
            mid = (lo + hi) // 2
            if table[mid] < target:
                lo = mid + 1
            else:
                hi = mid
        angle = 2 * math.pi * lo / samples
        positions.append((CX + rx * math.cos(angle), CY + ry * math.sin(angle)))
    return positions


def render_frame(
    outer: list[dict],
    inner: list[dict],
    avatars: dict[str, Image.Image],
    logo: Image.Image,
    turn: float,
) -> Image.Image:
    """One frame; turn is 0..1 of a full loop (outer +1 turn, inner -2)."""
    canvas = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    for radii in (OUTER_RADII, INNER_RADII):
        draw.ellipse(
            (CX - radii[0], CY - radii[1], CX + radii[0], CY + radii[1]),
            outline=(*RING_RGB, 56),
            width=2,
        )
    # Soft glow behind the logo so the mark lifts off busy avatars.
    for step in range(8, 0, -1):
        radius = 84 + step * 8
        draw.ellipse(
            (CX - radius, CY - radius, CX + radius, CY + radius),
            fill=(*RING_RGB, 3),
        )
    placed: list[tuple[dict, tuple[float, float], int]] = []
    outer_table = ellipse_arc_table(OUTER_RADII)
    inner_table = ellipse_arc_table(INNER_RADII)
    for author, point in zip(outer, ring_positions(len(outer), OUTER_RADII, outer_table, turn)):
        placed.append((author, point, OUTER_SIZE))
    for author, point in zip(inner, ring_positions(len(inner), INNER_RADII, inner_table, -2 * turn)):
        placed.append((author, point, INNER_SIZE))
    pulse = 1 + 0.02 * math.sin(2 * math.pi * turn)
    logo_size = round(LOGO_PX * pulse)
    logo_image = logo.resize((logo_size, logo_size), Image.Resampling.LANCZOS)
    canvas.alpha_composite(logo_image, (CX - logo_size // 2, CY - logo_size // 2))
    for author, (x, y), size in placed:
        avatar = avatars[author["login"]].resize((size, size), Image.Resampling.LANCZOS)
        left, top = round(x - size / 2), round(y - size / 2)
        draw.ellipse((left - 4, top - 4, left + size + 4, top + size + 4), outline=(*RING_RGB, 210), width=3)
        canvas.alpha_composite(avatar, (left, top))
    return canvas


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--logo", type=Path, default=REPO_ROOT / "assets" / "quasnooze-tech-logo.png")
    parser.add_argument("--frames", type=int, default=DEFAULT_FRAMES)
    parser.add_argument("--duration", type=int, default=DEFAULT_DURATION_MS, help="milliseconds per frame")
    parser.add_argument("--offline", action="store_true", help="use cached avatars or generated initials")
    parser.add_argument("--cache-dir", type=Path, default=Path(tempfile.gettempdir()) / "quasnooze-contributor-avatars")
    args = parser.parse_args()
    if args.frames < 2 or args.duration < 20:
        parser.error("--frames must be at least 2 and --duration at least 20 ms")

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    authors = manifest.get("authors") or []
    if not authors:
        raise SystemExit("contributor manifest has no authors")
    avatars = load_avatars(authors, args.cache_dir, args.offline)
    with Image.open(args.logo) as source:
        logo = source.convert("RGBA")
    outer, inner = authors[:OUTER_COUNT], authors[OUTER_COUNT:]
    args.output_dir.mkdir(parents=True, exist_ok=True)

    static = render_frame(outer, inner, avatars, logo, 0.0)
    static.save(args.output_dir / "contributors-orbit.png", optimize=True)

    frames = [
        gif_frame(render_frame(outer, inner, avatars, logo, index / args.frames))
        for index in range(args.frames)
    ]
    gif_path = args.output_dir / "contributors-orbit.gif"
    frames[0].save(
        gif_path,
        save_all=True,
        append_images=frames[1:],
        loop=0,
        duration=args.duration,
        transparency=255,
        disposal=2,
        optimize=True,
    )
    print(json.dumps({
        "authors": len(authors),
        "width": WIDTH,
        "height": HEIGHT,
        "frames": args.frames,
        "gifBytes": gif_path.stat().st_size,
        "pngBytes": (args.output_dir / "contributors-orbit.png").stat().st_size,
    }))


if __name__ == "__main__":
    main()

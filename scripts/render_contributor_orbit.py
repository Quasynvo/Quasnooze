#!/usr/bin/env python3
"""Render contributor avatars surrounding the logo mark for the README top.

Companion to render_contributors.py (which renders the grid further down
the README — that section and its assets are untouched). This renders the
same manifest's avatars on two fixed elliptical rings around the
Quasnooze logo, as animated GIFs plus static PNGs for
prefers-reduced-motion. Light and dark variants carry baked-in
backgrounds matching GitHub's light canvas (#ffffff) and dark canvas
(#0d1117), so the banner blends into the page in either theme instead
of showing whatever the page background happens to be through a
transparent image — the dark variant also uses brighter rings that stay
visible on black. The contributors never move: the only motion in the
GIFs is a slow, subtle breathing of the centre logo over a long loop, so the banner is calm to look at. Avatar fetching and
caching are reused from render_contributors.py.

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

from render_contributors import load_avatars

WIDTH, HEIGHT = 1080, 540
CX, CY = WIDTH // 2, HEIGHT // 2
OUTER_RADII = (478, 222)
INNER_RADII = (362, 160)
OUTER_SIZE, INNER_SIZE = 64, 52
LOGO_PX = 272
OUTER_COUNT = 14
DEFAULT_FRAMES = 36
DEFAULT_DURATION_MS = 250
REPO_ROOT = Path(__file__).resolve().parent.parent
RING_RGB = (118, 6, 254)
# Output suffix -> theme. The "" (light) variant keeps the original
# filenames; "-dark" matches GitHub's dark page background (#0d1117) and
# uses a lighter ring colour so the orbit lines survive on black.
THEMES = {
    "": {
        "background": (255, 255, 255, 255),
        "ring_rgba": (118, 6, 254, 72),
        "halo_rgb": RING_RGB,
        "halo_peak": 16,
    },
    "-dark": {
        "background": (13, 17, 23, 255),
        "ring_rgba": (176, 148, 255, 124),
        "halo_rgb": (150, 105, 255),
        "halo_peak": 28,
    },
}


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


def ring_positions(
    count: int, radii: tuple[int, int], table: list[float], start: float = 0.0
) -> list[tuple[float, float]]:
    """Fixed, evenly arc-spaced points on the ring (never animated).

    `start` offsets the first point by that fraction of the full lap, so
    the inner ring staggers between the outer ring's avatars.
    """
    rx, ry = radii
    total = table[-1]
    samples = len(table) - 1
    positions = []
    for index in range(count):
        target = (start * total + total * index / count) % total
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


def fixed_placements(
    outer: list[dict], inner: list[dict]
) -> list[tuple[dict, tuple[float, float], int]]:
    """The still layout: every contributor sits in one fixed spot."""
    placed: list[tuple[dict, tuple[float, float], int]] = []
    outer_table = ellipse_arc_table(OUTER_RADII)
    inner_table = ellipse_arc_table(INNER_RADII)
    for author, point in zip(outer, ring_positions(len(outer), OUTER_RADII, outer_table)):
        placed.append((author, point, OUTER_SIZE))
    for author, point in zip(inner, ring_positions(len(inner), INNER_RADII, inner_table, start=0.022)):
        placed.append((author, point, INNER_SIZE))
    return placed


def render_frame(
    placed: list[tuple[dict, tuple[float, float], int]],
    avatars: dict[str, Image.Image],
    logo: Image.Image,
    phase: float,
    theme: dict,
) -> Image.Image:
    """One frame. phase is 0..1 of the loop; only the logo/halo breathe.

    Rings and halo are drawn on a transparent overlay and composited:
    ImageDraw replaces pixels rather than blending them, so drawing
    translucent ink straight onto the opaque themed background would
    punch see-through holes in it.
    """
    breath = math.sin(2 * math.pi * phase)
    canvas = Image.new("RGBA", (WIDTH, HEIGHT), theme["background"])
    overlay = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    for radii in (OUTER_RADII, INNER_RADII):
        draw.ellipse(
            (CX - radii[0], CY - radii[1], CX + radii[0], CY + radii[1]),
            outline=theme["ring_rgba"],
            width=2,
        )
    # Soft glow behind the logo so the mark lifts off busy avatars.
    # The halo itself is static (alpha grows toward the centre for a
    # graded falloff) — only the logo breathes, which also keeps the
    # GIF frames nearly identical outside the logo and small on disk.
    halo_peak = theme["halo_peak"]
    for step in range(8, 0, -1):
        radius = round(LOGO_PX * 0.40) + step * 7
        alpha = max(1, round(halo_peak * (9 - step) / 8))
        draw.ellipse(
            (CX - radius, CY - radius, CX + radius, CY + radius),
            fill=(*theme["halo_rgb"], alpha),
        )
    canvas.alpha_composite(overlay)
    pulse = 1 + 0.01 * breath
    logo_size = round(LOGO_PX * pulse)
    logo_image = logo.resize((logo_size, logo_size), Image.Resampling.LANCZOS)
    canvas.alpha_composite(logo_image, (CX - logo_size // 2, CY - logo_size // 2))
    for author, (x, y), size in placed:
        avatar = avatars[author["login"]].resize((size, size), Image.Resampling.LANCZOS)
        left, top = round(x - size / 2), round(y - size / 2)
        canvas.alpha_composite(avatar, (left, top))
    outlines = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    outline_draw = ImageDraw.Draw(outlines)
    for _author, (x, y), size in placed:
        left, top = round(x - size / 2), round(y - size / 2)
        outline_draw.ellipse(
            (left - 4, top - 4, left + size + 4, top + size + 4),
            outline=(*theme["ring_rgba"][:3], 225),
            width=3,
        )
    canvas.alpha_composite(outlines)
    return canvas

def to_gif_frame(image: Image.Image, palette: Image.Image) -> Image.Image:
    """Map a frame onto the shared palette (index 255 = transparency).

    One palette for the whole loop keeps the still avatars pixel-stable
    from frame to frame — no colour shimmer while the logo breathes.
    """
    transparent = image.getchannel("A").point(lambda alpha: 255 if alpha < 128 else 0)
    frame = image.convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE)
    frame.paste(255, transparent)
    frame.info["transparency"] = 255
    return frame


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
    placed = fixed_placements(outer, inner)
    args.output_dir.mkdir(parents=True, exist_ok=True)

    variants = {}
    for suffix, theme in THEMES.items():
        static = render_frame(placed, avatars, logo, 0.0, theme)
        png_path = args.output_dir / f"contributors-orbit{suffix}.png"
        static.save(png_path, optimize=True)

        palette = static.convert("RGB").quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        frames = [
            to_gif_frame(render_frame(placed, avatars, logo, index / args.frames, theme), palette)
            for index in range(args.frames)
        ]
        gif_path = args.output_dir / f"contributors-orbit{suffix}.gif"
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
        variants[suffix or "light"] = {
            "gifBytes": gif_path.stat().st_size,
            "pngBytes": png_path.stat().st_size,
        }
    print(json.dumps({
        "authors": len(authors),
        "width": WIDTH,
        "height": HEIGHT,
        "frames": args.frames,
        "variants": variants,
    }))


if __name__ == "__main__":
    main()

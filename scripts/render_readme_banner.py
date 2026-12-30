#!/usr/bin/env python3
"""Render the README-top logo banner: the Quasnooze logo alone on white.

A wide, calm banner for the top of the README — just the logo centred on
a white background with a hairline border so the card reads as
intentional on GitHub's dark theme too. The GIF breathes very subtly
(±1.2% logo scale over a 9-second loop); the PNG is the static frame for
prefers-reduced-motion and non-animated contexts.

Requires Pillow (developer/workflow dependency, not an npm runtime
dependency):
    python3 scripts/render_readme_banner.py --output-dir assets
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

WIDTH, HEIGHT = 1600, 600
LOGO_HEIGHT = 448
BACKGROUND = (255, 255, 255, 255)
BORDER_RGB = (226, 230, 236)
DEFAULT_FRAMES = 36
DEFAULT_DURATION_MS = 250
REPO_ROOT = Path(__file__).resolve().parent.parent


def render_frame(logo: Image.Image, phase: float) -> Image.Image:
    """One frame; phase is 0..1 of the loop (only the logo scale moves)."""
    canvas = Image.new("RGBA", (WIDTH, HEIGHT), BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((1, 1, WIDTH - 2, HEIGHT - 2), outline=(*BORDER_RGB, 255), width=3)
    scale = 1 + 0.012 * math.sin(2 * math.pi * phase)
    logo_height = round(LOGO_HEIGHT * scale)
    logo_width = round(logo_height * logo.width / logo.height)
    logo_image = logo.resize((logo_width, logo_height), Image.Resampling.LANCZOS)
    canvas.alpha_composite(
        logo_image,
        ((WIDTH - logo_width) // 2, (HEIGHT - logo_height) // 2),
    )
    return canvas


def to_gif_frame(image: Image.Image, palette: Image.Image) -> Image.Image:
    """Map a frame onto the shared palette so still areas never shimmer."""
    return image.convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--logo", type=Path, default=REPO_ROOT / "assets" / "quasnooze-tech-logo.png")
    parser.add_argument("--frames", type=int, default=DEFAULT_FRAMES)
    parser.add_argument("--duration", type=int, default=DEFAULT_DURATION_MS, help="milliseconds per frame")
    args = parser.parse_args()
    if args.frames < 2 or args.duration < 20:
        parser.error("--frames must be at least 2 and --duration at least 20 ms")

    with Image.open(args.logo) as source:
        logo = source.convert("RGBA")
    args.output_dir.mkdir(parents=True, exist_ok=True)

    static = render_frame(logo, 0.0)
    png_path = args.output_dir / "readme-logo-banner.png"
    static.save(png_path, optimize=True)

    palette = static.convert("RGB").quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    frames = [
        to_gif_frame(render_frame(logo, index / args.frames), palette)
        for index in range(args.frames)
    ]
    gif_path = args.output_dir / "readme-logo-banner.gif"
    frames[0].save(
        gif_path,
        save_all=True,
        append_images=frames[1:],
        loop=0,
        duration=args.duration,
        disposal=2,
        optimize=True,
    )
    print(json.dumps({
        "width": WIDTH,
        "height": HEIGHT,
        "frames": args.frames,
        "gifBytes": gif_path.stat().st_size,
        "pngBytes": png_path.stat().st_size,
    }))


if __name__ == "__main__":
    main()

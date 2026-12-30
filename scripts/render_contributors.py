#!/usr/bin/env python3
"""Render the README contributor grid as a transparent PNG and animated GIF.

Input is the deterministic manifest written by scripts/contributors.js. Avatar
downloads are restricted to GitHub hosts and are decoded with Pillow; a
generated-initials avatar is used when an image cannot be retrieved.

Requires Pillow and requests (developer/workflow dependencies, not npm runtime
dependencies):
    python3 scripts/render_contributors.py \
      --manifest site/data/contributors.json --output-dir assets
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import re
import tempfile
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps

COLUMNS = 6
AVATAR_PX = 112
GAP_PX = 24
PADDING_PX = 16
DEFAULT_FRAMES = 24
DEFAULT_DURATION_MS = 70
MAX_AVATAR_BYTES = 2_000_000
ALLOWED_AVATAR_HOSTS = {"github.com", "avatars.githubusercontent.com", "githubusercontent.com"}
Image.MAX_IMAGE_PIXELS = 4_000_000


def grid_size(author_count: int) -> tuple[int, int]:
    """Keep these constants in sync with contributorGridSize() in contributors.js."""
    rows = max(1, math.ceil(author_count / COLUMNS))
    return (
        COLUMNS * AVATAR_PX + (COLUMNS - 1) * GAP_PX + 2 * PADDING_PX,
        rows * AVATAR_PX + (rows - 1) * GAP_PX + 2 * PADDING_PX,
    )


def checked_avatar_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in ALLOWED_AVATAR_HOSTS:
        raise ValueError("avatar URL is not a GitHub HTTPS URL")
    return url


def fetch_avatar(url: str) -> bytes:
    """Download a public avatar without forwarding any API token.

    The URL is allowlist-validated before the request (https + GitHub hosts
    only) and the final URL is re-validated after redirects; the body is
    streamed with a hard size cap and no credentials are ever attached.
    """
    checked_avatar_url(url)
    response = requests.get(
        url,
        headers={"User-Agent": "quasnooze-contributors-renderer", "Accept": "image/*"},
        timeout=25,
        stream=True,
    )
    response.raise_for_status()
    try:
        checked_avatar_url(response.url)
        chunks: list[bytes] = []
        total = 0
        for chunk in response.iter_content(64 * 1024):
            total += len(chunk)
            if total > MAX_AVATAR_BYTES:
                raise ValueError("avatar exceeds the download size limit")
            chunks.append(chunk)
        return b"".join(chunks)
    finally:
        response.close()


def circular_avatar(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
    side = min(image.size)
    left = (image.width - side) // 2
    top = (image.height - side) // 2
    image = image.crop((left, top, left + side, top + side)).resize(
        (AVATAR_PX * 2, AVATAR_PX * 2), Image.Resampling.LANCZOS
    )
    mask = Image.new("L", image.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, image.width - 1, image.height - 1), fill=255)
    image.putalpha(ImageChops.multiply(image.getchannel("A"), mask))
    return image


def fallback_avatar(login: str) -> Image.Image:
    image = Image.new("RGBA", (AVATAR_PX * 2, AVATAR_PX * 2), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.ellipse((0, 0, image.width - 1, image.height - 1), fill=(118, 6, 254, 255))
    parts = [part for part in re.split(r"[-_\s]+", login) if part]
    initials = "".join(part[0] for part in parts[:2]).upper() or "?"
    font_path = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    try:
        font = ImageFont.truetype(font_path, 82) if os.path.exists(font_path) else ImageFont.load_default(size=82)
    except (OSError, TypeError):
        font = ImageFont.load_default()
    box = draw.textbbox((0, 0), initials, font=font)
    width, height = box[2] - box[0], box[3] - box[1]
    draw.text(
        ((image.width - width) / 2 - box[0], (image.height - height) / 2 - box[1]),
        initials,
        font=font,
        fill=(255, 255, 255, 255),
    )
    return image


def load_avatar(author: dict, cache_dir: Path, offline: bool) -> tuple[str, Image.Image, bool]:
    login = str(author.get("login", "unknown"))
    url = str(author.get("avatar") or "")
    cache_path = cache_dir / f"{hashlib.sha256(url.encode()).hexdigest()}.img"
    data = cache_path.read_bytes() if cache_path.exists() else b""
    if not data and not offline and url:
        try:
            data = fetch_avatar(url)
            cache_path.write_bytes(data)
        except Exception as error:  # fallback keeps the generated grid useful offline
            print(f"avatar fallback for {login}: {error}")
    if data:
        try:
            return login, circular_avatar(data), True
        except Exception as error:
            print(f"avatar decode fallback for {login}: {error}")
    return login, fallback_avatar(login), False


def load_avatars(authors: list[dict], cache_dir: Path, offline: bool) -> dict[str, Image.Image]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    avatars: dict[str, Image.Image] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(load_avatar, author, cache_dir, offline): author for author in authors}
        for future in as_completed(futures):
            login, image, _ = future.result()
            avatars[login] = image
    return avatars


def render_frame(
    authors: list[dict],
    avatars: dict[str, Image.Image],
    width: int,
    height: int,
    frame_index: int | None = None,
    frame_count: int = DEFAULT_FRAMES,
) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    for index, author in enumerate(authors):
        column, row = index % COLUMNS, index // COLUMNS
        cx = PADDING_PX + column * (AVATAR_PX + GAP_PX) + AVATAR_PX // 2
        cy = PADDING_PX + row * (AVATAR_PX + GAP_PX) + AVATAR_PX // 2
        wave = 0.0
        if frame_index is not None:
            wave = math.sin(2 * math.pi * (frame_index / frame_count - index * 0.045))
        size = max(16, round(AVATAR_PX * (1 + 0.035 * wave)))
        avatar = avatars[author["login"]].resize((size, size), Image.Resampling.LANCZOS)
        x, y = cx - size // 2, cy - size // 2
        ring = (118, 6, 254)
        if frame_index is not None:
            amount = (wave + 1) / 2
            ring = tuple(round(a + (b - a) * amount) for a, b in zip(ring, (224, 207, 255)))
        ring_pad = 4
        draw.ellipse(
            (x - ring_pad, y - ring_pad, x + size + ring_pad, y + size + ring_pad),
            outline=(*ring, 210),
            width=3,
        )
        canvas.alpha_composite(avatar, (x, y))
    return canvas


def gif_frame(image: Image.Image) -> Image.Image:
    """Reserve palette index 255 for GIF's binary transparency."""
    transparent = image.getchannel("A").point(lambda alpha: 255 if alpha < 128 else 0)
    palette = image.convert("RGB").quantize(
        colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE
    )
    palette.paste(255, transparent)
    palette.info["transparency"] = 255
    return palette


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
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
    width, height = grid_size(len(authors))
    avatars = load_avatars(authors, args.cache_dir, args.offline)
    args.output_dir.mkdir(parents=True, exist_ok=True)

    static = render_frame(authors, avatars, width, height)
    static.save(args.output_dir / "contributors.png", optimize=True)

    frames = [gif_frame(render_frame(authors, avatars, width, height, i, args.frames)) for i in range(args.frames)]
    gif_path = args.output_dir / "contributors.gif"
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
        "width": width,
        "height": height,
        "frames": args.frames,
        "gifBytes": gif_path.stat().st_size,
        "pngBytes": (args.output_dir / "contributors.png").stat().st_size,
    }))


if __name__ == "__main__":
    main()

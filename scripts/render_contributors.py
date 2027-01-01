#!/usr/bin/env python3
"""Render the README contributor grid as a transparent PNG and animated GIF.

Input is the deterministic manifest written by scripts/contributors.js. Avatar
downloads are restricted to GitHub hosts and decoded with the small PNG
decoder below; a generated-initials avatar is used when an image cannot be
retrieved.

Standard library only — deliberately. This renderer previously used Pillow,
which is under an unpatched advisory (GHSA-rr9w-vmjp-9cg9); a whole image
pipeline for a CI-only asset job is not worth a vulnerable dependency, so
decoding, resizing, compositing, quantization and PNG/GIF encoding are
implemented here with hard size caps in place of Pillow's. CI therefore needs
no pip installs at all for this step.

    python3 scripts/render_contributors.py \
      --manifest site/data/contributors.json --output-dir assets
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import struct
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

COLUMNS = 6
AVATAR_PX = 112
GAP_PX = 24
PADDING_PX = 16
DEFAULT_FRAMES = 24
DEFAULT_DURATION_MS = 70
MAX_AVATAR_BYTES = 2_000_000
MAX_PIXELS = 4_000_000
ALLOWED_AVATAR_HOSTS = {"github.com", "avatars.githubusercontent.com", "githubusercontent.com"}
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
RING_RGB = (118, 6, 254)
RING_RGB_HI = (224, 207, 255)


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
    The https-only allowlist makes urllib's file:// schemes unreachable.
    """
    checked_avatar_url(url)
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "quasnooze-contributors-renderer", "Accept": "image/*"},
    )
    with urllib.request.urlopen(request, timeout=25) as response:  # nosemgrep: dynamic-urllib-use-detected
        checked_avatar_url(response.geturl())
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = response.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_AVATAR_BYTES:
                raise ValueError("avatar exceeds the download size limit")
            chunks.append(chunk)
    return b"".join(chunks)


class Img:
    """Straight-alpha RGBA image, flat row-major bytes."""

    __slots__ = ("w", "h", "px")

    def __init__(self, w: int, h: int, px: bytearray | None = None):
        self.w = w
        self.h = h
        self.px = bytearray(w * h * 4) if px is None else px

    def copy(self) -> "Img":
        return Img(self.w, self.h, bytearray(self.px))


# ---------------------------------------------------------------------------
# PNG decoding (8/16-bit, gray/RGB/palette/RGBA, Adam7) with hard caps
# ---------------------------------------------------------------------------

def _unfilter(raw: bytes, rowbytes: int, rows: int, bpp: int) -> bytearray:
    out = bytearray(rowbytes * rows)
    prev = bytearray(rowbytes)
    pos = 0
    for y in range(rows):
        ftype = raw[pos]
        pos += 1
        line = bytearray(raw[pos:pos + rowbytes])
        pos += rowbytes
        if ftype == 0:
            pass
        elif ftype == 1:
            for i in range(bpp, rowbytes):
                line[i] = (line[i] + line[i - bpp]) & 0xFF
        elif ftype == 2:
            for i in range(rowbytes):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(rowbytes):
                a = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(rowbytes):
                a = line[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 0xFF
        else:
            raise ValueError("bad PNG filter type")
        out[y * rowbytes:(y + 1) * rowbytes] = line
        prev = line
    return out


def _scale8(value: int, bitdepth: int) -> int:
    if bitdepth == 16:
        return value >> 8
    if bitdepth == 8:
        return value
    maxv = (1 << bitdepth) - 1
    return (value * 255 + maxv // 2) // maxv


def _store_rgba(img: Img, x: int, y: int, samples, colortype: int, bitdepth: int,
                palette: bytes | None, trns: bytes, trns_gray, trns_rgb) -> None:
    o = (y * img.w + x) * 4
    px = img.px
    if colortype == 0:  # gray
        g = _scale8(samples[0], bitdepth)
        a = 0 if (trns_gray is not None and samples[0] == trns_gray) else 255
        px[o] = px[o + 1] = px[o + 2] = g
        px[o + 3] = a
    elif colortype == 2:  # RGB
        px[o] = _scale8(samples[0], bitdepth)
        px[o + 1] = _scale8(samples[1], bitdepth)
        px[o + 2] = _scale8(samples[2], bitdepth)
        px[o + 3] = 0 if (trns_rgb is not None and tuple(samples) == trns_rgb) else 255
    elif colortype == 3:  # palette
        idx = samples[0]
        if palette is None or idx * 3 + 2 >= len(palette):
            raise ValueError("PNG palette index out of range")
        px[o] = palette[idx * 3]
        px[o + 1] = palette[idx * 3 + 1]
        px[o + 2] = palette[idx * 3 + 2]
        px[o + 3] = trns[idx] if idx < len(trns) else 255
    elif colortype == 4:  # gray + alpha
        g = _scale8(samples[0], bitdepth)
        px[o] = px[o + 1] = px[o + 2] = g
        px[o + 3] = _scale8(samples[1], bitdepth)
    else:  # RGBA
        px[o] = _scale8(samples[0], bitdepth)
        px[o + 1] = _scale8(samples[1], bitdepth)
        px[o + 2] = _scale8(samples[2], bitdepth)
        px[o + 3] = _scale8(samples[3], bitdepth)


def decode_png(data: bytes) -> Img:
    if len(data) < 8 or data[:8] != PNG_SIGNATURE:
        raise ValueError("not a PNG image")
    pos = 8
    idat = bytearray()
    palette: bytes | None = None
    trns = b""
    ihdr = None
    while pos + 8 <= len(data):
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        ctype = data[pos + 4:pos + 8]
        end = pos + 8 + length
        if end + 4 > len(data):
            raise ValueError("truncated PNG chunk")
        chunk = data[pos + 8:end]
        (crc_stored,) = struct.unpack(">I", data[end:end + 4])
        if zlib.crc32(ctype + chunk) & 0xFFFFFFFF != crc_stored:
            raise ValueError("PNG chunk CRC mismatch")
        pos = end + 4
        if ctype == b"IHDR":
            ihdr = struct.unpack(">IIBBBBB", chunk)
        elif ctype == b"PLTE":
            palette = chunk
        elif ctype == b"tRNS":
            trns = chunk
        elif ctype == b"IDAT":
            idat += chunk
        elif ctype == b"IEND":
            break
    if ihdr is None:
        raise ValueError("PNG missing IHDR")
    width, height, bitdepth, colortype, compression, filtering, interlace = ihdr
    if compression != 0 or filtering != 0 or interlace not in (0, 1):
        raise ValueError("unsupported PNG encoding")
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        raise ValueError("PNG dimensions out of bounds")
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(colortype)
    if channels is None or bitdepth not in (1, 2, 4, 8, 16):
        raise ValueError("unsupported PNG color type / bit depth")
    if colortype == 3 and bitdepth > 8:
        raise ValueError("bad palette bit depth")
    if colortype in (2, 4, 6) and bitdepth not in (8, 16):
        raise ValueError("bad bit depth for color type")
    bits_per_pixel = channels * bitdepth
    passes = [(0, 0, 1, 1)] if interlace == 0 else [
        (0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
        (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2),
    ]
    pass_dims = []
    expected = 0
    for (x0, y0, xs, ys) in passes:
        pw = (width - x0 + xs - 1) // xs if width > x0 else 0
        ph = (height - y0 + ys - 1) // ys if height > y0 else 0
        rb = (pw * bits_per_pixel + 7) // 8
        pass_dims.append((pw, ph, rb))
        expected += ph * (1 + rb)
    if expected == 0:
        raise ValueError("empty PNG")
    decomp = zlib.decompressobj()
    raw = decomp.decompress(bytes(idat), expected + 1)
    if len(raw) > expected or decomp.unconsumed_tail or not decomp.eof:
        raise ValueError("PNG pixel data size mismatch")
    trns_gray = struct.unpack(">H", trns[:2])[0] if colortype == 0 and len(trns) >= 2 else None
    trns_rgb = struct.unpack(">HHH", trns[:6]) if colortype == 2 and len(trns) >= 6 else None
    img = Img(width, height)
    bpp_filter = max(1, (bits_per_pixel + 7) // 8)
    offset = 0
    for (x0, y0, xs, ys), (pw, ph, rb) in zip(passes, pass_dims):
        if pw == 0 or ph == 0:
            continue
        rows = _unfilter(raw[offset:offset + ph * (1 + rb)], rb, ph, bpp_filter)
        offset += ph * (1 + rb)
        for iy in range(ph):
            y = y0 + iy * ys
            row = rows[iy * rb:(iy + 1) * rb]
            for ix in range(pw):
                x = x0 + ix * xs
                if bitdepth == 16:
                    base = ix * channels * 2
                    samples = struct.unpack_from(">" + "H" * channels, row, base)
                elif bitdepth == 8:
                    base = ix * channels
                    samples = tuple(row[base:base + channels])
                else:  # sub-byte gray/palette: one channel, MSB-packed
                    per_byte = 8 // bitdepth
                    byte = row[ix // per_byte]
                    shift = 8 - bitdepth * (ix % per_byte + 1)
                    samples = ((byte >> shift) & ((1 << bitdepth) - 1),)
                _store_rgba(img, x, y, samples, colortype, bitdepth, palette, trns, trns_gray, trns_rgb)
    return img


# ---------------------------------------------------------------------------
# PNG encoding (RGBA8, filter 0)
# ---------------------------------------------------------------------------

def _png_chunk(ctype: bytes, data: bytes) -> bytes:
    return (struct.pack(">I", len(data)) + ctype + data
            + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF))


def write_png(img: Img, path: Path) -> None:
    raw = bytearray()
    stride = img.w * 4
    for y in range(img.h):
        raw.append(0)
        raw += img.px[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", img.w, img.h, 8, 6, 0, 0, 0)
    path.write_bytes(
        PNG_SIGNATURE
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + _png_chunk(b"IEND", b"")
    )


# ---------------------------------------------------------------------------
# Resizing: area-average downscale, Lanczos-3 upscale (channels independent,
# matching the previous Pillow behaviour for these opaque-photo sprites)
# ---------------------------------------------------------------------------

def _axis_spans(src_len: int, dst_len: int):
    if src_len == dst_len:
        return [(i, [1.0]) for i in range(dst_len)]
    spans = []
    if dst_len < src_len:  # area average
        scale = src_len / dst_len
        for d in range(dst_len):
            lo = d * scale
            hi = lo + scale
            i0 = int(math.floor(lo))
            i1 = min(src_len, int(math.ceil(hi)))
            wts = [min(hi, i + 1) - max(lo, i) for i in range(i0, i1)]
            total = sum(wts)
            spans.append((i0, [w / total for w in wts]))
        return spans

    def lanczos(x: float) -> float:
        if x == 0.0:
            return 1.0
        if abs(x) >= 3.0:
            return 0.0
        return (math.sin(math.pi * x) / (math.pi * x)) * (math.sin(math.pi * x / 3.0) / (math.pi * x / 3.0))

    scale = src_len / dst_len
    for d in range(dst_len):
        center = (d + 0.5) * scale - 0.5
        i0 = max(0, math.ceil(center - 3.0))
        i1 = min(src_len - 1, math.floor(center + 3.0))
        wts = [lanczos(i - center) for i in range(i0, i1 + 1)]
        total = sum(wts) or 1.0
        spans.append((i0, [w / total for w in wts]))
    return spans


def _clamp8(v: float) -> int:
    iv = int(v + 0.5)
    return 0 if iv < 0 else (255 if iv > 255 else iv)


def resize(img: Img, dw: int, dh: int) -> Img:
    if dw == img.w and dh == img.h:
        return img.copy()
    xs = _axis_spans(img.w, dw)
    tmp = [0.0] * (dw * img.h * 4)
    src = img.px
    for y in range(img.h):
        srow = y * img.w * 4
        drow = y * dw * 4
        for dx, (i0, wts) in enumerate(xs):
            r = g = b = a = 0.0
            base = srow + i0 * 4
            for k, w in enumerate(wts):
                o = base + k * 4
                r += w * src[o]
                g += w * src[o + 1]
                b += w * src[o + 2]
                a += w * src[o + 3]
            o = drow + dx * 4
            tmp[o] = r
            tmp[o + 1] = g
            tmp[o + 2] = b
            tmp[o + 3] = a
    ys = _axis_spans(img.h, dh)
    out = Img(dw, dh)
    dst = out.px
    for dy, (j0, wts) in enumerate(ys):
        drow = dy * dw * 4
        for x in range(dw):
            r = g = b = a = 0.0
            for k, w in enumerate(wts):
                o = ((j0 + k) * dw + x) * 4
                r += w * tmp[o]
                g += w * tmp[o + 1]
                b += w * tmp[o + 2]
                a += w * tmp[o + 3]
            o = drow + x * 4
            dst[o] = _clamp8(r)
            dst[o + 1] = _clamp8(g)
            dst[o + 2] = _clamp8(b)
            dst[o + 3] = _clamp8(a)
    return out


# ---------------------------------------------------------------------------
# Ellipse raster helpers (continuous coords; pixel centres at +0.5)
# ---------------------------------------------------------------------------

def _ellipse_span(cx: float, cy: float, rx: float, ry: float, y: int):
    dy = (y + 0.5 - cy) / ry
    if dy <= -1.0 or dy >= 1.0:
        return None
    half = rx * math.sqrt(max(0.0, 1.0 - dy * dy))
    x0 = math.ceil(cx - half - 0.5)
    x1 = math.floor(cx + half - 0.5)
    return (x0, x1) if x0 <= x1 else None


def _fill_ellipse(img: Img, cx: float, cy: float, rx: float, ry: float, rgba: bytes) -> None:
    y_lo = max(0, int(math.floor(cy - ry)))
    y_hi = min(img.h - 1, int(math.ceil(cy + ry)))
    for y in range(y_lo, y_hi + 1):
        span = _ellipse_span(cx, cy, rx, ry, y)
        if span is None:
            continue
        x0 = max(0, span[0])
        x1 = min(img.w - 1, span[1])
        if x0 > x1:
            continue
        start = (y * img.w + x0) * 4
        img.px[start:start + (x1 - x0 + 1) * 4] = rgba * (x1 - x0 + 1)


def _ring_ellipse(img: Img, cx: float, cy: float, rx: float, ry: float, width: float, rgba: bytes) -> None:
    y_lo = max(0, int(math.floor(cy - ry)))
    y_hi = min(img.h - 1, int(math.ceil(cy + ry)))
    for y in range(y_lo, y_hi + 1):
        outer = _ellipse_span(cx, cy, rx, ry, y)
        if outer is None:
            continue
        inner = _ellipse_span(cx, cy, rx - width, ry - width, y)
        segments = []
        if inner is None:
            segments.append(outer)
        else:
            if outer[0] < inner[0]:
                segments.append((outer[0], inner[0] - 1))
            if inner[1] < outer[1]:
                segments.append((inner[1] + 1, outer[1]))
        for (x0, x1) in segments:
            x0 = max(0, x0)
            x1 = min(img.w - 1, x1)
            if x0 > x1:
                continue
            start = (y * img.w + x0) * 4
            img.px[start:start + (x1 - x0 + 1) * 4] = rgba * (x1 - x0 + 1)


def _paste_scaled(canvas: Img, sprite: Img, dx0: int, dy0: int, dw: int, dh: int) -> None:
    """Nearest-neighbour scaled src-over composite of sprite into canvas."""
    sw, sh = sprite.w, sprite.h
    sp = sprite.px
    cp = canvas.px
    cw = canvas.w
    scale_x = sw / dw
    scale_y = sh / dh
    for dy in range(dh):
        cy = dy0 + dy
        if cy < 0 or cy >= canvas.h:
            continue
        sy = int((dy + 0.5) * scale_y)
        if sy >= sh:
            sy = sh - 1
        srow = sy * sw * 4
        drow = cy * cw * 4
        for dx in range(dw):
            cx = dx0 + dx
            if cx < 0 or cx >= cw:
                continue
            sx = int((dx + 0.5) * scale_x)
            if sx >= sw:
                sx = sw - 1
            so = srow + sx * 4
            sa = sp[so + 3]
            if sa == 0:
                continue
            do = drow + cx * 4
            if sa == 255:
                cp[do:do + 4] = sp[so:so + 4]
                continue
            da = cp[do + 3]
            saf = sa / 255.0
            daf = da / 255.0
            oa = saf + daf * (1.0 - saf)
            if oa <= 0.0:
                cp[do:do + 4] = b"\x00\x00\x00\x00"
                continue
            inv = 1.0 - saf
            cp[do] = _clamp8((sp[so] * saf + cp[do] * daf * inv) / oa)
            cp[do + 1] = _clamp8((sp[so + 1] * saf + cp[do + 1] * daf * inv) / oa)
            cp[do + 2] = _clamp8((sp[so + 2] * saf + cp[do + 2] * daf * inv) / oa)
            cp[do + 3] = _clamp8(oa * 255.0)


# ---------------------------------------------------------------------------
# 5x7 bitmap font for generated-initials fallback avatars
# ---------------------------------------------------------------------------

FONT_5X7 = {
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01110", "10001", "10000", "10000", "10000", "10001", "01110"),
    "D": ("11110", "10001", "10001", "10001", "10001", "10001", "11110"),
    "E": ("11111", "10000", "10000", "11110", "10000", "10000", "11111"),
    "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
    "G": ("01110", "10001", "10000", "10111", "10001", "10001", "01111"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("01110", "00100", "00100", "00100", "00100", "00100", "01110"),
    "J": ("00111", "00010", "00010", "00010", "00010", "10010", "01100"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10101", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "Q": ("01110", "10001", "10001", "10001", "10101", "10010", "01101"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "V": ("10001", "10001", "10001", "10001", "10001", "01010", "00100"),
    "W": ("10001", "10001", "10001", "10101", "10101", "11011", "10001"),
    "X": ("10001", "01010", "00100", "00100", "00100", "01010", "10001"),
    "Y": ("10001", "01010", "00100", "00100", "00100", "00100", "00100"),
    "Z": ("11111", "00001", "00010", "00100", "01000", "10000", "11111"),
    "0": ("01110", "10001", "10011", "10101", "11001", "10001", "01110"),
    "1": ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    "2": ("01110", "10001", "00001", "00110", "01000", "10000", "11111"),
    "3": ("11111", "00010", "00100", "00010", "00001", "10001", "01110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
    "5": ("11111", "10000", "11110", "00001", "00001", "10001", "01110"),
    "6": ("00110", "01000", "10000", "11110", "10001", "10001", "01110"),
    "7": ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    "8": ("01110", "10001", "10001", "01110", "10001", "10001", "01110"),
    "9": ("01110", "10001", "10001", "01111", "00001", "00010", "01100"),
    "?": ("01110", "10001", "00001", "00110", "00100", "00000", "00100"),
}


def _draw_text(img: Img, text: str, cx: float, cy: float, scale: int, rgba: bytes) -> None:
    if not text:
        return
    units_w = len(text) * 6 - 1
    x0 = round(cx - units_w * scale / 2)
    y0 = round(cy - 7 * scale / 2)
    for ci, ch in enumerate(text):
        glyph = FONT_5X7.get(ch, FONT_5X7["?"])
        gx0 = x0 + ci * 6 * scale
        for gy, row in enumerate(glyph):
            # coalesce horizontal runs of set bits
            run_start = None
            for gx in range(6):
                on = gx < 5 and row[gx] == "1"
                if on and run_start is None:
                    run_start = gx
                if not on and run_start is not None:
                    px0 = gx0 + run_start * scale
                    px1 = gx0 + gx * scale - 1
                    for yy in range(y0 + gy * scale, y0 + (gy + 1) * scale):
                        if 0 <= yy < img.h:
                            lo = max(0, px0)
                            hi = min(img.w - 1, px1)
                            if lo <= hi:
                                start = (yy * img.w + lo) * 4
                                img.px[start:start + (hi - lo + 1) * 4] = rgba * (hi - lo + 1)
                    run_start = None


# ---------------------------------------------------------------------------
# Avatars
# ---------------------------------------------------------------------------

def circular_avatar(data: bytes) -> Img:
    source = decode_png(data)
    side = min(source.w, source.h)
    left = (source.w - side) // 2
    top = (source.h - side) // 2
    square = Img(side, side)
    for y in range(side):
        srow = ((top + y) * source.w + left) * 4
        square.px[y * side * 4:(y + 1) * side * 4] = source.px[srow:srow + side * 4]
    image = resize(square, AVATAR_PX * 2, AVATAR_PX * 2)
    # Circular mask: zero alpha outside the inscribed ellipse.
    cx = cy = image.w / 2
    for y in range(image.h):
        span = _ellipse_span(cx, cy, cx, cy, y)
        row0 = y * image.w * 4
        if span is None:
            image.px[row0:row0 + image.w * 4:4] = b"\x00" * image.w
            continue
        x0, x1 = span
        for x in range(0, max(0, x0)):
            image.px[row0 + x * 4 + 3] = 0
        for x in range(min(image.w - 1, x1) + 1, image.w):
            image.px[row0 + x * 4 + 3] = 0
    return image


def fallback_avatar(login: str) -> Img:
    image = Img(AVATAR_PX * 2, AVATAR_PX * 2)
    half = image.w / 2
    _fill_ellipse(image, half, half, half, half, bytes((*RING_RGB, 255)))
    parts = [part for part in re.split(r"[-_\s]+", login) if part]
    initials = "".join(part[0] for part in parts[:2]).upper() or "?"
    _draw_text(image, initials, half, half, 11, b"\xff\xff\xff\xff")
    return image


def load_avatar(author: dict, cache_dir: Path, offline: bool) -> tuple[str, Img, bool]:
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


def load_avatars(authors: list[dict], cache_dir: Path, offline: bool) -> dict[str, Img]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    avatars: dict[str, Img] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(load_avatar, author, cache_dir, offline): author for author in authors}
        for future in as_completed(futures):
            login, image, _ = future.result()
            avatars[login] = image
    return avatars


def render_frame(
    authors: list[dict],
    avatars: dict[str, Img],
    width: int,
    height: int,
    frame_index: int | None = None,
    frame_count: int = DEFAULT_FRAMES,
) -> Img:
    canvas = Img(width, height)
    for index, author in enumerate(authors):
        column, row = index % COLUMNS, index // COLUMNS
        cx = PADDING_PX + column * (AVATAR_PX + GAP_PX) + AVATAR_PX // 2
        cy = PADDING_PX + row * (AVATAR_PX + GAP_PX) + AVATAR_PX // 2
        wave = 0.0
        if frame_index is not None:
            wave = math.sin(2 * math.pi * (frame_index / frame_count - index * 0.045))
        size = max(16, round(AVATAR_PX * (1 + 0.035 * wave)))
        sprite = avatars[author["login"]]
        x, y = cx - size // 2, cy - size // 2
        ring = RING_RGB
        if frame_index is not None:
            amount = (wave + 1) / 2
            ring = tuple(round(a + (b - a) * amount) for a, b in zip(ring, RING_RGB_HI))
        _ring_ellipse(canvas, x + size / 2, y + size / 2, size / 2 + 4, size / 2 + 4, 3, bytes((*ring, 210)))
        _paste_scaled(canvas, sprite, x, y, size, size)
    return canvas


# ---------------------------------------------------------------------------
# GIF: median-cut quantization (one shared palette) + LZW encoding.
# Palette index 255 is reserved for binary transparency (alpha < 128).
# ---------------------------------------------------------------------------

def _quantize(frames: list[Img], target: int = 255):
    hist: dict[int, list[int]] = {}
    for fr in frames:
        px = fr.px
        for i in range(0, len(px), 4):
            if px[i + 3] < 128:
                continue
            r, g, b = px[i], px[i + 1], px[i + 2]
            key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
            entry = hist.get(key)
            if entry is None:
                hist[key] = [1, r, g, b]
            else:
                entry[0] += 1
                entry[1] += r
                entry[2] += g
                entry[3] += b
    if not hist:
        return [], {}
    comp = {k: ((k >> 10) & 31, (k >> 5) & 31, k & 31) for k in hist}
    boxes = [list(hist.keys())]

    def box_stats(keys):
        population = 0
        mins = [32, 32, 32]
        maxs = [-1, -1, -1]
        for k in keys:
            population += hist[k][0]
            c = comp[k]
            for ch in range(3):
                if c[ch] < mins[ch]:
                    mins[ch] = c[ch]
                if c[ch] > maxs[ch]:
                    maxs[ch] = c[ch]
        ranges = [maxs[ch] - mins[ch] for ch in range(3)]
        return population, ranges

    while len(boxes) < target:
        best_i = -1
        best_score = None
        best_ranges = None
        for bi, keys in enumerate(boxes):
            if len(keys) < 2:
                continue
            population, ranges = box_stats(keys)
            score = (population, max(ranges))
            if best_score is None or score > best_score:
                best_i, best_score, best_ranges = bi, score, ranges
        if best_i < 0:
            break
        keys = boxes.pop(best_i)
        channel = best_ranges.index(max(best_ranges))
        keys.sort(key=lambda k: comp[k][channel])
        total = sum(hist[k][0] for k in keys)
        acc = 0
        split = len(keys) // 2
        for i, k in enumerate(keys):
            acc += hist[k][0]
            if acc >= (total + 1) // 2:
                split = i + 1
                break
        split = max(1, min(len(keys) - 1, split))
        boxes.append(keys[:split])
        boxes.append(keys[split:])
    palette: list[tuple[int, int, int]] = []
    cmap: dict[int, int] = {}
    for keys in boxes:
        population = 0
        sr = sg = sb = 0
        for k in keys:
            e = hist[k]
            population += e[0]
            sr += e[1]
            sg += e[2]
            sb += e[3]
        idx = len(palette)
        palette.append((sr // population, sg // population, sb // population))
        for k in keys:
            cmap[k] = idx
    return palette, cmap


def _frame_indices(frame: Img, cmap: dict[int, int]) -> bytearray:
    px = frame.px
    out = bytearray(frame.w * frame.h)
    for p in range(frame.w * frame.h):
        i = p * 4
        if px[i + 3] < 128:
            out[p] = 255
        else:
            out[p] = cmap[((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3)]
    return out


def _lzw_encode(indices: bytes, min_code_size: int = 8) -> bytes:
    clear = 1 << min_code_size
    eoi = clear + 1
    out = bytearray()
    acc = 0
    acc_bits = 0
    code_size = min_code_size + 1
    next_code = eoi + 1
    table: dict[tuple[int, int], int] = {}

    def emit(code: int) -> None:
        nonlocal acc, acc_bits
        acc |= code << acc_bits
        acc_bits += code_size
        while acc_bits >= 8:
            out.append(acc & 0xFF)
            acc >>= 8
            acc_bits -= 8

    emit(clear)
    old: int | None = None
    for byte in indices:
        if old is None:
            old = byte
            continue
        key = (old, byte)
        existing = table.get(key)
        if existing is not None:
            old = existing
            continue
        emit(old)
        if next_code < 4096:
            table[key] = next_code
            next_code += 1
            if next_code - 1 >= (1 << code_size) and code_size < 12:
                code_size += 1
        else:
            emit(clear)
            table.clear()
            next_code = eoi + 1
            code_size = min_code_size + 1
        old = byte
    if old is not None:
        emit(old)
    emit(eoi)
    if acc_bits:
        out.append(acc & 0xFF)
    return bytes(out)


def write_gif(frames: list[Img], palette: list[tuple[int, int, int]], cmap: dict[int, int],
              path: Path, duration_ms: int) -> None:
    width, height = frames[0].w, frames[0].h
    delay_cs = max(2, round(duration_ms / 10))
    pal = list(palette) + [(0, 0, 0)] * (255 - len(palette))
    out = bytearray()
    out += b"GIF89a"
    out += struct.pack("<HHBBB", width, height, 0xF7, 0, 0)
    for (r, g, b) in pal:
        out += bytes((r, g, b))
    out += b"\x00\x00\x00"  # reserved transparent index 255
    out += b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00"
    for frame in frames:
        out += b"\x21\xf9\x04\x09" + struct.pack("<H", delay_cs) + b"\xff\x00"
        out += b"\x2c" + struct.pack("<HHHHB", 0, 0, width, height, 0)
        out.append(8)
        data = _lzw_encode(bytes(_frame_indices(frame, cmap)))
        for i in range(0, len(data), 255):
            chunk = data[i:i + 255]
            out.append(len(chunk))
            out += chunk
        out.append(0)
    out.append(0x3B)
    path.write_bytes(bytes(out))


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
    avatars_2x = load_avatars(authors, args.cache_dir, args.offline)
    # Circular sprites are produced at 2x; the grid draws them at 1x, so
    # downscale once here (area-average) and let frames nearest-scale the
    # remaining +-3.5% wave from the 1x sprite.
    avatars = {login: resize(image, AVATAR_PX, AVATAR_PX) for login, image in avatars_2x.items()}
    args.output_dir.mkdir(parents=True, exist_ok=True)

    static = render_frame(authors, avatars, width, height)
    write_png(static, args.output_dir / "contributors.png")

    frames = [render_frame(authors, avatars, width, height, i, args.frames) for i in range(args.frames)]
    palette, cmap = _quantize(frames, target=255)
    gif_path = args.output_dir / "contributors.gif"
    write_gif(frames, palette, cmap, gif_path, args.duration)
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

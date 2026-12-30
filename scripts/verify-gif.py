#!/usr/bin/env python3
"""Render assets/verify-demo.gif and a static PNG from real verify output.

Requires Pillow (pip install pillow); not part of the npm tarball.
Run from the repo root: python3 scripts/verify-gif.py

The faults are scripted, but every row and verdict comes from the shipped
``quasnooze verify`` implementation. The animation is a terminal preview, not
a recording of a model or a physical tool run.
"""
import os
import subprocess
from PIL import Image, ImageDraw, ImageFont

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = f"{REPO}/assets/verify-demo.gif"
STATIC_OUT = f"{REPO}/assets/verify-demo.png"

raw = subprocess.run(
    ["node", "scripts/verify-demo.js"], cwd=REPO,
    capture_output=True, text=True, check=True,
).stdout
lines = [ln.rstrip() for ln in raw.splitlines()]
while lines and not lines[0].strip():
    lines.pop(0)
while lines and not lines[-1].strip():
    lines.pop()

header = lines[:6]          # title, blank, subtitle, blank, column header, separator
rows = lines[6:-3]          # 20 fault rows
footer = lines[-2:]         # summary + p95 lines
assert len(rows) == 20, f"expected 20 rows, got {len(rows)}: {rows[:2]}"

col_header = header[4]
c_exp = col_header.index("Expected")
c_got = col_header.index("Got")
c_verdict = col_header.index("Verdict")

# A wide, short terminal is easier to read at GitHub's content width than the
# old nearly-square frame. The final PNG is the same frame without animation.
W, H = 1200, 880
BG = (8, 13, 25)          # #080d19
PANEL = (13, 21, 38)      # #0d1526
BORDER = (43, 59, 85)     # visible on both light and dark GitHub
TEXT = (230, 237, 243)
DIM = (168, 187, 206)
TEAL = (52, 211, 153)     # verified
RED = (248, 113, 113)     # contradicted
AMBER = (251, 191, 36)    # unverified
CYAN = (110, 231, 249)
PROMPT = (52, 211, 153)

FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
font = ImageFont.truetype(FONT_PATH, 18)
font_bold = ImageFont.truetype(FONT_BOLD, 18)
font_small = ImageFont.truetype(FONT_PATH, 15)
font_title = ImageFont.truetype(FONT_BOLD, 22)
font_summary = ImageFont.truetype(FONT_BOLD, 20)
font_footer = ImageFont.truetype(FONT_PATH, 14)
char_w = font.getlength("M")

PAD = 42
line_h = 25
command_y = 82
header_y = 130
rows_y = 250


def base_frame():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([14, 14, W - 14, H - 14], radius=16, fill=PANEL, outline=BORDER, width=2)
    for i, color in enumerate([(248, 113, 113), (251, 191, 36), TEAL]):
        x = 34 + i * 24
        d.ellipse([x, 30, x + 13, 43], fill=color)
    d.text((118, 27), "quasnooze verify — 20 injected faults", font=font_small, fill=DIM)
    d.text((820, 27), "SCRIPTED FAULTS · REAL VERIFIER", font=font_small, fill=DIM)
    d.line([14, 60, W - 14, 60], fill=BORDER, width=1)
    return img, d


def draw_command(d, command, cursor=False):
    d.text((PAD, command_y), "$", font=font_bold, fill=PROMPT)
    d.text((PAD + 24, command_y), command, font=font, fill=TEXT)
    if cursor:
        cx = PAD + 24 + len(command) * char_w
        d.rectangle([cx, command_y + 2, cx + 10, command_y + 21], fill=CYAN)


def draw_header(d):
    d.text((PAD, header_y), header[0].strip(), font=font_title, fill=CYAN)
    d.text((PAD, header_y + 32), header[2].strip(), font=font_small, fill=DIM)
    # Keep the two leading spaces: rows and column labels must share a grid.
    d.text((PAD, header_y + 75), header[4], font=font_bold, fill=TEXT)
    d.line([PAD, rows_y - 12, W - PAD, rows_y - 12], fill=BORDER, width=1)


def draw_row(d, y, line):
    status = line[c_got:c_verdict].strip()
    color = TEAL if status == "verified" else RED if status == "contradicted" else AMBER
    d.text((PAD, y), line[:c_exp].rstrip(), font=font, fill=TEXT)
    d.text((PAD + c_exp * char_w, y), line[c_exp:c_got].strip(), font=font, fill=DIM)
    d.text((PAD + c_got * char_w, y), status, font=font_bold, fill=color)
    d.text((PAD + c_verdict * char_w, y), line[c_verdict:].strip(), font=font_bold, fill=color)


frames = []  # (image, duration_ms)


def snapshot(img):
    return img.copy()


# 1) Type the real command, then hold it long enough to read.
command = "quasnooze verify"
img, d = base_frame()
draw_command(d, "")
frames.append((snapshot(img), 550))
for i in range(1, len(command) + 1):
    img, d = base_frame()
    draw_command(d, command[:i], cursor=True)
    frames.append((snapshot(img), 80))
img, d = base_frame()
draw_command(d, command)
frames.append((snapshot(img), 380))

# 2) Show the real header and column labels.
img, d = base_frame()
draw_command(d, command)
draw_header(d)
frames.append((snapshot(img), 550))

# 3) Reveal the 20 real fault rows one at a time.
y = rows_y
for line in rows:
    draw_row(d, y, line)
    y += line_h
    frames.append((snapshot(img), 190))

# 4) Show the real summary and timing footnote, then hold for reading.
y += 18
d.text((PAD, y), footer[0].strip(), font=font_summary, fill=CYAN)
y += 34
d.text((PAD, y), footer[1].strip(), font=font_footer, fill=DIM)
frames.append((snapshot(img), 420))
frames.append((snapshot(img), 2800))

# The static alternative is useful for reduced-motion readers and as a fallback
# when a Markdown renderer does not animate GIFs.
frames[-2][0].save(STATIC_OUT, optimize=True)
images = [frame for frame, _ in frames]
durations = [ms for _, ms in frames]
palette = images[0].quantize(colors=128)
animation = [image.quantize(palette=palette, dither=Image.Dither.NONE) for image in images]
animation[0].save(
    OUT, save_all=True, append_images=animation[1:], duration=durations,
    loop=0, optimize=True, disposal=1,
)
print(f"frames={len(frames)} total={sum(durations) / 1000:.1f}s -> {OUT}")
print(f"static frame -> {STATIC_OUT}")

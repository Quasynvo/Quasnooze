#!/usr/bin/env python3
"""Render assets/verify-demo.gif from the REAL `quasnooze verify` output.

Requires Pillow (pip install pillow); not part of the npm tarball.
Run from the repo root: python3 scripts/verify-gif.py
"""
import subprocess, sys
from PIL import Image, ImageDraw, ImageFont

import os
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = f"{REPO}/assets/verify-demo.gif"
FRAME_PNG = "/tmp/verify-gif-final.png"

raw = subprocess.run(
    ["node", "scripts/verify-demo.js"], cwd=REPO,
    capture_output=True, text=True, check=True,
).stdout
lines = [ln.rstrip() for ln in raw.splitlines()]
# Drop leading/trailing blank lines from the script's framing.
while lines and not lines[0].strip():
    lines.pop(0)
while lines and not lines[-1].strip():
    lines.pop()

header = lines[:6]          # title, blank, subtitle, blank, col header, separator
rows = lines[6:-3]          # 20 fault rows (blank line, then footer)
footer = lines[-2:]         # summary + p95 lines
assert len(rows) == 20, f"expected 20 rows, got {len(rows)}: {rows[:2]}"

col_header = header[4]
c_exp = col_header.index("Expected")
c_got = col_header.index("Got")
c_verdict = col_header.index("Verdict")

W, H = 980, 980
BG = (8, 13, 25)          # #080d19 (README badge ground)
PANEL = (13, 21, 38)      # #0d1526
BORDER = (30, 58, 95)     # #1e3a5f
TEXT = (230, 237, 243)
DIM = (139, 152, 169)
TEAL = (52, 211, 153)     # verified
RED = (248, 113, 113)     # contradicted
AMBER = (251, 191, 36)    # unverified
CYAN = (110, 231, 249)    # accents / final summary
PROMPT = (52, 211, 153)

FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
font = ImageFont.truetype(FONT_PATH, 18)
font_bold = ImageFont.truetype(FONT_BOLD, 18)
font_small = ImageFont.truetype(FONT_PATH, 15)

PAD = 36
line_h = 27
top = 92  # below title bar

def base_frame():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([14, 14, W - 14, H - 14], radius=14, fill=PANEL, outline=BORDER, width=2)
    # title bar dots + label
    for i, c in enumerate([(248, 113, 113), (251, 191, 36), TEAL]):
        x = 34 + i * 24
        d.ellipse([x, 30, x + 13, 43], fill=c)
    d.text((118, 28), "quasnooze verify — 20 injected faults", font=font_small, fill=DIM)
    d.line([14, 62, W - 14, 62], fill=BORDER, width=1)
    return img, d

def draw_row(d, y, line):
    status = line[c_got:c_verdict].strip()
    color = TEAL if status == "verified" else RED if status == "contradicted" else AMBER
    d.text((PAD, y), line[:c_exp].rstrip(), font=font, fill=TEXT)
    d.text((PAD + c_exp * 10.82, y), line[c_exp:c_got].strip(), font=font, fill=DIM)
    d.text((PAD + c_got * 10.82, y), status, font=font_bold, fill=color)
    d.text((PAD + c_verdict * 10.82, y), line[c_verdict:].strip(), font=font_bold, fill=color)

frames = []  # (image, duration_ms)

def snapshot(img):
    return img.copy()

# 1) typing the command, char by char
command = "quasnooze verify"
img, d = base_frame()
d.text((PAD, top), "$", font=font_bold, fill=PROMPT)
frames.append((snapshot(img), 650))  # opening hold on an empty prompt
for i in range(1, len(command) + 1):
    img, d = base_frame()
    d.text((PAD, top), "$", font=font_bold, fill=PROMPT)
    d.text((PAD + 22, top), command[:i], font=font, fill=TEXT)
    # block cursor after typed text
    cx = PAD + 22 + i * 10.82
    d.rectangle([cx, top + 2, cx + 10, top + 22], fill=CYAN)
    frames.append((snapshot(img), 95))
# pause on the finished command
img, d = base_frame()
d.text((PAD, top), "$", font=font_bold, fill=PROMPT)
d.text((PAD + 22, top), command, font=font, fill=TEXT)
frames.append((snapshot(img), 420))

# 2) header block appears
y = top + line_h * 2
for ln in header:
    if ln.strip():
        d.text((PAD, y), ln, font=font_bold if ln == header[0] else font,
               fill=CYAN if ln == header[0] else (DIM if ln == header[1] else TEXT))
    y += line_h
frames.append((snapshot(img), 650))

# 3) rows reveal one by one
for ln in rows:
    draw_row(d, y, ln)
    y += line_h
    frames.append((snapshot(img), 250))

# 4) footer summary
y += 6
for j, ln in enumerate(footer):
    d.text((PAD, y), ln.strip(), font=font_bold if j == 0 else font,
           fill=CYAN if j == 0 else DIM)
    y += line_h
frames.append((snapshot(img), 420))
# final hold (loop point)
frames.append((snapshot(img), 3400))

frames[-2][0].save(FRAME_PNG)

images = [f for f, _ in frames]
durations = [ms for _, ms in frames]
images[0].save(
    OUT, save_all=True, append_images=images[1:], duration=durations,
    loop=0, optimize=True,
)
total = sum(durations) / 1000
print(f"frames={len(frames)} total={total:.1f}s -> {OUT}")

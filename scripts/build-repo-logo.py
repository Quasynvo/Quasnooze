"""Build the selected Quasnooze Speech Bubble repository logo.

Developer-only asset build: Python 3, Pillow is not required for this script,
fontTools converts the wordmark to paths, and @resvg/resvg-js renders the PNG
from the exact SVG. Set RESVG_MODULE if the renderer is installed somewhere
other than the normal Node module resolution path.
"""
from pathlib import Path
import os
import subprocess

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'assets'
FONT_PATH = Path(os.environ.get('QUASNOOZE_FONT', '/tmp/SpaceGrotesk-Variable.ttf'))
if not FONT_PATH.exists():
    FONT_PATH = Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')

INK = '#F5F8FF'
CANVAS = '#080D19'
GLASS = '#111D30'
BORDER = '#2B3B55'
CYAN = '#6EE7F9'
VIOLET = '#A78BFA'
MUTED = '#9BEAF2'


def text_paths(value, x, baseline, size, fill, tracking=0):
    """Return a self-contained SVG group of font outlines, not font text."""
    from fontTools.ttLib import TTFont
    from fontTools.varLib.instancer import instantiateVariableFont
    from fontTools.pens.svgPathPen import SVGPathPen

    font = TTFont(FONT_PATH)
    if 'fvar' in font:
        font = instantiateVariableFont(font, {'wght': 700})
    cmap = font.getBestCmap()
    glyphs = font.getGlyphSet()
    metrics = font['hmtx']
    upm = font['head'].unitsPerEm
    scale = size / upm
    cursor = 0.0
    paths = []
    for char in value:
        glyph_name = cmap.get(ord(char))
        if glyph_name is None:
            raise ValueError(f'Font has no glyph for {char!r}')
        advance = metrics[glyph_name][0]
        if char != ' ':
            pen = SVGPathPen(glyphs)
            glyphs[glyph_name].draw(pen)
            commands = pen.getCommands()
            if commands:
                paths.append(f'<path d="{commands}" transform="translate({cursor:.3f} 0)"/>')
        cursor += advance + (tracking / scale if tracking else 0)
    return (
        f'<g transform="translate({x} {baseline}) scale({scale:.8f} {-scale:.8f})" fill="{fill}">'
        + ''.join(paths) + '</g>'
    )


def speech_mark():
    """A transparent speech mark in a 512×512 design coordinate system."""
    bars = []
    for x, height, color in [
        (140, 64, INK),
        (200, 132, CYAN),
        (260, 184, INK),
        (320, 104, VIOLET),
    ]:
        bars.append(
            f'<rect x="{x}" y="{230-height/2:g}" width="28" height="{height}" rx="14" fill="{color}"/>'
        )
    return (
        f'<path d="M140 350L140 458L250 380Z" fill="{GLASS}" stroke="{CYAN}" stroke-width="5" stroke-linejoin="round"/>'
        f'<rect x="80" y="80" width="330" height="300" rx="72" fill="{GLASS}" stroke="{CYAN}" stroke-width="5"/>'
        f'<path d="M140 405L140 458L185 425Z" fill="{CYAN}"/>'
        + ''.join(bars)
    )


def mark_group(x, y, scale):
    return f'<g transform="translate({x} {y}) scale({scale})">{speech_mark()}</g>'


def lockup_svg():
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300" viewBox="0 0 1200 300" role="img" aria-labelledby="title desc">
<title id="title">Quasnooze — Fluid Motion Voice Engine</title>
<desc id="desc">A rounded speech bubble containing a compact voice waveform beside the Quasnooze wordmark. Local-first, verification-first.</desc>
<rect x="1" y="1" width="1198" height="298" rx="28" fill="{CANVAS}" stroke="{BORDER}" stroke-width="2"/>
{mark_group(45, 20, .55)}
{text_paths('Quasnooze', 320, 155, 100, INK)}
{text_paths('FLUID MOTION VOICE ENGINE', 325, 220, 24, MUTED, tracking=1.5)}
</svg>'''


def mark_svg():
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-labelledby="title desc">
<title id="title">Quasnooze speech mark</title>
<desc id="desc">A rounded speech bubble with a compact voice waveform. This is the assistant mark, not the Quasynvo organization Q.</desc>
<rect x="16" y="16" width="480" height="480" rx="112" fill="{CANVAS}" stroke="{BORDER}" stroke-width="4"/>
{speech_mark()}
</svg>'''


def render_png(svg_path, png_path, width):
    """Render the exact SVG using resvg; no separate raster artwork is needed."""
    module = os.environ.get('RESVG_MODULE', '@resvg/resvg-js')
    script = r'''
const fs = require('fs');
const { Resvg } = require(process.env.RESVG_MODULE || '@resvg/resvg-js');
const source = fs.readFileSync(process.env.SVG_INPUT, 'utf8');
const renderer = new Resvg(source, { fitTo: { mode: 'width', value: Number(process.env.SVG_WIDTH) } });
fs.writeFileSync(process.env.SVG_OUTPUT, renderer.render().asPng());
'''
    env = {
        **os.environ,
        'RESVG_MODULE': module,
        'SVG_INPUT': str(svg_path),
        'SVG_OUTPUT': str(png_path),
        'SVG_WIDTH': str(width),
    }
    subprocess.run(['node', '-e', script], env=env, check=True)


def build():
    lockup = ASSETS / 'quasnooze-logo.svg'
    mark = ASSETS / 'quasnooze-speech-mark.svg'
    lockup.write_text(lockup_svg())
    mark.write_text(mark_svg())
    render_png(lockup, ASSETS / 'quasnooze-logo.png', 1200)
    render_png(mark, ASSETS / 'quasnooze-speech-mark.png', 512)
    print('Built selected Speech Bubble lockup and icon mark in', ASSETS)


if __name__ == '__main__':
    build()

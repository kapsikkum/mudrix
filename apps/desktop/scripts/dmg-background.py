#!/usr/bin/env python3
"""Draws the background of the macOS disk image window in Mudrix's colours.

    python3 apps/desktop/scripts/dmg-background.py apps/desktop/src-tauri/dmg/background.png 1
    python3 apps/desktop/scripts/dmg-background.py apps/desktop/src-tauri/dmg/background@2x.png 2

Needs Pillow. The window is 660x420 points with the app at (170, 200) and Applications at (490, 200),
the same numbers as dmg-settings.py. The label chips sit under the two icons so Finder's dark label
text stays readable on the dark background. The font is the first one found of MUDRIX_DMG_FONT,
SF Pro (macOS) and Noto Sans; the PNGs in the repository were drawn with Noto Sans Medium.
"""

import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 660, 420
APP = (170, 200)
FOLDER = (490, 200)
TEXT = "Drag Mudrix to Applications to install"
# Drawn larger and scaled down, which smooths every edge
SUPERSAMPLE = 4

BACKGROUND = 0x1A1B1E  # the app window's background
# Mud mound tones, from the logo (apps/web/public/assets/images/logo.svg)
MUD_LIGHT = 0xCFA170
MUD = 0xB58459
MUD_MID = 0x9A6F47
MUD_DARK = 0x644427
CHIP = 0xEEE6DC
TEXT_COLOUR = (0xE4, 0xDC, 0xD2, 230)

FONTS = [
    os.environ.get("MUDRIX_DMG_FONT", ""),
    "/System/Library/Fonts/SFNS.ttf",
    "/Library/Fonts/SF-Pro-Text-Medium.otf",
    "/usr/share/fonts/google-noto/NotoSans-Medium.ttf",
    "/usr/share/fonts/noto/NotoSans-Medium.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Medium.ttf",
]


def falloff_mask():
    """A 256x256 round glow: opaque in the middle, fading smoothly to nothing at its edge."""
    size = 256
    half = (size - 1) / 2
    data = []
    for y in range(size):
        for x in range(size):
            d = min(math.hypot(x - half, y - half) / half, 1)
            data.append(int(255 * (1 - d) ** 2))
    mask = Image.new("L", (size, size))
    mask.putdata(data)
    return mask


def rgb(hex_colour):
    return ((hex_colour >> 16) & 0xFF, (hex_colour >> 8) & 0xFF, hex_colour & 0xFF)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    output = sys.argv[1]
    scale = float(sys.argv[2]) if len(sys.argv) > 2 else 2
    k = scale * SUPERSAMPLE

    def px(value):
        return int(round(value * k))

    canvas = Image.new("RGBA", (px(WIDTH), px(HEIGHT)), rgb(BACKGROUND) + (255,))
    falloff = falloff_mask()

    def glow(centre, radius, colour, alpha):
        size = max(px(radius * 2), 2)
        mask = falloff.resize((size, size), Image.BILINEAR).point(lambda v: int(v * alpha))
        layer = Image.new("RGBA", (size, size), rgb(colour) + (255,))
        layer.putalpha(mask)
        canvas.alpha_composite(layer, (px(centre[0] - radius), px(centre[1] - radius)))

    glow((40, 0), 400, MUD_MID, 0.22)
    glow((660, 440), 380, MUD_DARK, 0.30)
    for x, y in (APP, FOLDER):
        glow((x, y), 110, MUD, 0.16)
        glow((x, y + 84), 70, MUD_LIGHT, 0.14)

    draw = ImageDraw.Draw(canvas)
    for x, y in (APP, FOLDER):
        chip = (px(x - 58), px(y + 72), px(x + 58), px(y + 96))
        draw.rounded_rectangle(chip, radius=px(12), fill=rgb(CHIP) + (255,))

    # The arc from the app to Applications, shaded from the mound's middle to its lightest tone
    start = (APP[0] + 82, APP[1] - 6)
    end = (FOLDER[0] - 86, FOLDER[1] - 6)
    control = ((start[0] + end[0]) / 2, APP[1] - 78)
    steps = 96
    points = []
    for i in range(steps + 1):
        t = i / steps
        points.append(
            (
                (1 - t) ** 2 * start[0] + 2 * (1 - t) * t * control[0] + t * t * end[0],
                (1 - t) ** 2 * start[1] + 2 * (1 - t) * t * control[1] + t * t * end[1],
            )
        )
    a, b = rgb(MUD_MID), rgb(MUD_LIGHT)

    def shade(t):
        return tuple(int(a[c] + (b[c] - a[c]) * t) for c in range(3)) + (255,)

    width = 3.5
    radius = width / 2
    for i in range(steps):
        p, q = points[i], points[i + 1]
        draw.line((px(p[0]), px(p[1]), px(q[0]), px(q[1])), fill=shade(i / steps), width=px(width))
        draw.ellipse(
            (px(q[0] - radius), px(q[1] - radius), px(q[0] + radius), px(q[1] + radius)),
            fill=shade((i + 1) / steps),
        )
    draw.ellipse(
        (px(start[0] - radius), px(start[1] - radius), px(start[0] + radius), px(start[1] + radius)),
        fill=shade(0),
    )
    angle = math.atan2(end[1] - control[1], end[0] - control[0])
    for side in (-1, 1):
        a2 = angle + math.pi + side * 0.6
        tip = (end[0] + math.cos(a2) * 13, end[1] + math.sin(a2) * 13)
        draw.line((px(end[0]), px(end[1]), px(tip[0]), px(tip[1])), fill=shade(1), width=px(width))
        draw.ellipse(
            (px(tip[0] - radius), px(tip[1] - radius), px(tip[0] + radius), px(tip[1] + radius)),
            fill=shade(1),
        )

    font_path = next((path for path in FONTS if path and os.path.exists(path)), None)
    if font_path is None:
        sys.exit("no font found: set MUDRIX_DMG_FONT to a .ttf or .otf file")
    font = ImageFont.truetype(font_path, px(13))
    left, top, right, bottom = draw.textbbox((0, 0), TEXT, font=font)
    draw.text(
        ((canvas.width - (right - left)) / 2 - left, px(64) - bottom),
        TEXT,
        font=font,
        fill=TEXT_COLOUR,
    )

    size = (int(WIDTH * scale), int(HEIGHT * scale))
    image = canvas.resize(size, Image.LANCZOS).convert("RGB")
    # 72 dpi per point, so Finder shows the @2x image at the window's size
    dpi = int(72 * scale)
    image.save(output, optimize=True, dpi=(dpi, dpi))


if __name__ == "__main__":
    main()

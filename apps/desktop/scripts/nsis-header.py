#!/usr/bin/env python3
"""Draws the Windows installer's header image: the Mudrix mound on the header's white background.

    python3 apps/desktop/scripts/nsis-header.py apps/desktop/src-tauri/nsis/header.bmp

Needs Pillow. NSIS shows the header bitmap at 150x57 on the right of the installer's header
(MUI_HEADERIMAGE_RIGHT in nsis/installer.nsi), as a 24-bit BMP. The mound's facets are read from
apps/web/public/assets/images/logo.svg, so the header follows the logo.
"""

import os
import re
import sys

from PIL import Image, ImageDraw

WIDTH, HEIGHT = 150, 57
SUPERSAMPLE = 8
LOGO = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "../../web/public/assets/images/logo.svg"
)
# The mound is drawn this tall, centred vertically, this far from the header's right edge
MOUND_HEIGHT = 47
MARGIN_RIGHT = 8


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    svg = open(LOGO, encoding="utf-8").read()
    facets = re.findall(r'<polygon points="([^"]+)" fill="#([0-9A-Fa-f]{6})"', svg)
    if not facets:
        sys.exit(f"no polygons in {LOGO}")

    shapes = [
        ([tuple(float(v) for v in pair.split(",")) for pair in points.split()], fill)
        for points, fill in facets
    ]
    xs = [x for coords, _ in shapes for x, _ in coords]
    ys = [y for coords, _ in shapes for _, y in coords]

    k = SUPERSAMPLE
    canvas = Image.new("RGB", (WIDTH * k, HEIGHT * k), (255, 255, 255))
    draw = ImageDraw.Draw(canvas)
    unit = MOUND_HEIGHT / (max(ys) - min(ys)) * k
    left = (WIDTH - MARGIN_RIGHT) * k - (max(xs) - min(xs)) * unit
    top = (HEIGHT - MOUND_HEIGHT) / 2 * k
    for coords, fill in shapes:
        polygon = [(left + (x - min(xs)) * unit, top + (y - min(ys)) * unit) for x, y in coords]
        colour = tuple(int(fill[i : i + 2], 16) for i in (0, 2, 4))
        # The SVG strokes each facet in its own colour, which closes the hairline gaps between them
        draw.polygon(polygon, fill=colour, outline=colour, width=max(1, round(1.5 * unit)))

    canvas.resize((WIDTH, HEIGHT), Image.LANCZOS).save(sys.argv[1], format="BMP")


if __name__ == "__main__":
    main()

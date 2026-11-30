"""Rebuild the two Play graphics with Python 3 and Pillow; no network or member data."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


REPO = Path(__file__).resolve().parents[2]
ASSETS = Path(__file__).resolve().parent / "assets"
FONT = REPO / "website/public/assets/BebasNeue-Regular.ttf"

# These colors and the trained / planned / rest tower motif come from the
# shared BrandPalette and WeekFortView. The week is illustrative.
NAVY, ORANGE, PLANNED, PAPER = "#15273e", "#ed4929", "#4b7096", "#f2f6fb"


def build_icon():
    # Published 1024px export of docs/brand/app-icon.svg. Play applies the outer mask.
    with Image.open(REPO / "website/public/assets/app-icon.png") as master:
        icon = master.convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
        icon.convert("RGBA").save(ASSETS / "play-icon.png", compress_level=9)


def build_feature():
    # Render at 2x for smooth contours and then export a true color (RGB) PNG.
    scale = 2
    artwork = Image.new("RGB", (1024 * scale, 500 * scale), NAVY)
    draw = ImageDraw.Draw(artwork)

    def font(size):
        return ImageFont.truetype(str(FONT), size * scale)

    def label(x, y, value, size, color=PAPER):
        draw.text((x * scale, y * scale), value, font=font(size), fill=color, anchor="lt")

    def box(x, y, width, height, fill):
        draw.rectangle((x * scale, y * scale, (x + width) * scale - 1, (y + height) * scale - 1), fill=fill)

    label(80, 121, "LIFT, RUN", 101)
    label(80, 215, "AND RIDE.", 101)
    label(83, 334, "ONE TRAINING PLAN", 33, "#bccad7")
    floor = 322
    for index, (weekday, state, height) in enumerate([
        ("M", ORANGE, 128), ("T", ORANGE, 84), ("W", ORANGE, 164),
        ("T", PLANNED, 100), ("F", PLANNED, 138), ("S", PLANNED, 80), ("S", PLANNED, 10),
    ]):
        x = 537 + index * 55
        box(x, floor - height, 40, height, state)
        if height > 10:
            box(x + 8, floor - height, 6, 10, NAVY)
            box(x + 25, floor - height, 6, 10, NAVY)
        label(x + 12, floor + 17, weekday, 22, "#bccad7")
    artwork.resize((1024, 500), Image.Resampling.LANCZOS).save(ASSETS / "feature-graphic.png", compress_level=9)


if __name__ == "__main__":
    ASSETS.mkdir(exist_ok=True)
    build_icon()
    build_feature()

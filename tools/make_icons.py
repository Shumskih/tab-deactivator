"""Generate the extension icons. Run: python tools/make_icons.py"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "extension" / "src" / "icons"
SIZE = 512
BLUE = (26, 115, 232, 255)
WHITE = (255, 255, 255, 255)


def rounded_rect(draw, box, radius, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def font(size):
    for candidate in (
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ):
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def build() -> Image.Image:
    image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    # Blue rounded tile.
    rounded_rect(draw, (0, 0, SIZE - 1, SIZE - 1), 116, fill=BLUE)

    # White page.
    rounded_rect(draw, (112, 116, 400, 396), 36, fill=WHITE)

    # Three blue "text" lines under the Z would vanish at 16 px; instead the
    # Z is the whole idea: a sleeping page.
    z_font = font(196)
    text = "Z"
    left, top, right, bottom = draw.textbbox((0, 0), text, font=z_font)
    width = right - left
    height = bottom - top
    draw.text(
        ((SIZE - width) / 2 - left, (SIZE - height) / 2 - top + 6),
        text,
        font=z_font,
        fill=BLUE,
    )

    return image


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    master = build()
    for size in (16, 32, 48, 128):
        resized = master.resize((size, size), Image.LANCZOS)
        resized.save(OUT / f"icon{size}.png", "PNG", optimize=True)
        print(f"wrote {OUT / f'icon{size}.png'}")
    master.save(OUT / "icon512.png", "PNG", optimize=True)


if __name__ == "__main__":
    main()

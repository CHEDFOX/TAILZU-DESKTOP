#!/usr/bin/env python3
"""Cuts every app icon the desktop app ships from the visor icon (the bot's head, its red visor, on near-black).

    python3 scripts/gen-app-icon.py                       # renders ../TAILZU-FRONTEND's icon.svg itself
    python3 scripts/gen-app-icon.py path/to/icon.svg      # or another SVG (1024 viewBox)
    python3 scripts/gen-app-icon.py path/to/master.png    # or a square PNG master (>= 1024 px, RGB)
    python3 scripts/gen-app-icon.py --store DIR           # also write the hand-off set (see below)

The master is TAILZU-FRONTEND/tools/media/brand/visor-icon/icon.svg (the phone's iOS icon, drawn by that folder's
gen.mjs). An SVG is rendered to 4096 px with that repo's tools/media/brand/blip-icon/kit/png.mjs (Playwright +
Chromium); nothing else is needed but Pillow. Only what this script writes is committed:

  assets/icon-mac.png   1024, macOS (electron-builder makes the .icns from it). macOS does not mask an icon, so the
                        art is laid into the Big Sur template: an 824 x 824 rounded square (corner radius 185)
                        centred on a transparent 1024 canvas, with a soft drop shadow.
  assets/icon.png       1024, Linux (AppImage; electron-builder cuts the sizes): a rounded square, transparent
                        corners, filling 94% of the canvas (the Windows shape).
  build/icon.ico        Windows (app, installer, uninstaller): the same rounded square at 16, 20, 24, 32, 40, 48,
                        64, 96, 128 and 256, each downscaled from the master on its own (bicubic under 128 px,
                        Lanczos above), PNG frames. Corners are drawn at 4x, so small sizes stay clean.
  build/appx/*.png      the Microsoft Store package's tiles and logos: the square ones are the rounded square;
                        the wide tile is the rounded square centred on the icon's ground (#1F1F1F).
                        Square44x44Logo also comes as .targetsize-N (16 ... 256), each plain, _altform-unplated
                        and _altform-lightunplated: the taskbar draws those as they are, where the plain 44
                        alone would sit on an accent-coloured (blue) plate.

--store DIR writes the files an owner hands over, none of them read by the build: desktop-1024.png (the macOS
look), desktop-512.png, icon.icns (ic07..ic10 and the 16/32/64 PNG types, written here: no iconutil needed),
icon.ico, and linux/<n>x<n>.png for 16 ... 512.

The tray's marks are not these: gen-icon.js (npm run icon) draws the tray dots, which stay a plain dot on purpose
(a macOS template image is inked by the menu bar; a picture of the head would be a black square there).
Needs Pillow.
"""
import io
import os
import struct
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LANCZOS = Image.Resampling.LANCZOS

# The Big Sur template on a 1024 canvas, and the old icon's shadow (measured
# from it): black, 35%, 10 px down, a blur of sigma 12.5.
CANVAS, SHAPE, RADIUS = 1024, 824, 185
SHADOW_ALPHA, SHADOW_DY, SHADOW_SIGMA = 0.35, 10, 12.5
ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
# The Windows / Linux shape: a rounded square on 94% of the canvas, corners a fifth of its side.
FILL, ROUND = 0.94, 0.2237
GROUND = (0x1F, 0x1F, 0x1F)
FRONTEND = os.path.join(os.path.dirname(ROOT), "TAILZU-FRONTEND")
ICON_SVG = os.path.join(FRONTEND, "tools/media/brand/visor-icon/icon.svg")
PNG_TOOL = os.path.join(FRONTEND, "tools/media/brand/blip-icon/kit/png.mjs")
ICNS_TYPES = [("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128), ("ic08", 256), ("ic09", 512), ("ic10", 1024)]
LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512]
APPX_SQUARE = {
    "StoreLogo.png": 50,
    "Square44x44Logo.png": 44,
    "SmallTile.png": 71,
    "Square150x150Logo.png": 150,
    "LargeTile.png": 310,
}
APPX_WIDE = {"Wide310x150Logo.png": (310, 150)}
# The taskbar, Start, Alt+Tab and the title bar draw Square44x44Logo at these pixel sizes. Without an
# altform-unplated cut at each, Windows lays the logo on a plate of the accent colour (blue by default):
# the square edge round the rounded icon. With them (and lightunplated for a light taskbar) it draws the
# icon as it is, corners transparent. electron-builder sees ".targetsize-" and builds resources.pri.
APPX_TARGET_SIZES = [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]
APPX_TARGET_FORMS = ["", "_altform-unplated", "_altform-lightunplated"]


def square(master, size):
    # Under 128 px Lanczos rings: a light halo round the dark head, which at 16 or 32 px reads as a line.
    # Bicubic stays sharp without it.
    return master.resize((size, size), LANCZOS if size >= 128 else Image.Resampling.BICUBIC)


def rounded_mask(canvas, shape, off, radius):
    s = 4  # drawn at 4x and brought down, for a clean edge
    big = Image.new("L", (canvas * s, canvas * s), 0)
    ImageDraw.Draw(big).rounded_rectangle(
        [off * s, off * s, (off + shape) * s - 1, (off + shape) * s - 1], radius=radius * s, fill=255)
    return big.resize((canvas, canvas), Image.Resampling.BOX)


def rounded(master, size, ground=None):
    """The art as a rounded square on FILL of a size x size canvas, transparent corners (or on `ground`)."""
    shape = max(1, round(size * FILL))
    off = (size - shape) // 2
    art = Image.new("RGB", (size, size), 0)
    art.paste(square(master, shape), (off, off))
    art = art.convert("RGBA")
    art.putalpha(rounded_mask(size, shape, off, shape * ROUND))
    if ground:
        bg = Image.new("RGBA", (size, size), ground + (255,))
        return Image.alpha_composite(bg, art)
    return art


def extend(img, left, top, right, bottom):
    """Carries the picture's outermost rows and columns out by the given margins."""
    w, h = img.size
    out = Image.new(img.mode, (w + left + right, h + top + bottom))
    out.paste(img, (left, top))
    if top:
        out.paste(img.crop((0, 0, w, 1)).resize((w, top), Image.Resampling.NEAREST), (left, 0))
    if bottom:
        out.paste(img.crop((0, h - 1, w, h)).resize((w, bottom), Image.Resampling.NEAREST), (left, top + h))
    H = out.size[1]
    if left:
        out.paste(out.crop((left, 0, left + 1, H)).resize((left, H), Image.Resampling.NEAREST), (0, 0))
    if right:
        x = left + w - 1
        out.paste(out.crop((x, 0, x + 1, H)).resize((right, H), Image.Resampling.NEAREST), (left + w, 0))
    return out


def wide(master, w, h):
    """The rounded square centred on the icon's ground."""
    bar = Image.new("RGBA", (w, h), GROUND + (255,))
    tile = rounded(master, h)
    bar.alpha_composite(tile, ((w - h) // 2, 0))
    return bar


def mac(master):
    off = (CANVAS - SHAPE) // 2
    mask = rounded_mask(CANVAS, SHAPE, off, RADIUS)

    art = Image.new("RGB", (CANVAS, CANVAS), 0)
    art.paste(master.resize((SHAPE, SHAPE), LANCZOS), (off, off))
    art = art.convert("RGBA")
    art.putalpha(mask)

    shade = Image.new("L", (CANVAS, CANVAS), 0)
    shade.paste(mask, (0, SHADOW_DY))
    shade = shade.filter(ImageFilter.GaussianBlur(SHADOW_SIGMA)).point(lambda v: round(v * SHADOW_ALPHA))
    shadow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    shadow.putalpha(shade)
    return Image.alpha_composite(shadow, art)


def ico(master, sizes):
    """An .ico of PNG frames, each cut from the master at its own size."""
    frames = []
    for n in sizes:
        buf = io.BytesIO()
        rounded(master, n).save(buf, "PNG", optimize=True)
        frames.append((n, buf.getvalue()))
    head = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries, blobs = b"", b""
    for n, data in frames:
        d = 0 if n >= 256 else n
        entries += struct.pack("<BBBBHHII", d, d, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
        blobs += data
    return head + entries + blobs


def icns(mac_icon):
    """An .icns: PNG payloads under their type codes, cut from the macOS-style picture."""
    body = b""
    for code, n in ICNS_TYPES:
        buf = io.BytesIO()
        mac_icon.resize((n, n), LANCZOS).save(buf, "PNG", optimize=True)
        body += code.encode() + struct.pack(">I", 8 + len(buf.getvalue())) + buf.getvalue()
    return b"icns" + struct.pack(">I", 8 + len(body)) + body


def save(img, rel):
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, "PNG", optimize=True)
    print("wrote", rel, img.size, os.path.getsize(path), "bytes")


def load_master(arg):
    if arg is None:
        arg = ICON_SVG
    if arg.lower().endswith(".svg"):
        tmp = os.path.join(tempfile.mkdtemp(prefix="visor-"), "master.png")
        subprocess.run(["node", PNG_TOOL, arg, tmp, "4096"], check=True, stdout=subprocess.DEVNULL)
        arg = tmp
    master = Image.open(arg)
    master.load()
    if master.mode != "RGB":
        master = master.convert("RGB")
    if master.size[0] != master.size[1] or master.size[0] < 1024:
        sys.exit("the master must be a square of at least 1024 px")
    return master


def main():
    args = sys.argv[1:]
    store = None
    if "--store" in args:
        i = args.index("--store")
        store = args[i + 1]
        del args[i:i + 2]
    if len(args) > 1 or (args and args[0] in ("-h", "--help")):
        sys.exit(__doc__)
    master = load_master(args[0] if args else None)

    mac_icon = mac(master)
    save(mac_icon, "assets/icon-mac.png")
    save(rounded(master, 1024), "assets/icon.png")
    data = ico(master, ICO_SIZES)
    with open(os.path.join(ROOT, "build", "icon.ico"), "wb") as f:
        f.write(data)
    print("wrote build/icon.ico", ICO_SIZES, len(data), "bytes")
    for name, n in APPX_SQUARE.items():
        save(rounded(master, n), "build/appx/" + name)
    for name, (w, h) in APPX_WIDE.items():
        save(wide(master, w, h), "build/appx/" + name)
    for n in APPX_TARGET_SIZES:
        cut = rounded(master, n)
        for form in APPX_TARGET_FORMS:
            save(cut, f"build/appx/Square44x44Logo.targetsize-{n}{form}.png")

    if store:
        os.makedirs(os.path.join(store, "linux"), exist_ok=True)
        mac_icon.save(os.path.join(store, "desktop-1024.png"), optimize=True)
        mac_icon.resize((512, 512), LANCZOS).save(os.path.join(store, "desktop-512.png"), optimize=True)
        with open(os.path.join(store, "icon.icns"), "wb") as f:
            f.write(icns(mac_icon))
        with open(os.path.join(store, "icon.ico"), "wb") as f:
            f.write(data)
        for n in LINUX_SIZES:
            rounded(master, n).save(os.path.join(store, "linux", f"{n}x{n}.png"), optimize=True)
        print("wrote the hand-off set to", store)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Turn a downloaded font into what the Pi and the web app use.

    prepare.py original/lora.ttf out-dir        ->  out-dir/lora.ttf  (for the Pi's assets/)
                                                    out-dir/lora.woff2 (for app/fonts/)

The Pi draws fonts with stb_truetype, which reads plain TrueType outlines and ignores variable-font axes, so a
variable font is pinned to its Regular weight (wght=400) first. Both outputs are cut down to Latin (ASCII, Latin-1, and
the usual punctuation), which is all a status display needs and keeps them small. Hinting is dropped: neither side uses it.

Needs fontTools and brotli:  pip install fonttools brotli
"""
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

# Basic Latin, Latin-1, and the punctuation and symbols text tends to have: dashes, quotes, bullet, ellipsis, euro, arrows.
UNICODES = (
    list(range(0x20, 0x7F)) + list(range(0xA0, 0x100))
    + [0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x20AC, 0x2190, 0x2191, 0x2192, 0x2193]
)


def prepare(source: Path, out_dir: Path) -> list[Path]:
    font = TTFont(source)
    if "fvar" in font:
        axes = {a.axisTag: a for a in font["fvar"].axes}
        pins = {"wght": 400.0} if "wght" in axes else {}
        # Any other axis (width, optical size, ...) is left at its default.
        font = instancer.instantiateVariableFont(font, {**{t: a.defaultValue for t, a in axes.items()}, **pins})

    options = subset.Options()
    options.hinting = False
    options.layout_features = ["kern", "liga", "calt"]
    options.drop_tables += ["DSIG"]
    options.notdef_outline = True
    options.name_IDs = ["*"]
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=UNICODES)
    subsetter.subset(font)

    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for flavor, suffix in ((None, ".ttf"), ("woff2", ".woff2")):
        font.flavor = flavor
        target = out_dir / (source.stem + suffix)
        font.save(target)
        written.append(target)
    return written


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    for path in prepare(Path(sys.argv[1]), Path(sys.argv[2])):
        print(f"{path}  {path.stat().st_size} bytes")

"""Checks a PBM file the way the driver's loader will read it, so that anything
we hand the driver is something it accepts (it rejects the whole screen
otherwise). Keep the limits in step with driver/src/image.cpp."""

import re

MAX_DIMENSION = 4096
MAX_PIXELS = 1 << 20

_INT = re.compile(rb"\d+")


class PbmError(ValueError):
    pass


def _skip(raw: bytes, i: int) -> int:
    """Skip whitespace and '#' comments."""
    while i < len(raw):
        if raw[i:i + 1] == b"#":
            while i < len(raw) and raw[i:i + 1] not in (b"\n", b"\r"):
                i += 1
        elif raw[i:i + 1].isspace():
            i += 1
        else:
            break
    return i


def _int(raw: bytes, i: int) -> tuple[int, int]:
    m = _INT.match(raw, _skip(raw, i))
    if not m:
        raise PbmError("bad PBM header")
    return int(m.group()), m.end()


def check(raw: bytes) -> tuple[int, int]:
    """Validate a P1 or P4 PBM file. Returns (width, height).

    Raises PbmError if the driver would not be able to load it."""
    if raw[:2] not in (b"P1", b"P4") or not raw[2:3].isspace():
        raise PbmError("not a PBM file (expected P1 or P4)")

    width, i = _int(raw, 2)
    height, i = _int(raw, i)
    if not 0 < width <= MAX_DIMENSION or not 0 < height <= MAX_DIMENSION or width * height > MAX_PIXELS:
        raise PbmError("PBM dimensions out of range")

    # Exactly one whitespace character separates the header from the pixels.
    if not raw[i:i + 1].isspace():
        raise PbmError("bad PBM header")
    i += 1

    if raw[:2] == b"P4":
        if len(raw) - i < ((width + 7) // 8) * height:
            raise PbmError("PBM pixel data is truncated")
    else:
        needed = width * height
        while needed:
            i = _skip(raw, i)
            if raw[i:i + 1] not in (b"0", b"1"):
                raise PbmError("PBM pixel data is truncated or invalid")
            i += 1
            needed -= 1

    return width, height

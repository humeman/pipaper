import base64
import binascii
from enum import StrEnum
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import pbm


class SetNetworkRequest(BaseModel):
    ssid: str
    passkey: str

class ConfigTypes(StrEnum):
    TEXT = "TEXT"
    LAYOUT = "LAYOUT"

class TextConfig(BaseModel):
    """One block of text filling the screen."""

    text: str
    max_size: int | None = None


# --- LAYOUT ------------------------------------------------------------------
#
# A list of positioned elements, drawn in order. These models mirror what the
# driver accepts (driver/README.md, "LAYOUT"), including its limits, so a config
# the driver would reject is refused here, with a readable error, instead of
# being written to disk and silently ignored.
#
# Fields left as None are omitted when the config is written, so the driver's
# defaults apply.

_MAX_COORD = 2000

# Negative coordinates count from the right/bottom edge.
Coord = Annotated[int, Field(ge=-_MAX_COORD, le=_MAX_COORD)]
# Sizes are pixels, or "fill" to run to the screen edge.
Size = Annotated[int, Field(ge=0, le=_MAX_COORD)] | Literal["fill"]
Inset = Annotated[int, Field(ge=0, le=200)]

HAlign = Literal["left", "center", "right"]
VAlign = Literal["top", "middle", "bottom"]
Blend = Literal["over", "replace", "xor"]

_NAME = r"[A-Za-z0-9_-]+"
_PLACEHOLDERS = {"time", "date", "hostname", "ip"}
_MAX_ELEMENTS = 100


def check_placeholders(text: str) -> str:
    """Reject text the driver would: {time}, {date}, {hostname} and {ip} are
    substituted, and braces are otherwise written doubled."""
    i = 0
    while i < len(text):
        c = text[i]
        if c in "{}" and text[i + 1:i + 2] == c:
            i += 2
        elif c == "}":
            raise ValueError("unmatched } in text (write }} for a literal brace)")
        elif c == "{":
            end = text.find("}", i)
            if end == -1:
                raise ValueError("unterminated { in text (write {{ for a literal brace)")
            name = text[i + 1:end]
            if name not in _PLACEHOLDERS:
                raise ValueError(f"unknown placeholder {{{name}}} (known: {', '.join(sorted(_PLACEHOLDERS))})")
            i = end + 1
        else:
            i += 1
    return text


class _Element(BaseModel):
    # Strict: the driver rejects "5" where it wants 5, and unknown fields are
    # typos worth catching.
    model_config = ConfigDict(extra = "forbid", strict = True)


MIN_REFRESH = 10
DEFAULT_REFRESH = 60

class Source(_Element):
    """Where a text or image element gets its content from: an HTTP(S) GET,
    done by the controller, never the driver. Text comes back as plain text and
    images as a raw PBM file. If `key` is set it is sent as
    `Authorization: Bearer <key>`; otherwise no auth header is sent. The
    element's own text/pbm/asset is shown until the first fetch succeeds, and
    again whenever there is no good value. `insecure` accepts a certificate
    that doesn't verify (self-signed, expired, wrong name) for this source only."""

    url: Annotated[str, Field(min_length = 1, max_length = 2048)]
    key: Annotated[str, Field(min_length = 1, max_length = 512, pattern = r"^[\x21-\x7e]+$")] | None = None
    refresh: Annotated[int, Field(ge = MIN_REFRESH, le = 86400)] | None = None
    insecure: bool | None = None

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        if any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7f for c in v):
            raise ValueError("url can't contain whitespace or control characters")
        try:
            parts = urlsplit(v)
            host = parts.hostname
        except ValueError as e:
            raise ValueError("not a valid url") from e
        if parts.scheme not in ("http", "https") or not host:
            raise ValueError("url must be http:// or https://")
        if parts.username is not None or parts.password is not None:
            raise ValueError("put the key in `key`, not in the url")
        return v


class _Box(_Element):
    """Fields shared by everything that occupies a box on the screen."""

    x: Coord | None = None
    y: Coord | None = None
    w: Size | None = None
    h: Size | None = None
    padding: Inset | None = None
    border: Inset | None = None
    invert: bool | None = None
    blend: Blend | None = None


class TextElement(_Box):
    """Text wrapped inside its box. Without `size` it is shrunk to fit, up to
    `max_size`. {time}, {date}, {hostname} and {ip} are filled in on the Pi.
    With a `source`, `text` is just the placeholder."""

    type: Literal["text"] = "text"
    text: str | None = None
    source: Source | None = None
    font: Annotated[str, Field(pattern = f"^{_NAME}$")] | None = None
    size: Annotated[int, Field(ge = 4, le = 500)] | Literal["fit"] | None = None
    max_size: Annotated[int, Field(ge = 1, le = 1000)] | None = None
    align: HAlign | None = None
    valign: VAlign | None = None
    line_spacing: Annotated[int, Field(ge = -50, le = 200)] | None = None
    overflow: Literal["clip", "ellipsis"] | None = None

    @field_validator("text")
    @classmethod
    def _text(cls, v: str | None) -> str | None:
        return None if v is None else check_placeholders(v)

    @model_validator(mode = "after")
    def _sizes(self) -> Self:
        if self.text is None and self.source is None:
            raise ValueError("text needs either text or a source")
        if isinstance(self.size, int) and self.max_size is not None:
            raise ValueError("max_size only applies when size is \"fit\" (or left out)")
        return self


class ImageElement(_Box):
    """A PBM image: `pbm` is a whole P1 or P4 file, base64 encoded; `asset` is
    the name of a .pbm file shipped on the Pi. Give exactly one, or a `source`
    (with an optional pbm/asset to show until it first loads). Without w/h the
    box is the (scaled) image."""

    type: Literal["image"] = "image"
    pbm: str | None = None
    source: Source | None = None
    asset: Annotated[str, Field(pattern = f"^{_NAME}\\.pbm$")] | None = None
    scale: Annotated[int, Field(ge = 1, le = 16)] | None = None
    align: HAlign | None = None
    valign: VAlign | None = None

    @field_validator("pbm")
    @classmethod
    def _pbm(cls, v: str | None) -> str | None:
        if v is None:
            return v
        try:
            raw = base64.b64decode(v, validate = True)
        except binascii.Error as e:
            raise ValueError("not valid base64") from e
        try:
            pbm.check(raw)
        except pbm.PbmError as e:
            raise ValueError(str(e)) from e
        return v

    @model_validator(mode = "after")
    def _content(self) -> Self:
        given = (self.pbm is not None) + (self.asset is not None)
        if self.source is None and given != 1:
            raise ValueError("an image needs exactly one of pbm, asset or a source")
        if given > 1:
            raise ValueError("give at most one of pbm and asset")
        return self


class RectElement(_Box):
    """A rectangle: a 1px outline by default (`border` sets the thickness),
    solid black if `fill`."""

    type: Literal["rect"] = "rect"
    fill: bool | None = None


class LineElement(_Element):
    """A straight line between two points. Negative coordinates count from the
    right/bottom edge, so x2 = -1 is the last column."""

    type: Literal["line"] = "line"
    x1: Coord
    y1: Coord
    x2: Coord
    y2: Coord
    thickness: Annotated[int, Field(ge = 1, le = 50)] | None = None
    color: Literal["black", "white"] | None = None


Element = Annotated[
    TextElement | ImageElement | RectElement | LineElement,
    Field(discriminator = "type")
]

class LayoutConfig(_Element):
    elements: Annotated[list[Element], Field(max_length = _MAX_ELEMENTS)]
    # Outline every element's box, for working out why a layout looks wrong.
    debug: bool | None = None


class SetConfigRequest(BaseModel):
    type: ConfigTypes
    config: TextConfig | LayoutConfig

    @field_validator("config", mode = "before")
    @classmethod
    def _pick(cls, v, info):
        # Validate against the model that `type` names, so a mistake in a
        # layout is reported as that, not as "doesn't look like TEXT either".
        if isinstance(v, dict):
            kind = info.data.get("type")
            if kind == ConfigTypes.TEXT:
                return TextConfig.model_validate(v)
            if kind == ConfigTypes.LAYOUT:
                return LayoutConfig.model_validate(v)
        return v

    @model_validator(mode = "after")
    def _matches(self) -> Self:
        expected = {
            ConfigTypes.TEXT: TextConfig,
            ConfigTypes.LAYOUT: LayoutConfig,
        }[self.type]
        if not isinstance(self.config, expected):
            raise ValueError(f"config doesn't match type {self.type}")  # noqa: TRY004
        return self

# --- Screens -----------------------------------------------------------------
#
# What the controller keeps and cycles through. The driver only ever sees one
# plain config at a time, with every `source` already filled in.

MIN_DURATION = 10
DEFAULT_DURATION = 60
_MAX_SCREENS = 16
_MAX_SOURCES = 32

class Screen(SetConfigRequest):
    """One config to show, as `set_config` sends it, plus how it is cycled."""

    name: Annotated[str, Field(max_length = 40)] | None = None
    # Seconds on screen; falls back to the program's, then DEFAULT_DURATION.
    duration: Annotated[int, Field(ge = MIN_DURATION, le = 86400)] | None = None
    # Switched off but kept: skipped when cycling.
    disabled: Annotated[bool, Field(strict = True)] | None = None

    def sourced_elements(self) -> list[TextElement | ImageElement]:
        if not isinstance(self.config, LayoutConfig):
            return []
        return [e for e in self.config.elements
                if isinstance(e, (TextElement, ImageElement)) and e.source is not None]

class SetScreensRequest(BaseModel):
    duration: Annotated[int, Field(ge = MIN_DURATION, le = 86400)] | None = None
    screens: Annotated[list[Screen], Field(min_length = 1, max_length = _MAX_SCREENS)]

    @model_validator(mode = "after")
    def _limits(self) -> Self:
        if sum(len(s.sourced_elements()) for s in self.screens) > _MAX_SOURCES:
            raise ValueError(f"more than {_MAX_SOURCES} elements with a source")
        return self

class HelloRequest(BaseModel):
    pass

class PingRequest(BaseModel):
    pass

class GetConfigRequest(BaseModel):
    pass

class Request(BaseModel):
    set_network: SetNetworkRequest | None = None
    set_config: SetConfigRequest | None = None
    set_screens: SetScreensRequest | None = None
    hello: HelloRequest | None = None
    ping: PingRequest | None = None
    get_config: GetConfigRequest | None = None

    @model_validator(mode='after')
    def confirm(self) -> Self:
        sets = [
            self.set_network,
            self.set_config,
            self.set_screens,
            self.hello,
            self.ping,
            self.get_config
        ]

        if sum([(1 if x is not None else 0) for x in sets]) != 1:
            raise ValueError("exactly one request required")

        return self

class Response(BaseModel):
    ok: bool
    error: str | None = None
    config: SetScreensRequest | None = None

    @model_validator(mode='after')
    def confirm(self) -> Self:
        if not self.ok:
            if self.error is None:
                raise ValueError("non-ok response requires an error message")
        else:
            pass

        return self

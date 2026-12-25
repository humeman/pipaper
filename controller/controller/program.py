import json
import os
import traceback

from pydantic import ValidationError

from . import config
from .data import SetScreensRequest

_PATH = os.getenv("PIPAPER_PROGRAM") or os.path.join(config.CONFIG_DIR, "program.json")


class ProgramStore:
    """The screens the controller is cycling through, kept across restarts.

    This file holds the sources' keys, so unlike config.json (which the driver
    reads, and which only ever has resolved content in it) it is private."""

    def __init__(self, path: str = _PATH):
        self._path = path

    def load(self) -> SetScreensRequest | None:
        try:
            with open(self._path) as f:
                return SetScreensRequest.model_validate(json.load(f))
        except FileNotFoundError:
            return None
        except (OSError, ValueError, ValidationError):
            # Don't let a damaged file stop the controller from starting.
            print(f"ignoring unreadable {self._path}:")
            traceback.print_exc()
            return None

    def save(self, program: SetScreensRequest) -> None:
        config.write_atomic(self._path, program.model_dump_json(exclude_none = True), mode = 0o600)

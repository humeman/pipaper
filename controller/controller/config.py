import asyncio
import os

import aiofiles

from .data import SetConfigRequest

_CONFIG = os.getenv("PIPAPER_CONFIG") or "/opt/pipaper/config.json"
_CONFIG_BAK = f"{_CONFIG}.bak"

# Other files the controller keeps live next to the config.
CONFIG_DIR = os.path.dirname(_CONFIG) or "."

_LOCK = asyncio.Lock()

def write_atomic(path: str, content: str, mode: int = 0o644) -> None:
    """Replace `path` with `content` so a reader sees the old file or the new
    one, never half of it. The driver polls the config file and would otherwise
    catch it mid-write, which for a layout with images is a real window."""
    tmp = f"{path}.tmp"
    try:
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode), "w") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except FileNotFoundError:
            pass
        raise

async def write(req: SetConfigRequest) -> None:
    await write_text(req.model_dump_json(exclude_none = True))

async def write_text(content: str) -> None:
    """Write an already-serialized config for the driver."""
    async with _LOCK:
        await asyncio.to_thread(write_atomic, _CONFIG, content)

async def read_text() -> str | None:
    """What the driver is currently told to show, or None if there is no config yet."""
    try:
        async with aiofiles.open(_CONFIG, "r") as f:
            return await f.read()
    except FileNotFoundError:
        return None

async def backup() -> None:
    if os.path.exists(_CONFIG_BAK):
        return

    async with _LOCK:
        async with aiofiles.open(_CONFIG, "r") as f:
            content = await f.read()

        await asyncio.to_thread(write_atomic, _CONFIG_BAK, content)

async def restore() -> bool:
    if not os.path.exists(_CONFIG_BAK):
        return False

    async with _LOCK:
        async with aiofiles.open(_CONFIG_BAK, "r") as f:
            content = await f.read()

        await asyncio.to_thread(write_atomic, _CONFIG, content)

        os.remove(_CONFIG_BAK)

    return True

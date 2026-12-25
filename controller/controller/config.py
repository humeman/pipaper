import os

import aiofiles

from .data import SetConfigRequest

_CONFIG = os.getenv("PIPAPER_CONFIG") or "/opt/pipaper/config.json"
_CONFIG_BAK = f"{_CONFIG}.bak"

async def write(req: SetConfigRequest) -> None:
    async with aiofiles.open(_CONFIG, "w") as f:
        await f.write(req.model_dump_json())

async def backup() -> None:
    async with aiofiles.open(_CONFIG, "r") as f:
        content = await f.read()

    async with aiofiles.open(_CONFIG_BAK, "w+") as f:
        await f.write(content)

async def restore() -> bool:
    if not os.path.exists(_CONFIG_BAK):
        return False

    async with aiofiles.open(_CONFIG_BAK, "r") as f:
        content = await f.read()

    async with aiofiles.open(_CONFIG, "w+") as f:
        await f.write(content)

    os.remove(_CONFIG_BAK)

    return True

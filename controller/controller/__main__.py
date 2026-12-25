import asyncio

from . import receiver


async def run() -> None:
    rec = receiver.Receiver()
    await rec.start()
    await asyncio.Event().wait()

asyncio.new_event_loop().run_until_complete(run())

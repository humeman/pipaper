import asyncio
import base64
import json
import time
import traceback
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from . import config, sources
from pydantic import ValidationError

from .data import (
    DEFAULT_DURATION,
    DEFAULT_REFRESH,
    ConfigTypes,
    LayoutConfig,
    Screen,
    SetScreensRequest,
)
from .program import ProgramStore
from .sources import FetchError, SourceRef

# When switching screens, wait this long for sources that are due before drawing
# with whatever we have. A slow API delays a screen, never blocks it.
_FETCH_DEADLINE_SECONDS = 4.0
# After a failed fetch, try again sooner than the source's refresh.
_RETRY_SECONDS = 30
_IDLE_SECONDS = 3600.0

# What "everything is disabled" looks like: a white screen.
_BLANK = json.dumps({"type": "LAYOUT", "config": {"elements": []}})


@dataclass
class _Entry:
    """The last thing we know about one source."""

    value: str | bytes | None = None
    ok: bool = False                   # did the latest attempt succeed
    ok_at: float = 0.0
    tried_at: float | None = None
    inflight: "asyncio.Task[None] | None" = None


class Scheduler:
    """Decides what the display shows, and keeps config.json in step with it.

    It holds the active program (a list of screens), shows one at a time for its
    duration, fetches the `source` of any text or image element on the screen
    being shown, and writes the resolved result to config.json, which is all the
    driver ever sees. config.json is only rewritten when the result changes.

    The pairing flow pauses it while the pairing code is on screen.
    """

    def __init__(
        self,
        *,
        fetch: Callable[[SourceRef], Awaitable[str | bytes]] | None = None,
        write: Callable[[str], Awaitable[None]] | None = None,
        read: Callable[[], Awaitable[str | None]] | None = None,
        store: ProgramStore | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._fetcher = sources.Fetcher()
        self._fetch = fetch or self._fetcher.fetch
        self._write = write or config.write_text
        self._read = read or config.read_text
        self._store = store or ProgramStore()
        self._clock = clock

        self._program: SetScreensRequest | None = None
        self._index: int | None = None       # screen being shown
        self._shown_at: float | None = None  # when it went up; None = (re)start it
        self._paused = False
        self._written: str | None = None     # last config we put on disk
        self._cache: dict[SourceRef, _Entry] = {}

        self._wake = asyncio.Event()
        self._step_lock = asyncio.Lock()
        self._write_lock = asyncio.Lock()

    @property
    def has_program(self) -> bool:
        return self._program is not None

    async def get_program(self) -> SetScreensRequest | None:
        """The program as it was set, keys included, for `get_config`.

        A Pi that has only ever been given a single config (before programs
        existed) has no program yet; its config.json is reported as a program
        of one screen. None if there is nothing, or nothing we can describe."""
        if self._program is not None:
            return self._program
        try:
            raw = await self._read()
            if raw is None:
                return None
            return SetScreensRequest(screens = [Screen.model_validate(json.loads(raw))])
        except (ValueError, ValidationError):
            return None

    async def load(self) -> None:
        """Pick up the program saved by a previous run."""
        self._program = await asyncio.to_thread(self._store.load)

    async def run(self) -> None:
        """Drive the display forever. Run as a task, after load()."""
        while True:
            try:
                delay = await self.step()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                traceback.print_exc()
                delay = 5.0
            try:
                await asyncio.wait_for(self._wake.wait(), delay)
            except TimeoutError:
                pass

    async def set_program(self, program: SetScreensRequest) -> None:
        """Save a new program and show it. Returns once its first screen is up
        (or its sources have had a few seconds to answer)."""
        await asyncio.to_thread(self._store.save, program)
        self._program = program
        self._index = None
        self._shown_at = None
        self._written = None
        wanted = {ref for screen in program.screens for ref in self._refs(screen)}
        self._cache = {ref: e for ref, e in self._cache.items() if ref in wanted}
        self._wake.set()
        await self.step()

    async def pause(self) -> None:
        """Stop touching config.json. Once this returns, nothing else will write it."""
        async with self._write_lock:
            self._paused = True
            self._written = None

    async def resume(self) -> None:
        async with self._write_lock:
            self._paused = False
            self._written = None
        self._wake.set()

    # --- one pass ---------------------------------------------------------

    async def step(self) -> float:
        """Do whatever is due now. Returns how many seconds until something will be."""
        async with self._step_lock:
            self._wake.clear()
            program = self._program
            if program is None or self._paused:
                return _IDLE_SECONDS

            enabled = [i for i, s in enumerate(program.screens) if not s.disabled]
            if not enabled:
                await self._publish(_BLANK)
                return _IDLE_SECONDS

            now = self._clock()
            if self._shown_at is None:
                if self._index not in enabled:
                    self._index = enabled[0]
                self._shown_at = now
            elif len(enabled) > 1 and now - self._shown_at >= self._duration(program, self._index):
                later = [i for i in enabled if i > self._index]
                self._index = later[0] if later else enabled[0]
                self._shown_at = now

            screen = program.screens[self._index]
            refs = self._refs(screen)
            await self._refresh(refs)
            await self._publish(self._resolve(screen))

            now = self._clock()
            due = [self._shown_at + self._duration(program, self._index) - now] if len(enabled) > 1 else []
            due += [self._next_due(ref, refresh) - now for ref, refresh in refs.items()]
            return min(_IDLE_SECONDS, max(1.0, min(due))) if due else _IDLE_SECONDS

    @staticmethod
    def _duration(program: SetScreensRequest, index: int | None) -> int:
        assert index is not None
        return program.screens[index].duration or program.duration or DEFAULT_DURATION

    # --- sources ----------------------------------------------------------

    @staticmethod
    def _refs(screen: Screen) -> dict[SourceRef, int]:
        """The sources on a screen, each with the shortest refresh asked of it."""
        refs: dict[SourceRef, int] = {}
        for element in screen.sourced_elements():
            source = element.source
            assert source is not None
            ref = SourceRef(kind = element.type, url = source.url, key = source.key, insecure = bool(source.insecure))  # type: ignore[arg-type]
            refs[ref] = min(refs.get(ref, 1 << 30), source.refresh or DEFAULT_REFRESH)
        return refs

    def _next_due(self, ref: SourceRef, refresh: int) -> float:
        entry = self._cache.get(ref)
        if entry is None or entry.tried_at is None:
            return float("-inf")   # never fetched: due right now, however long ago "now" was read
        if entry.ok:
            return entry.ok_at + refresh
        return entry.tried_at + min(refresh, _RETRY_SECONDS)

    async def _refresh(self, refs: dict[SourceRef, int]) -> None:
        now = self._clock()
        for ref, refresh in refs.items():
            entry = self._cache.setdefault(ref, _Entry())
            if entry.inflight is None and self._next_due(ref, refresh) <= now:
                entry.inflight = asyncio.get_running_loop().create_task(self._fetch_one(ref, entry))

        pending = [e.inflight for ref in refs if (e := self._cache[ref]).inflight is not None]
        if pending:
            # Whatever misses the deadline carries on in the background and
            # wakes us when it lands.
            await asyncio.wait(pending, timeout = _FETCH_DEADLINE_SECONDS)  # type: ignore[arg-type]

    async def _fetch_one(self, ref: SourceRef, entry: _Entry) -> None:
        try:
            entry.value = await self._fetch(ref)
            entry.ok = True
            entry.ok_at = self._clock()
        except FetchError as e:
            entry.ok = False
            print(f"source {ref.kind} {e}")
        except Exception:  # noqa: BLE001
            entry.ok = False
            print(f"source {ref.kind} {ref.host}: unexpected error")
            traceback.print_exc()
        finally:
            entry.tried_at = self._clock()
            entry.inflight = None
            self._wake.set()

    # --- output -----------------------------------------------------------

    def _resolve(self, screen: Screen) -> str:
        """The screen as the driver wants it: sources filled in and gone."""
        data = screen.model_dump(mode = "json", exclude_none = True)
        out = {"type": data["type"], "config": data["config"]}

        if screen.type == ConfigTypes.LAYOUT and isinstance(screen.config, LayoutConfig):
            elements = []
            for element in out["config"]["elements"]:
                source = element.pop("source", None)
                if source is not None:
                    entry = self._cache.get(SourceRef(element["type"], source["url"], source.get("key"), bool(source.get("insecure"))))
                    value = entry.value if entry else None
                    if element["type"] == "text":
                        # The driver reads {braces} as placeholders; fetched text is just text.
                        element["text"] = escape_braces(value) if value is not None else element.get("text", "")
                    elif value is not None:
                        element.pop("asset", None)
                        element["pbm"] = base64.b64encode(value).decode()  # type: ignore[arg-type]
                    elif "pbm" not in element and "asset" not in element:
                        continue  # nothing to show yet
                elements.append(element)
            out["config"]["elements"] = elements

        return json.dumps(out)

    async def _publish(self, content: str) -> None:
        if content == self._written:
            return
        async with self._write_lock:
            if self._paused:
                return
            await self._write(content)
            self._written = content


def escape_braces(text: str) -> str:
    return text.replace("{", "{{").replace("}", "}}")

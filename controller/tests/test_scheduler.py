import asyncio
import base64
import json
import os
import stat
import tempfile
import unittest

from controller import scheduler as sched_module
from controller.data import Request
from controller.program import ProgramStore
from controller.scheduler import Scheduler
from controller.sources import FetchError, SourceRef

P4 = b"P4\n8 2\n\xff\x00"


def program(*screens: dict, **extra):
    req = Request.model_validate_json(json.dumps({"set_screens": {"screens": list(screens), **extra}}))
    assert req.set_screens
    return req.set_screens


def layout(*elements: dict, **screen) -> dict:
    return {"type": "LAYOUT", "config": {"elements": list(elements)}, **screen}


def text(**kw) -> dict:
    return {"type": "text", **kw}


def src(url: str = "http://api/x", **kw) -> dict:
    return {"url": url, **kw}


class FakeStore:
    def __init__(self):
        self.saved = None

    def load(self):
        return self.saved

    def save(self, p):
        self.saved = p


class Harness(unittest.IsolatedAsyncioTestCase):
    """A scheduler with a fake clock, fake API and fake config.json."""

    async def asyncSetUp(self):
        self.now = 1000.0
        self.writes: list[dict] = []
        self.responses: dict[str, object] = {}   # url -> value or Exception
        self.fetches: list[str] = []
        self.s = Scheduler(fetch=self.fetch, write=self.write, store=FakeStore(), clock=lambda: self.now)

    async def fetch(self, ref: SourceRef):
        self.fetches.append(ref.url)
        r = self.responses.get(ref.url, FetchError("no such url"))
        if isinstance(r, Exception):
            raise r
        if ref.kind == "text" and isinstance(r, bytes):   # the real fetcher always returns text for text
            r = r.decode("latin-1")
        return r

    async def write(self, content: str):
        self.writes.append(json.loads(content))

    @property
    def shown(self) -> dict:
        return self.writes[-1]

    def elements(self) -> list[dict]:
        return self.shown["config"]["elements"]

    async def advance(self, seconds: float):
        self.now += seconds
        await self.s.step()


class StaticTest(Harness):
    async def test_nothing_until_there_is_a_program(self):
        await self.s.step()
        self.assertEqual(self.writes, [])

    async def test_one_screen_is_written_once(self):
        await self.s.set_program(program({"type": "TEXT", "config": {"text": "hi", "max_size": 20}, "name": "n", "duration": 99}))
        self.assertEqual(self.writes, [{"type": "TEXT", "config": {"text": "hi", "max_size": 20}}])  # no name/duration
        await self.advance(500)
        await self.advance(500)
        self.assertEqual(len(self.writes), 1)  # unchanged, so not rewritten
        self.assertEqual(self.s._store.saved.screens[0].name, "n")  # and it was saved

    async def test_a_new_program_replaces_the_old(self):
        await self.s.set_program(program(layout(text(text="one"))))
        await self.s.set_program(program(layout(text(text="two"))))
        self.assertEqual(self.elements(), [{"type": "text", "text": "two"}])


class SourceTest(Harness):
    async def test_text_is_fetched_and_braces_are_escaped(self):
        self.responses["http://api/x"] = "temp {23} } {time}"
        await self.s.set_program(program(layout(text(text="--", x=3, source=src(key="k")))))
        self.assertEqual(self.elements(), [{"type": "text", "x": 3, "text": "temp {{23}} }} {{time}}"}])

    async def test_placeholder_shows_until_the_first_success_and_after_nothing_better(self):
        await self.s.set_program(program(layout(text(text="at {time}", source=src()))))
        self.assertEqual(self.elements()[0]["text"], "at {time}")   # placeholders keep working
        self.assertNotIn("source", self.elements()[0])

    async def test_text_with_only_a_source_is_blank_until_it_loads(self):
        await self.s.set_program(program(layout(text(source=src()))))
        self.assertEqual(self.elements()[0]["text"], "")

    async def test_keeps_last_good_value_when_the_api_goes_down(self):
        self.responses["http://api/x"] = "up"
        await self.s.set_program(program(layout(text(text="--", source=src(refresh=10)))))
        self.responses["http://api/x"] = FetchError("api: HTTP 500")
        await self.advance(10)
        self.assertEqual(self.fetches, ["http://api/x"] * 2)
        self.assertEqual(self.elements()[0]["text"], "up")
        self.responses["http://api/x"] = "back"
        await self.advance(10)   # retried after the retry delay, not a whole refresh
        self.assertEqual(self.elements()[0]["text"], "back")

    async def test_refresh_interval_is_respected(self):
        self.responses["http://api/x"] = "v1"
        await self.s.set_program(program(layout(text(source=src(refresh=60)))))
        await self.advance(59)
        self.assertEqual(len(self.fetches), 1)
        self.responses["http://api/x"] = "v2"
        await self.advance(2)
        self.assertEqual(len(self.fetches), 2)
        self.assertEqual(self.elements()[0]["text"], "v2")

    async def test_failures_are_retried_within_thirty_seconds(self):
        await self.s.set_program(program(layout(text(text="--", source=src(refresh=600)))))
        self.assertEqual(len(self.fetches), 1)
        await self.advance(29)
        self.assertEqual(len(self.fetches), 1)
        await self.advance(2)
        self.assertEqual(len(self.fetches), 2)

    async def test_step_reports_when_something_is_next_due(self):
        self.responses["http://api/x"] = "v"
        await self.s.set_program(program(layout(text(source=src(refresh=60)))))
        delay = await self.s.step()
        self.assertAlmostEqual(delay, 60, delta=1)

    async def test_shared_source_is_fetched_once(self):
        self.responses["http://api/x"] = "v"
        await self.s.set_program(program(layout(text(source=src(refresh=60)), text(y=20, source=src(refresh=30)))))
        self.assertEqual(self.fetches, ["http://api/x"])
        self.assertEqual([e["text"] for e in self.elements()], ["v", "v"])
        await self.advance(31)    # the shortest refresh wins
        self.assertEqual(len(self.fetches), 2)

    async def test_insecure_reaches_the_fetch_and_the_result_is_found_again(self):
        seen: list[bool] = []
        real = self.fetch

        async def fetch(ref: SourceRef):
            seen.append(ref.insecure)
            return await real(ref)

        self.s = Scheduler(fetch=fetch, write=self.write, store=FakeStore(), clock=lambda: self.now)
        self.responses["http://api/x"] = "v"
        await self.s.set_program(program(layout(text(text="placeholder", source=src(insecure=True)))))
        self.assertEqual(seen, [True])
        self.assertEqual([e["text"] for e in self.elements()], ["v"])   # not the placeholder

    async def test_secure_and_insecure_use_of_one_url_are_separate_fetches(self):
        self.responses["http://api/x"] = "v"
        await self.s.set_program(program(layout(text(source=src()), text(y=20, source=src(insecure=True)))))
        self.assertEqual(len(self.fetches), 2)

    async def test_images(self):
        self.responses["http://api/img"] = P4
        await self.s.set_program(program(layout(
            {"type": "image", "x": 1, "source": src("http://api/img")},
            {"type": "image", "asset": "logo.pbm", "source": src("http://api/other")},
            {"type": "image", "source": src("http://api/nothing")},
        )))
        els = self.elements()
        self.assertEqual(els[0], {"type": "image", "x": 1, "pbm": base64.b64encode(P4).decode()})
        self.assertEqual(els[1], {"type": "image", "asset": "logo.pbm"})   # failed fetch: the placeholder
        self.assertEqual(len(els), 2)                                     # nothing to show: element left out

    async def test_fetched_image_replaces_the_asset_placeholder(self):
        self.responses["http://api/img"] = P4
        await self.s.set_program(program(layout({"type": "image", "asset": "logo.pbm", "source": src("http://api/img")})))
        self.assertEqual(self.elements(), [{"type": "image", "pbm": base64.b64encode(P4).decode()}])

    async def test_text_and_image_with_one_url_are_separate_fetches(self):
        self.responses["http://api/x"] = P4
        await self.s.set_program(program(layout(text(text="t", source=src()), {"type": "image", "source": src()})))
        self.assertEqual(len(self.fetches), 2)

    async def test_slow_source_does_not_hold_up_the_screen(self):
        gate = asyncio.Event()
        orig = self.fetch

        async def slow(ref):
            await gate.wait()
            return await orig(ref)

        self.s._fetch = slow
        self.responses["http://api/x"] = "late"
        sched_module._FETCH_DEADLINE_SECONDS, saved = 0.05, sched_module._FETCH_DEADLINE_SECONDS
        try:
            await self.s.set_program(program(layout(text(text="--", source=src()))))
        finally:
            sched_module._FETCH_DEADLINE_SECONDS = saved
        self.assertEqual(self.elements()[0]["text"], "--")          # drawn with the placeholder
        gate.set()
        for _ in range(100):
            if self.s._wake.is_set():
                break
            await asyncio.sleep(0.01)
        self.assertTrue(self.s._wake.is_set())                       # the late answer woke the loop
        await self.s.step()
        self.assertEqual(self.elements()[0]["text"], "late")

    async def test_unused_sources_are_forgotten_on_a_new_program(self):
        self.responses["http://api/x"] = "v"
        await self.s.set_program(program(layout(text(source=src()))))
        await self.s.set_program(program(layout(text(text="plain"))))
        self.assertEqual(self.s._cache, {})


class RealClockTest(unittest.IsolatedAsyncioTestCase):
    async def test_a_new_source_is_fetched_straight_away(self):
        # The clock moves between reading "now" and asking whether a source is due.
        fetches = []
        writes = []

        async def fetch(ref):
            fetches.append(ref)
            return "live"

        async def write(content):
            writes.append(json.loads(content))

        s = Scheduler(fetch=fetch, write=write, store=FakeStore())
        await s.set_program(program(layout(text(text="--", source=src()))))
        self.assertEqual(len(fetches), 1)
        self.assertEqual(writes[-1]["config"]["elements"][0]["text"], "live")


class CyclingTest(Harness):
    def three(self, **kw):
        return program(
            layout(text(text="a")),
            layout(text(text="b"), duration=20),
            layout(text(text="c")),
            duration=10, **kw,
        )

    def seen(self) -> str:
        return self.elements()[0]["text"]

    async def test_cycles_with_per_screen_durations(self):
        await self.s.set_program(self.three())
        self.assertEqual(self.seen(), "a")
        await self.advance(9)
        self.assertEqual(self.seen(), "a")
        await self.advance(1)
        self.assertEqual(self.seen(), "b")
        await self.advance(19)
        self.assertEqual(self.seen(), "b")
        await self.advance(1)
        self.assertEqual(self.seen(), "c")
        await self.advance(10)
        self.assertEqual(self.seen(), "a")

    async def test_default_duration_is_a_minute(self):
        await self.s.set_program(program(layout(text(text="a")), layout(text(text="b"))))
        await self.advance(59)
        self.assertEqual(self.seen(), "a")
        await self.advance(1)
        self.assertEqual(self.seen(), "b")

    async def test_disabled_screens_are_skipped_but_kept(self):
        p = program(layout(text(text="a")), layout(text(text="b"), disabled=True), layout(text(text="c")), duration=10)
        await self.s.set_program(p)
        await self.advance(10)
        self.assertEqual(self.seen(), "c")
        await self.advance(10)
        self.assertEqual(self.seen(), "a")
        self.assertTrue(self.s._store.saved.screens[1].disabled)   # still in the saved program

    async def test_first_screen_disabled(self):
        await self.s.set_program(program(layout(text(text="a"), disabled=True), layout(text(text="b"))))
        self.assertEqual(self.seen(), "b")

    async def test_a_single_enabled_screen_stays_up(self):
        await self.s.set_program(program(layout(text(text="a"), disabled=True), layout(text(text="b")), duration=10))
        await self.advance(100)
        self.assertEqual(self.seen(), "b")
        self.assertEqual(len(self.writes), 1)

    async def test_everything_disabled_blanks_the_screen(self):
        await self.s.set_program(program(layout(text(text="a"), disabled=True), {"type": "TEXT", "config": {"text": "b"}, "disabled": True}))
        self.assertEqual(self.shown, {"type": "LAYOUT", "config": {"elements": []}})

    async def test_only_the_visible_screen_is_fetched(self):
        self.responses["http://api/a"] = "A"
        self.responses["http://api/b"] = "B"
        await self.s.set_program(program(
            layout(text(source=src("http://api/a", refresh=10))),
            layout(text(source=src("http://api/b", refresh=10))),
            duration=30,
        ))
        self.assertEqual(self.fetches, ["http://api/a"])
        await self.advance(30)
        self.assertEqual(self.fetches, ["http://api/a", "http://api/b"])   # fetched as it comes up
        self.assertEqual(self.seen(), "B")
        await self.advance(30)
        self.assertEqual(self.seen(), "A")


class PauseTest(Harness):
    async def test_nothing_is_written_while_paused_and_it_catches_up_after(self):
        await self.s.set_program(program(layout(text(text="a"))))
        await self.s.pause()
        n = len(self.writes)
        await self.s.set_program(program(layout(text(text="b"))))
        await self.advance(1000)
        self.assertEqual(len(self.writes), n)
        await self.s.resume()
        await self.s.step()
        self.assertEqual(self.elements()[0]["text"], "b")

    async def test_resume_rewrites_even_if_nothing_changed(self):
        await self.s.set_program(program(layout(text(text="a"))))
        await self.s.pause()      # (the pairing screen overwrote the file meanwhile)
        await self.s.resume()
        await self.s.step()
        self.assertEqual(len(self.writes), 2)


class GetProgramTest(unittest.IsolatedAsyncioTestCase):
    def make(self, on_disk: str | None) -> Scheduler:
        async def read():
            return on_disk

        async def nowhere(content):
            pass

        async def no_fetch(ref):
            raise FetchError("down")

        return Scheduler(fetch=no_fetch, write=nowhere, read=read, store=FakeStore())

    async def test_returns_the_program_as_set_with_its_keys_and_disabled_screens(self):
        s = self.make(None)
        p = program(layout(text(text="a", source=src(key="k"))), layout(text(text="b"), disabled=True), duration=30)
        await s.set_program(p)
        self.assertEqual(await s.get_program(), p)

    async def test_nothing_at_all(self):
        self.assertIsNone(await self.make(None).get_program())

    async def test_falls_back_to_what_is_on_the_display(self):
        got = await self.make('{"type":"TEXT","config":{"text":"ORIGINAL","max_size":12}}').get_program()
        assert got
        self.assertEqual(json.loads(got.model_dump_json(exclude_none=True)),
                         {"screens": [{"type": "TEXT", "config": {"text": "ORIGINAL", "max_size": 12}}]})

    async def test_fallback_for_a_layout(self):
        raw = json.dumps(layout(text(text="hi")))
        got = await self.make(raw).get_program()
        assert got
        self.assertEqual(got.screens[0].type, "LAYOUT")

    async def test_a_config_we_cannot_describe_is_none(self):
        for raw in ("", "{", "[]", '{"type":"TEXT","config":{}}', '{"type":"SPARKLES","config":{}}',
                    '{"type":"LAYOUT","config":{"elements":[{"type":"blob"}]}}'):
            self.assertIsNone(await self.make(raw).get_program(), raw)

    async def test_the_program_wins_over_the_file(self):
        s = self.make('{"type":"TEXT","config":{"text":"old"}}')
        p = program(layout(text(text="new")))
        await s.set_program(p)
        self.assertEqual(await s.get_program(), p)


class StoreTest(unittest.IsolatedAsyncioTestCase):
    async def test_program_survives_a_restart_and_is_private(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "program.json")
            store = ProgramStore(path)
            self.assertIsNone(store.load())
            p = program(layout(text(source=src(key="secret"))), duration=30)
            async def nowhere(content: str) -> None:
                pass

            async def down(ref: SourceRef) -> str:
                raise FetchError("down")

            await Scheduler(fetch=down, write=nowhere, store=store).set_program(p)
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            again = Scheduler(fetch=down, write=nowhere, store=store)
            await again.load()
            self.assertEqual(again._program, p)
            self.assertTrue(again.has_program)

    async def test_damaged_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "program.json")
            for junk in ("", "{", '{"screens": []}'):
                with open(path, "w") as f:
                    f.write(junk)
                self.assertIsNone(ProgramStore(path).load())


if __name__ == "__main__":
    unittest.main()

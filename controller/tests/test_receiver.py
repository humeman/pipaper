import asyncio
import json
import os
import tempfile
import types
import unittest
from unittest import mock

_dir = tempfile.mkdtemp(prefix="pipaper-test-")
os.environ["PIPAPER_CONFIG"] = f"{_dir}/config.json"

from controller import config  # noqa: E402
from controller import receiver as R  # noqa: E402
from controller.scheduler import Scheduler  # noqa: E402

SID = b"12345678"


class FakeKey:
    sid = SID
    code = "123456"
    salt = b"\0" * 16

    async def encrypt(self, data: str) -> bytes:
        return data.encode()

    async def decrypt(self, frame: bytes) -> str:
        return frame.decode()


class FakeServer:
    caller = "dev"
    mtu = 185
    read_request_func = None
    write_request_func = None


def chunk(data: bytes, first: bool, last: bool) -> bytearray:
    return bytearray(bytes([(1 if first else 0) | (2 if last else 0)]) + SID + data)


class ReceiverTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        for path in (config._CONFIG, config._CONFIG_BAK):
            if os.path.exists(path):
                os.remove(path)
        with open(config._CONFIG, "w") as f:
            f.write('{"type":"TEXT","config":{"text":"ORIGINAL"}}')

        async def no_fetch(ref):
            raise AssertionError("no sources expected")

        self.rx = R.Receiver(FakeServer(), Scheduler(fetch=no_fetch))  # type: ignore[arg-type]
        self.rx._key = FakeKey()  # type: ignore[assignment]
        self.rx._owner = "dev"
        self.rx._state = R.ReceiverState.OK
        self.dev = types.SimpleNamespace(uuid=R._DATA_UUID)

    def shown(self) -> dict:
        with open(config._CONFIG) as f:
            return json.load(f)

    async def settle(self):
        for _ in range(100):
            if not self.rx._busy:
                return
            await asyncio.sleep(0.01)
        self.fail("receiver stayed busy")

    async def test_oversize_request_is_answered_and_forgotten(self):
        big = b"x" * 40000
        self.rx._on_write(self.dev, chunk(big, True, False))
        self.rx._on_write(self.dev, chunk(big, False, False))     # now over the limit
        self.assertEqual(len(self.rx._rx), 0)                      # dropped, not hoarded
        self.rx._on_write(self.dev, chunk(big, False, False))
        self.assertEqual(len(self.rx._rx), 0)
        self.rx._on_write(self.dev, chunk(b"!", False, True))
        await self.settle()
        assert self.rx._tx is not None
        self.assertEqual(json.loads(self.rx._tx), {"ok": False, "error": "request too large"})

        # The next request starts clean.
        self.rx._tx = None
        self.rx._on_write(self.dev, chunk(b"not decryptable but small", True, True))
        self.assertEqual(self.rx._rx_overflow, False)

    async def test_set_screens_and_pairing_pause(self):
        sched = self.rx._scheduler
        req = {"set_screens": {"duration": 30, "screens": [
            {"type": "LAYOUT", "config": {"elements": [{"type": "text", "text": "one"}]}},
            {"type": "LAYOUT", "config": {"elements": [{"type": "text", "text": "two"}]}, "disabled": True},
        ]}}
        await self.rx._handle(json.dumps(req).encode(), FakeKey(), self.rx._gen)  # type: ignore[arg-type]
        self.assertTrue(json.loads(self.rx._tx or b"{}")["ok"])
        self.assertEqual(self.shown(), {"type": "LAYOUT", "config": {"elements": [{"type": "text", "text": "one"}]}})

        # A pairing code takes over the screen, and the program comes back after.
        self.rx._state = R.ReceiverState.IDLE
        self.rx._gen += 1
        self.rx._state = R.ReceiverState.WAITING
        await self.rx._display_code(self.rx._gen)
        self.assertIn("Pairing code", self.shown()["config"]["text"])
        await sched.step()
        self.assertIn("Pairing code", self.shown()["config"]["text"])   # the scheduler stays out of the way
        await self.rx._end_session(R.ReceiverState.IDLE, None, kick=False)
        await sched.step()
        self.assertEqual(self.shown()["config"]["elements"][0]["text"], "one")

    async def test_set_config_is_a_one_screen_program(self):
        req = {"set_config": {"type": "TEXT", "config": {"text": "hello", "max_size": 24}}}
        await self.rx._handle(json.dumps(req).encode(), FakeKey(), self.rx._gen)  # type: ignore[arg-type]
        self.assertEqual(self.shown(), {"type": "TEXT", "config": {"text": "hello", "max_size": 24}})

    async def ask(self, req: dict) -> dict:
        await self.rx._handle(json.dumps(req).encode(), FakeKey(), self.rx._gen)  # type: ignore[arg-type]
        return json.loads(self.rx._tx or b"{}")

    async def test_get_config_returns_what_was_set_and_it_can_be_sent_back(self):
        sent = {"duration": 30, "screens": [
            {"name": "w", "type": "LAYOUT", "disabled": True, "config": {"elements": [
                {"type": "text", "text": "--", "source": {"url": "https://h/t", "key": "k", "refresh": 30}}]}},
            {"type": "TEXT", "config": {"text": "x"}, "duration": 20},
        ]}
        await self.ask({"set_screens": sent})
        res = await self.ask({"get_config": {}})
        self.assertTrue(res["ok"])
        self.assertEqual(res["config"], sent)
        # What comes back is valid input for set_screens, and changes nothing.
        before = self.shown()
        self.assertTrue((await self.ask({"set_screens": res["config"]}))["ok"])
        self.assertEqual(self.shown(), before)
        self.assertEqual((await self.ask({"get_config": {}}))["config"], sent)

    async def test_get_config_on_a_pi_with_only_a_display_config(self):
        res = await self.ask({"get_config": {}})
        self.assertEqual(res, {"ok": True, "config": {"screens": [{"type": "TEXT", "config": {"text": "ORIGINAL"}}]}})
        os.remove(config._CONFIG)
        self.assertEqual(await self.ask({"get_config": {}}), {"ok": True})   # nothing to report: no `config`

    async def test_a_network_that_will_not_join_is_reported_not_a_crash(self):
        from controller import nmcli

        async def refuse(ssid, passkey):
            raise nmcli.NetworkError(f'The display can\'t find a network called "{ssid}".')

        with mock.patch.object(nmcli, "set_network", refuse):
            res = await self.ask({"set_network": {"ssid": "Nope", "passkey": "pw"}})
        self.assertEqual(res, {"ok": False, "error": 'The display can\'t find a network called "Nope".'})

        async def worked(ssid, passkey):
            pass

        with mock.patch.object(nmcli, "set_network", worked):
            self.assertTrue((await self.ask({"set_network": {"ssid": "Yes", "passkey": "pw"}}))["ok"])

    async def test_invalid_request_says_why(self):
        req = {"set_screens": {"screens": [{"type": "LAYOUT", "config": {"elements": [{"type": "text", "text": "x", "algin": "left"}]}}]}}
        await self.rx._handle(json.dumps(req).encode(), FakeKey(), self.rx._gen)  # type: ignore[arg-type]
        res = json.loads(self.rx._tx or b"{}")
        self.assertFalse(res["ok"])
        self.assertIn("algin", res["error"])
        self.assertLessEqual(len(res["error"]), R._MAX_ERROR_LENGTH)


if __name__ == "__main__":
    unittest.main()

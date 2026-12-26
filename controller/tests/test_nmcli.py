import os
import stat
import tempfile
import unittest
from unittest import mock

from controller import nmcli

# A stand-in for nmcli: logs its arguments, and fails the way the test says.
FAKE = """#!/bin/sh
echo "$@" >> "$FAKE_LOG"
case "$*" in
  *"dev wifi rescan"*) [ -n "$FAKE_RESCAN_FAILS" ] && { echo "Error: not authorized"; exit 1; }; exit 0 ;;
  *"dev wifi list"*)
    # the network shows up on the FAKE_APPEAR_AFTER'th look (default: the first)
    n=$(grep -c "dev wifi list" "$FAKE_LOG")
    [ "$n" -ge "${FAKE_APPEAR_AFTER:-1}" ] && printf '%s\n' "$FAKE_VISIBLE"
    exit 0 ;;
  *"dev wifi connect"*) echo "$FAKE_CONNECT_OUT"; exit ${FAKE_CONNECT_CODE:-0} ;;
  *"connection delete"*) [ -n "$FAKE_DELETE_FAILS" ] && { echo "Error: unknown connection"; exit 10; }; exit 0 ;;
  *) exit 0 ;;
esac
"""


class NmcliTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.log = os.path.join(self.dir.name, "calls")
        path = os.path.join(self.dir.name, "nmcli")
        with open(path, "w") as f:
            f.write(FAKE)
        os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
        self.env = mock.patch.dict(os.environ, {
            "PATH": f"{self.dir.name}:{os.environ['PATH']}", "FAKE_LOG": self.log,
            "FAKE_VISIBLE": "csenneff\nHome Net\nOther\\:Net",
        })
        self.env.start()
        self.patches = [mock.patch.object(nmcli, "_SCAN_POLLS", 4), mock.patch.object(nmcli, "_SCAN_INTERVAL", 0)]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.env.stop()
        self.dir.cleanup()

    def calls(self) -> list[str]:
        with open(self.log) as f:
            return [line.strip() for line in f]

    async def fails(self, code: int, output: str, ssid="Home Net", passkey="hunter22") -> str:
        with mock.patch.dict(os.environ, {"FAKE_CONNECT_CODE": str(code), "FAKE_CONNECT_OUT": output}):
            with self.assertRaises(nmcli.NetworkError) as cm:
                await nmcli.set_network(ssid, passkey)
        return str(cm.exception)

    async def test_success_replaces_the_old_profile_only_after_connecting(self):
        await nmcli.set_network("Home Net", "hunter22")
        calls = self.calls()
        connect = next(i for i, c in enumerate(calls) if "dev wifi connect" in c)
        old_delete = calls.index("connection delete id pipaper-wifi")
        self.assertLess(connect, old_delete)                                # the old one goes after the new one works
        self.assertIn("name pipaper-wifi-new password hunter22", calls[connect])
        self.assertEqual(calls[-1], "connection modify pipaper-wifi-new connection.id pipaper-wifi")

    async def test_a_failed_attempt_leaves_the_working_profile_alone(self):
        message = await self.fails(10, "Error: No network with SSID 'Home Net' found.")
        self.assertNotIn("connection delete id pipaper-wifi", self.calls())   # only the trial profile is ever deleted
        self.assertEqual(self.calls()[-1], "connection delete id pipaper-wifi-new")
        self.assertIn('can\'t find a network called "Home Net"', message)
        self.assertIn("2.4 GHz", message)

    async def test_reasons(self):
        self.assertIn("refused the password", await self.fails(4, "Error: Connection activation failed: (7) Secrets were required, but not provided."))
        self.assertIn("Timed out", await self.fails(3, "Error: Timeout expired (30 seconds)"))
        other = await self.fails(1, "Error: something new went wrong")
        self.assertIn("something new went wrong", other)
        self.assertIn("exited with 1", await self.fails(1, ""))
        self.assertEqual(len(await self.fails(1, "x" * 1000)), len("Couldn't join \"Home Net\": ") + 200)

    async def test_the_password_never_appears_in_an_error(self):
        message = await self.fails(1, "Error: bad key hunter22 rejected")
        self.assertNotIn("hunter22", message)

    async def test_nmcli_missing(self):
        with mock.patch.dict(os.environ, {"PATH": "/nonexistent"}):
            with self.assertRaises(nmcli.NetworkError) as cm:
                await nmcli.set_network("a", "b")
        self.assertIn("isn't installed", str(cm.exception))

    async def test_a_leftover_trial_profile_is_cleared_first(self):
        await nmcli.set_network("Home Net", "b")
        self.assertEqual(self.calls()[0], "connection delete id pipaper-wifi-new")

    async def test_it_scans_for_the_network_before_connecting(self):
        await nmcli.set_network("Home Net", "pw")
        calls = self.calls()
        scan = calls.index("dev wifi rescan ifname wlan0 ssid Home Net")
        listed = next(i for i, c in enumerate(calls) if "dev wifi list" in c)
        connect = next(i for i, c in enumerate(calls) if "dev wifi connect" in c)
        self.assertLess(scan, listed)
        self.assertLess(listed, connect)

    async def test_it_waits_for_a_slow_scan(self):
        with mock.patch.dict(os.environ, {"FAKE_APPEAR_AFTER": "3"}):
            await nmcli.set_network("Home Net", "pw")
        self.assertEqual(sum("dev wifi list" in c for c in self.calls()), 3)   # looked until it was there, then stopped

    async def test_names_with_colons_are_matched(self):
        await nmcli.set_network("Other:Net", "pw")
        self.assertEqual(sum("dev wifi list" in c for c in self.calls()), 1)

    async def test_a_network_that_never_shows_up_is_still_tried_and_reported(self):
        with mock.patch.dict(os.environ, {"FAKE_VISIBLE": "csenneff", "FAKE_CONNECT_CODE": "10", "FAKE_CONNECT_OUT": "Error: No network with SSID 'Nope' found."}):
            with self.assertRaises(nmcli.NetworkError) as cm:
                await nmcli.set_network("Nope", "pw")
        self.assertEqual(sum("dev wifi list" in c for c in self.calls()), 4)   # every poll
        self.assertTrue(any("dev wifi connect" in c for c in self.calls()))      # nmcli gets the last word
        self.assertIn("can't find", str(cm.exception))

    async def test_a_refused_scan_request_does_not_stop_the_attempt(self):
        with mock.patch.dict(os.environ, {"FAKE_RESCAN_FAILS": "1"}):
            await nmcli.set_network("Home Net", "pw")
        self.assertTrue(any("dev wifi connect" in c for c in self.calls()))


if __name__ == "__main__":
    unittest.main()

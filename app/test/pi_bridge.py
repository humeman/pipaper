#!/usr/bin/env python3
"""A simulated Pi: the REAL controller Receiver, with the Bluetooth layer replaced by a fake.

Two ways to talk to it:

  --stdio      line-delimited JSON on stdin/stdout (used by the Node end-to-end tests)
  --http PORT  serves app/ as static files and a JSON endpoint at POST /rpc
               (used by `task app:fake`, to develop the UI without hardware)

Run it with the controller's virtualenv:  controller/.venv/bin/python app/test/pi_bridge.py --http 8765

Requests are {"op": ..., ...}; replies are JSON. Ops:
  read   {name}              -> {value: hex}      a GATT read of SESSION|DATA|STATUS|RESP|RESP_I
  write  {name, value: hex}  -> {}                a GATT write
  link_down {device?}        -> {}                a Bluetooth link dropped (default: the session owner's)
  state                      -> {state, extra, owner, busy}
  display                    -> {config, text, has_backup}   what the e-paper would show
  nmcli_calls                -> {calls: [...]}    what set_network was asked to do (nmcli is stubbed)
  set_mtu {mtu} / set_caller {device}             simulate another phone / a different MTU
  reset  {mtu?, idle_timeout?, auth_timeout?}     fresh receiver, original display, default settings
"""
import argparse
import asyncio
import json
import os
import sys
import tempfile
import threading
import types
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_DIR.parent / "controller"))

# The receiver print()s freely; keep real stdout clean for the --stdio protocol.
_protocol_out = sys.stdout
sys.stdout = sys.stderr

_workdir = tempfile.mkdtemp(prefix="pipaper-bridge-")
os.environ["PIPAPER_CONFIG"] = f"{_workdir}/config.json"

from controller import config, nmcli  # noqa: E402
from controller import receiver as R  # noqa: E402

ORIGINAL_CONFIG = '{"type":"TEXT","config":{"text":"ORIGINAL"}}'
ROLE_UUIDS = {
    "SESSION": R._SESSION_UUID, "DATA": R._DATA_UUID, "STATUS": R._STATUS_UUID,
    "RESP": R._RESP_UUID, "RESP_I": R._RESP_I_UUID,
}
DEFAULT_IDLE_TIMEOUT = R._TIMEOUT_INTERVAL_SECONDS
DEFAULT_AUTH_TIMEOUT = R._INIT_TIMEOUT_SECONDS
FIRST_DEVICE = "/org/bluez/hci0/dev_AA_AA_AA_AA_AA_AA"


class FakeServer:
    """Just enough of DeviceServerWrapper for Receiver."""
    caller = FIRST_DEVICE
    mtu = 185
    bus = None
    read_request_func = None
    write_request_func = None


class FakeBlueZ:
    def __init__(self) -> None:
        self.kicked: list[str] = []

    async def disconnect(self, path: str) -> None:
        self.kicked.append(path)


class Bridge:
    def __init__(self) -> None:
        self.server = FakeServer()
        self.rx: R.Receiver | None = None
        self.bluez = FakeBlueZ()
        self.nmcli_calls: list[dict] = []

    async def reset(self, mtu: int = 185, idle_timeout: float | None = None, auth_timeout: float | None = None) -> None:
        if self.rx is not None:
            for task in list(self.rx._tasks._tasks):
                task.cancel()
        for path in (config._CONFIG, config._CONFIG_BAK):
            Path(path).unlink(missing_ok=True)
        Path(config._CONFIG).write_text(ORIGINAL_CONFIG)
        R._TIMEOUT_INTERVAL_SECONDS = idle_timeout if idle_timeout is not None else DEFAULT_IDLE_TIMEOUT
        R._INIT_TIMEOUT_SECONDS = auth_timeout if auth_timeout is not None else DEFAULT_AUTH_TIMEOUT

        self.nmcli_calls = []

        async def fake_set_network(ssid: str, passkey: str) -> None:
            self.nmcli_calls.append({"ssid": ssid, "passkey": passkey})
            if ssid == "fail":
                raise RuntimeError("nmcli failed (4): Secrets were required, but not provided")

        nmcli.set_network = fake_set_network

        self.server = FakeServer()
        self.server.mtu = mtu
        self.bluez = FakeBlueZ()
        self.rx = R.Receiver(self.server)  # type: ignore[arg-type]
        self.rx._bluez = self.bluez  # type: ignore[assignment]
        self.rx._tasks.run(self.rx._watch())

    async def handle(self, req: dict) -> dict:
        try:
            return await self._handle(req)
        except Exception as e:  # noqa: BLE001
            return {"error": f"{type(e).__name__}: {e}"}

    async def _handle(self, req: dict) -> dict:
        op = req["op"]
        rx = self.rx
        assert rx is not None

        if op == "read":
            value = rx._on_read(types.SimpleNamespace(uuid=ROLE_UUIDS[req["name"]]))
            return {"value": bytes(value).hex()}
        if op == "write":
            rx._on_write(types.SimpleNamespace(uuid=ROLE_UUIDS[req["name"]]), bytearray.fromhex(req["value"]))
            return {}
        if op == "link_down":
            device = req.get("device") or rx._owner
            if device is not None:
                await rx._on_disconnect(device)   # the receiver ignores devices that don't own the session
            return {}
        if op == "state":
            return {"state": str(rx._state), "extra": rx._state_extra, "owner": rx._owner, "busy": rx._busy,
                    "kicked": self.bluez.kicked}
        if op == "display":
            try:
                text = Path(config._CONFIG).read_text()
                parsed = json.loads(text)
            except (FileNotFoundError, json.JSONDecodeError):
                return {"config": None, "text": None, "has_backup": os.path.exists(config._CONFIG_BAK)}
            return {"config": parsed, "text": (parsed.get("config") or {}).get("text"),
                    "has_backup": os.path.exists(config._CONFIG_BAK)}
        if op == "nmcli_calls":
            return {"calls": self.nmcli_calls}
        if op == "set_mtu":
            self.server.mtu = int(req["mtu"])
            return {}
        if op == "set_caller":
            self.server.caller = req["device"]
            return {}
        if op == "reset":
            await self.reset(req.get("mtu", 185), req.get("idle_timeout"), req.get("auth_timeout"))
            return {}
        raise ValueError(f"unknown op {op!r}")


async def stdio_loop(bridge: Bridge) -> None:
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)

    def reply(payload: dict) -> None:
        _protocol_out.write(json.dumps(payload) + "\n")
        _protocol_out.flush()

    reply({"ready": True})
    while line := await reader.readline():
        request = json.loads(line)
        response = await bridge.handle(request)
        response["id"] = request.get("id")
        reply(response)


def serve_http(bridge: Bridge, loop: asyncio.AbstractEventLoop, port: int) -> ThreadingHTTPServer:
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(APP_DIR), **kwargs)

        def end_headers(self) -> None:
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def do_POST(self) -> None:
            if self.path != "/rpc":
                self.send_error(404)
                return
            request = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            result = asyncio.run_coroutine_threadsafe(bridge.handle(request), loop).result(timeout=60)
            body = json.dumps(result).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--stdio", action="store_true")
    mode.add_argument("--http", type=int, metavar="PORT")
    args = parser.parse_args()

    bridge = Bridge()
    await bridge.reset()
    if args.stdio:
        await stdio_loop(bridge)
    else:
        serve_http(bridge, asyncio.get_running_loop(), args.http)
        print(f"simulated Pi: http://localhost:{args.http}/test/fake.html   (static files from {APP_DIR})", file=sys.stderr, flush=True)
        await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main())

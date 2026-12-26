import asyncio
import time
import traceback
from enum import StrEnum

from bless import (
    BlessGATTCharacteristic,  # pyright: ignore[reportPrivateImportUsage]
    GATTAttributePermissions,  # pyright: ignore[reportPrivateImportUsage]
    GATTCharacteristicProperties,  # pyright: ignore[reportPrivateImportUsage]
)
from bless.backends.bluezdbus.server import BlessServerBlueZDBus
from pydantic import ValidationError

from . import config, nmcli
from .bluez import BlueZ
from .crypto import CryptFailedError, Key
from .data import (
    ConfigTypes,
    Request,
    Response,
    Screen,
    SetConfigRequest,
    SetScreensRequest,
    TextConfig,
)
from .scheduler import Scheduler
from .tasks import Tasks

_SERVICE_UUID = "7fe70d7a-a4a2-4678-9ee3-24f1f67028a0"
_SESSION_UUID = "045d6273-9b50-46a3-b53b-fb6403f6899f"
_DATA_UUID    = "f4dc3e7f-961f-4c5e-934b-21b107f6137e"
_STATUS_UUID  = "50ae7e65-64fb-4367-9c8d-aa9eaead89c5"
_RESP_UUID    = "1b8a00fb-b31a-4caf-a774-34503becbcf8"
_RESP_I_UUID  = "5646c6ac-107e-41bc-8b94-79cac18ec64e"

_SERVER_NAME = "pipaper"

_UI_URL = "pipaper.csenneff.dev"

_INIT_TIMEOUT_SECONDS = 60
_TIMEOUT_INTERVAL_SECONDS = 15

# Responses are small BLE messages; a layout with many mistakes shouldn't make
# an enormous one.
_MAX_ERROR_LENGTH = 300

_FIRST = 1
_LAST = 2

# One encrypted request frame, which is buffered whole. Keep in step with
# MAX_REQUEST_LENGTH in app/js/constants.js.
_MAX_RX_SIZE = 65536

_MAX_AUTH_ATTEMPTS = 10

class ReceiverState(StrEnum):
    IDLE = "IDLE"
    WAITING = "WAITING"
    OK = "OK"
    CLOSED = "CLOSED"

class DeviceServerWrapper(BlessServerBlueZDBus):
    caller: str | None = None

    def _device(self, options) -> str | None:
        v = options.get("device")
        return getattr(v, "value", v)

    def read(self, char, options):
        self.caller = self._device(options)
        return super().read(char, options)

    def write(self, char, value, options):
        self.caller = self._device(options)
        return super().write(char, value, options)

class Receiver:
    _server: DeviceServerWrapper
    _rx: bytearray
    _tx: bytes | None
    _state: ReceiverState
    _res_i: int
    _state_extra: str | None
    _last_ping: float | None
    _tasks: Tasks
    _bluez: BlueZ | None
    _owner: str | None
    _key: Key | None
    _busy: bool
    _auth_attempts: int
    _gen: int
    _display_lock: asyncio.Lock
    _rx_overflow: bool
    _scheduler: Scheduler

    def __init__(self, server: DeviceServerWrapper | None = None, scheduler: Scheduler | None = None):
        self._server = server or DeviceServerWrapper(name = _SERVER_NAME)
        self._key = None
        self._rx = bytearray()
        self._rx_overflow = False
        self._scheduler = scheduler or Scheduler()
        self._tx = None
        self._state = ReceiverState.IDLE
        self._state_extra = None
        self._response = None
        self._res_i = 0
        self._last_ping = None
        self._tasks = Tasks()
        self._owner = None
        self._busy = False
        self._auth_attempts = 0
        self._gen = 0
        self._display_lock = asyncio.Lock()
        self._server.read_request_func = self._on_read
        self._server.write_request_func = self._on_write

    async def start(self) -> None:
        await config.restore()
        await self._scheduler.load()
        self._tasks.run(self._scheduler.run())
        await self._server.add_gatt({
            _SERVICE_UUID: {
                _SESSION_UUID:  {"Properties": GATTCharacteristicProperties.read,  "Permissions": GATTAttributePermissions.readable,  "Value": None},
                _DATA_UUID:     {"Properties": GATTCharacteristicProperties.write, "Permissions": GATTAttributePermissions.writeable, "Value": None},
                _STATUS_UUID:   {"Properties": GATTCharacteristicProperties.read,  "Permissions": GATTAttributePermissions.readable,  "Value": None},
                _RESP_UUID:     {"Properties": GATTCharacteristicProperties.read,  "Permissions": GATTAttributePermissions.readable,  "Value": None},
                _RESP_I_UUID:   {"Properties": GATTCharacteristicProperties.write, "Permissions": GATTAttributePermissions.writeable,  "Value": None},

            }
        })
        await self._server.start()
        self._bluez = BlueZ(self._server.bus, self._on_connect, self._on_disconnect)
        await self._bluez.start()
        self._tasks.run(self._watch())

    def _on_read(self, char: BlessGATTCharacteristic) -> bytearray:
        mtu = self._server.mtu or 23
        if char.uuid == _SESSION_UUID:
            if self._state == ReceiverState.IDLE or self._state == ReceiverState.CLOSED:
                self._gen += 1
                self._key = Key()
                self._key.start()
                self._last_ping = time.time()
                self._owner = self._server.caller
                print(f"{self._owner}: started session")
                print(f"code: {self._key.code}")
                self._auth_attempts = 0
                self._set_state(ReceiverState.WAITING, str(self._auth_attempts))
                self._tasks.run(
                    self._display_code(self._gen)
                )
                return bytearray(self._key.salt + mtu.to_bytes(4, "big"))

            elif (
                self._state == ReceiverState.WAITING
                and self._owner is not None
                and self._server.caller == self._owner
            ):
                assert self._key is not None # impossible
                return bytearray(self._key.salt + mtu.to_bytes(4, "big"))

        elif char.uuid == _STATUS_UUID:
            sid = ""
            if self._key:
                sid = self._key.sid.hex()
            res = f"{sid}:{self._state}"
            if self._state_extra:
                res += f":{self._state_extra}"
            return bytearray(res.encode())

        elif char.uuid == _RESP_UUID:
            if self._owner is not None and self._server.caller != self._owner:
                print(f"{self._server.caller}: non-owner attempted read")
                return bytearray()

            if self._state != ReceiverState.OK:
                return bytearray()

            if self._tx is None:
                return bytearray()
            room = mtu - 1 - 16
            data = self._tx[self._res_i:self._res_i + room]
            assert self._key is not None # impossible
            return bytearray(self._key.sid + len(self._tx).to_bytes(4, "big") + self._res_i.to_bytes(4, "big") + data)

        return bytearray()

    def _on_write(self, char: BlessGATTCharacteristic, value: bytearray) -> None:
        if self._owner is not None and self._server.caller != self._owner:
            print(f"{self._server.caller}: non-owner attempted write")
            return

        if char.uuid == _DATA_UUID:
            if self._state not in [
                ReceiverState.OK,
                ReceiverState.WAITING
            ]:
                print("warn: data request attempt in invalid state")
                return

            if len(value) < 10:
                print("warn: data request has invalid length")
                return

            flags, sid, chunk = value[0], bytes(value[1:9]), value[9:]

            assert self._key is not None # impossible
            if sid != self._key.sid:
                print("warn: invalid SID on data write, ignoring")
                return

            if flags & _FIRST:
                self._rx.clear()
                self._rx_overflow = False

            if not self._rx_overflow:
                self._rx += chunk
                if len(self._rx) > _MAX_RX_SIZE:
                    print("warn: above max RX size, discarding the request")
                    self._rx = bytearray()
                    self._rx_overflow = True

            if flags & _LAST:
                if self._busy:
                    print("warn: request while busy, dropping")
                    self._rx = bytearray()
                    self._rx_overflow = False
                    return

                if self._rx_overflow:
                    # Say so, instead of leaving the client to time out.
                    self._rx_overflow = False
                    self._busy = True
                    self._tasks.run(self._reject(self._key, self._gen, "request too large"))
                    return

                frame = bytes(self._rx)
                self._rx = bytearray()
                self._tx = None
                self._res_i = 0
                self._busy = True

                self._tasks.run(
                    self._handle_safe(frame, self._key, self._gen),
                )

        elif char.uuid == _RESP_I_UUID:
            if self._state not in [
                ReceiverState.OK,
                ReceiverState.WAITING
            ]:
                print("warn: resp_i request attempt in invalid state")
                return

            if len(value) != 12:
                print("warn: resp_i request has invalid length")
                return

            sid, offset_b = value[:8], value[8:]

            assert self._key is not None # impossible
            if sid != self._key.sid:
                print("warn: invalid sid on resp_id")
                return

            if self._tx is None:
                print("warn: resp_i request attempted with no tx payload")
                return

            offset = int.from_bytes(offset_b, "big")
            if offset > len(self._tx):
                print("warn: invalid offset on resp_id")
                return

            self._res_i = offset

    async def _on_connect(self, dev: str) -> None:
        if self._state in [
            ReceiverState.WAITING,
            ReceiverState.OK
        ]:
            print(f"{dev}: booting new connection, session already started")
            assert self._bluez is not None # impossible
            await self._bluez.disconnect(dev)

        else:
            await self._disconnect_idle(dev)

    async def _disconnect_idle(self, dev: str) -> None:
        await asyncio.sleep(_TIMEOUT_INTERVAL_SECONDS)
        if self._state in [
            ReceiverState.IDLE,
            ReceiverState.CLOSED
        ]:
            print(f"{dev}: connected but session never started, disconnecting")
            assert self._bluez is not None # impossible
            await self._bluez.disconnect(dev)
        elif self._owner != dev:
            print(f"{dev}: connected but not the owner of the session")

    async def _on_disconnect(self, dev: str) -> None:
        print(f"{dev}: disconnected")

        if self._state in [
            ReceiverState.WAITING,
            ReceiverState.OK
        ] and self._owner == dev:
            print(f"{dev}: owner disconnected, going idle")
            await self._end_session(ReceiverState.IDLE, None, kick = False)

    async def _display_code(self, gen: int) -> None:
        async with self._display_lock:
            if gen != self._gen or self._key is None:
                print("session ended before the code could be shown")
                return

            code = self._key.code # key can disappear while awaiting
            await self._scheduler.pause() # or it would draw over the code
            await config.backup()
            await config.write(
                SetConfigRequest(
                    type = ConfigTypes.TEXT,
                    config = TextConfig(
                        text = f"Pairing code:\n{code}\n\n{_UI_URL}",
                        max_size = 18
                    )
                )
            )

    def _set_state(self, state: ReceiverState, extra: str | None = None) -> None:
        if extra and state not in [ReceiverState.WAITING, ReceiverState.CLOSED]:
            raise ValueError("can't write extra for this state")
        self._state = state
        self._state_extra = extra

    async def _respond(self, res: Response, key: Key, gen: int) -> None:
        data = res.model_dump_json(exclude_none = True)
        enc = await key.encrypt(data)

        if gen != self._gen:
            return

        self._tx = enc
        self._res_i = 0

    async def _handle_safe(self, frame: bytes, key: Key | None, gen: int) -> None:
        try:
            assert key is not None # impossible
            await self._handle(frame, key, gen)
        except Exception as _:  # noqa: BLE001
            traceback.print_exc()
            if key is not None:
                await self._respond(Response(
                    ok = False,
                    error = "unexpected error"
                ), key, gen)
        finally:
            if gen == self._gen:
                self._last_ping = time.time()
                self._busy = False

    async def _reject(self, key: Key | None, gen: int, error: str) -> None:
        try:
            assert key is not None # impossible
            await self._respond(Response(ok = False, error = error), key, gen)
        finally:
            if gen == self._gen:
                self._last_ping = time.time()
                self._busy = False

    async def _handle(self, frame: bytes, key: Key, gen: int) -> None:
        try:
            plain = await key.decrypt(frame)

        except CryptFailedError:
            if gen != self._gen:
                return

            if self._state == ReceiverState.WAITING:
                self._auth_attempts += 1
                if self._auth_attempts > _MAX_AUTH_ATTEMPTS:
                    print("too many failed auth attempts on new session")
                    await self._disconnect(self._owner, "failed authentication")
                else:
                    self._set_state(ReceiverState.WAITING, str(self._auth_attempts))
            return

        if gen != self._gen:
            return

        try:
            req = Request.model_validate_json(plain)
        except ValidationError as e:
            await self._respond(Response(
                ok = False,
                error = _describe(e)
            ), key, gen)
            return

        if self._state == ReceiverState.WAITING:
            if req.hello:
                async with self._display_lock:
                    await config.restore()
                    await self._scheduler.resume()
                if gen != self._gen:
                    return
                self._set_state(ReceiverState.OK)
                await self._respond(Response(
                    ok = True
                ), key, gen)
            else:
                await self._respond(Response(
                    ok = False,
                    error = "not live"
                ), key, gen)
            return

        if req.hello:
            await self._respond(Response(
                ok = False,
                error = "already live"
            ), key, gen)

        elif req.set_network:
            try:
                await nmcli.set_network(
                    req.set_network.ssid,
                    req.set_network.passkey
                )
                res = Response(ok = True)
            except nmcli.NetworkError as e:
                # Not a crash: the network was wrong or out of reach. Say so.
                print(f"set_network failed: {e}")
                res = Response(ok = False, error = str(e))
            await self._respond(res, key, gen)

        elif req.set_config:
            # A single config is a program of one screen.
            await self._scheduler.set_program(SetScreensRequest(
                screens = [Screen(type = req.set_config.type, config = req.set_config.config)]
            ))
            await self._respond(Response(
                ok = True
            ), key, gen)

        elif req.set_screens:
            await self._scheduler.set_program(req.set_screens)
            await self._respond(Response(
                ok = True
            ), key, gen)

        elif req.ping:
            await self._respond(Response(
                ok = True
            ), key, gen)

        elif req.get_config:
            await self._respond(Response(
                ok = True,
                config = await self._scheduler.get_program()
            ), key, gen)

        else:
            await self._respond(Response(
                ok = False,
                error = "command not implemented"
            ), key, gen)

    async def _end_session(
        self,
        state: ReceiverState,
        reason: str | None,
        kick: bool
    ) -> None:
        if self._state not in [ReceiverState.WAITING, ReceiverState.OK]:
            return

        dev = self._owner

        self._gen += 1
        self._owner = None
        self._key = None
        self._rx = bytearray()
        self._tx = None
        self._res_i = 0
        self._busy = False
        self._set_state(state, reason)  # a new session may begin from here

        async with self._display_lock:
            await config.restore()
            await self._scheduler.resume()

        if kick and dev is not None:
            assert self._bluez is not None # impossible
            await self._bluez.disconnect(dev)

    async def _disconnect(self, dev: str | None, reason: str) -> None:
        await self._end_session(ReceiverState.CLOSED, reason, kick = True)

    async def _watch(self) -> None:
        while True:
            try:
                if self._state == ReceiverState.WAITING:
                    assert self._last_ping is not None # impossible
                    if time.time() > self._last_ping + _INIT_TIMEOUT_SECONDS:
                        print("timeout waiting for authentication")
                        await self._disconnect(self._owner, "auth timeout")

                elif self._state not in [ReceiverState.CLOSED, ReceiverState.IDLE]:
                    assert self._last_ping is not None # impossible
                    if not self._busy and time.time() > self._last_ping + _TIMEOUT_INTERVAL_SECONDS:
                        print("session timed out")
                        await self._disconnect(self._owner, "session timeout")
            except Exception:  # noqa: BLE001
                traceback.print_exc()

            await asyncio.sleep(1)


def _describe(e: ValidationError) -> str:
    """One line saying what is wrong with a request, e.g.
    "set_config.config.elements.2.text.algin: Extra inputs are not permitted"."""
    msg = "invalid request: " + "; ".join(
        f"{'.'.join(str(p) for p in err['loc'])}: {err['msg']}" for err in e.errors()
    )
    if len(msg) > _MAX_ERROR_LENGTH:
        msg = msg[:_MAX_ERROR_LENGTH - 3] + "..."
    return msg

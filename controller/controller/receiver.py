import asyncio
import os
import traceback
from enum import StrEnum

from bless import (
    BlessGATTCharacteristic,  # pyright: ignore[reportPrivateImportUsage]
    BlessServer,  # pyright: ignore[reportPrivateImportUsage]
    GATTAttributePermissions,  # pyright: ignore[reportPrivateImportUsage]
    GATTCharacteristicProperties,  # pyright: ignore[reportPrivateImportUsage]
)

from controller.controller import nmcli

from . import config
from .crypto import CryptFailedError, Key
from .data import ConfigTypes, Request, Response, SetConfigRequest, TextConfig

_SERVICE_UUID = "7fe70d7a-a4a2-4678-9ee3-24f1f67028a0"
_SESSION_UUID = "045d6273-9b50-46a3-b53b-fb6403f6899f"
_DATA_UUID    = "f4dc3e7f-961f-4c5e-934b-21b107f6137e"
_STATUS_UUID  = "50ae7e65-64fb-4367-9c8d-aa9eaead89c5"
_RESP_UUID    = "1b8a00fb-b31a-4caf-a774-34503becbcf8"
_RESP_I_UUID  = "5646c6ac-107e-41bc-8b94-79cac18ec64e"

_SERVER_NAME = "pipaper"

_UI_URL = "pipaper.csenneff.dev"

_INIT_TIMEOUT_SECONDS = 180

_FIRST = 1
_LAST = 2

_MAX_RX_SIZE = 20480

class ReceiverState(StrEnum):
    IDLE = "IDLE"
    WAITING = "WAITING"
    OK = "OK"
    ERROR = "ERROR"
    CLOSED = "CLOSED"

class Receiver:
    _server: BlessServer
    _rx: bytearray
    _tx: bytes | None
    _state: ReceiverState
    _res_i: int
    _state_extra: str | None

    def __init__(self, server: BlessServer | None = None, key: Key | None = None):
        self._server = server or BlessServer(name = _SERVER_NAME)
        self._key = key or Key()
        self._rx = bytearray()
        self._tx = None
        self._state = ReceiverState.IDLE
        self._state_extra = None
        self._response = None
        self._res_i = 0
        self._server.read_request_func = self._on_read
        self._server.write_request_func = self._on_write

    def _on_read(self, char: BlessGATTCharacteristic) -> bytearray:
        if char.uuid == _SESSION_UUID:
            if self._state == ReceiverState.IDLE or self._state == ReceiverState.CLOSED:
                self._key.start()
                asyncio.get_running_loop().run_until_complete(
                    self._display_code()
                )
                print(f"code: {self._key.code}")
                self._state = ReceiverState.WAITING

            elif self._state == ReceiverState.WAITING:
                return bytearray(self._key.salt)

            return bytearray()

        elif char.uuid == _STATUS_UUID:
            sid = ""
            if self._key:
                sid = self._key.sid.hex()
            res = f"{sid}:{self._state}"
            if self._state_extra:
                res += f":{self._state_extra}"
            return bytearray(res.encode())

        elif char.uuid == _RESP_UUID:
            if self._tx is None:
                return bytearray()
            mtu = self._server.mtu or 23
            room = mtu - 1 - 16
            data = self._tx[self._res_i:self._res_i + room]
            return bytearray(self._key.sid + len(self._tx).to_bytes(4, "big") + self._res_i.to_bytes(4, "big") + data)

        return bytearray()

    async def _on_write(self, char: BlessGATTCharacteristic, value: bytearray) -> None:
        if char.uuid == _DATA_UUID:
            if self._state not in [
                ReceiverState.OK,
                ReceiverState.WAITING,
                ReceiverState.ERROR
            ]:
                print("warn: data request attempt in invalid state")
                return

            if len(value) < 10:
                print("warn: data request has invalid length")
                return

            flags, sid, chunk = value[0], bytes(value[1:9]), value[9:]

            if sid != self._key.sid:
                print("warn: invalid SID on data write, ignoring")
                return

            if flags & _FIRST:
                self._rx.clear()

            elif self._state == ReceiverState.ERROR:
                print("warn: new message on errored stream, ignoring")
                return

            self._rx += chunk
            if len(self._rx) > _MAX_RX_SIZE:
                print("warn: above max RX size, ignoring")
                self._set_state(ReceiverState.ERROR, "message too large")
                return

            if flags & _LAST:
                frame = bytes(self._rx)
                self._rx = bytearray()

                asyncio.get_running_loop().create_task(
                    self._handle(frame)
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

    async def _display_code(self) -> None:
        await config.backup()
        await config.write(
            SetConfigRequest(
                type = ConfigTypes.TEXT,
                config = TextConfig(
                    text = f"Pairing code: {self._key.code}\nVisit {_UI_URL} in Chrome"
                )
            )
        )

    def _set_state(self, state: ReceiverState, extra: str | None = None) -> None:
        if extra and state not in [ReceiverState.CLOSED, ReceiverState.ERROR]:
            raise ValueError("can't write extra for this state")
        self._state = state
        self._state_extra = extra

    async def _respond(self, res: Response) -> None:
        data = res.model_dump_json()
        enc = await self._key.encrypt(data)

        self._tx = enc
        self._res_i = 0

    async def _handle_safe(self, frame: bytes) -> None:
        try:
            await self._handle(frame)
        except Exception as _:  # noqa: BLE001
            traceback.print_exc()
            self._set_state(ReceiverState.ERROR, "error while handling request")

    async def _handle(self, frame: bytes) -> None:
        try:
            plain = await self._key.decrypt(frame)

        except CryptFailedError:
            self._set_state(ReceiverState.ERROR, "couldn't decypt message")
            return

        req = Request.model_validate_json(plain)

        if req.hello:
            await self._respond(Response(
                ok = True
            ))
            return

        elif req.set_network:
            await nmcli.set_network(
                req.set_network.ssid,
                req.set_network.passkey
            )
            await self._respond(Response(
                ok = True
            ))
            return

        elif req.set_config:
            await config.write(
                req.set_config
            )
            await self._respond(Response(
                ok = True
            ))
            return

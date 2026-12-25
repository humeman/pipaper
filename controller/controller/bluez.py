

from collections.abc import Callable, Coroutine
from typing import Any

from dbus_next.aio import MessageBus
from dbus_next.message import Message, MessageType

from .tasks import Tasks


class BlueZ:
    _on_connect: Callable[[str], Coroutine[Any, Any, None]]
    _on_disconnect: Callable[[str], Coroutine[Any, Any, None]]
    _bus: MessageBus
    _tasks: Tasks

    def __init__(
        self,
        bus: MessageBus,
        on_connect: Callable[[str], Coroutine[Any, Any, None]],
        on_disconnect: Callable[[str], Coroutine[Any, Any, None]]
    ) -> None:
        self._bus = bus
        self._on_connect = on_connect
        self._on_disconnect = on_disconnect
        self._tasks = Tasks()

    def _throw(self, msg: Message | None) -> Message | None:
        if msg is None:
            return None
        if msg.message_type == MessageType.ERROR:
            raise RuntimeError(f"dbus error: {msg.error_name} {msg.body}")
        return msg

    async def start(self) -> None:
        self._throw(
            await self._bus.call(Message(
                destination = "org.freedesktop.DBus",
                path = "/org/freedesktop/DBus",
                interface = "org.freedesktop.DBus",
                member = "AddMatch",
                signature = "s",
                body = [
                    "type='signal',"  # noqa: ISC004
                    "sender='org.bluez',"
                    "interface='org.freedesktop.DBus.Properties',"
                    "member='PropertiesChanged',"
                    "arg0='org.bluez.Device1'"
                ]
            ))
        )
        self._bus.add_message_handler(self._on_message)

    def _on_message(self, msg: Message):
        if (
            msg.message_type == MessageType.SIGNAL
            and msg.member == "PropertiesChanged"
            and msg.signature == "sa{sv}as"
            and msg.body[0] == "org.bluez.Device1"
            and "Connected" in msg.body[1]
        ):
            dev = msg.path
            if msg.body[1]["Connected"].value:
                self._tasks.run(self._on_connect(dev))
            else:
                self._tasks.run(self._on_disconnect(dev))

    async def disconnect(self, path) -> None:
        try:
            self._throw(
                await self._bus.call(Message(
                    destination = "org.bluez",
                    path = path,
                    interface = "org.bluez.Device1",
                    member = "Disconnect"
                ))
            )
            print(f"disconnected {path}")
        except Exception as e:  # noqa: BLE001
            print(f"couldn't disconnect {path}: {e}")

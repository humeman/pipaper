from enum import StrEnum
from typing import Self

from pydantic import BaseModel, model_validator


class RequestType(StrEnum):
    SET_NETWORK = "SET_NETWORK"
    SET_CONFIG = "SET_CONFIG"

class SetNetworkRequest(BaseModel):
    ssid: str
    passkey: str

class ConfigTypes(StrEnum):
    TEXT = "TEXT"

class TextConfig(BaseModel):
    text: str
    max_size: int | None = None

class SetConfigRequest(BaseModel):
    type: ConfigTypes
    config: TextConfig

class HelloRequest(BaseModel):
    pass

class Request(BaseModel):
    set_network: SetNetworkRequest | None
    set_config: SetConfigRequest | None
    hello: HelloRequest | None

    @model_validator(mode='after')
    def confirm(self) -> Self:
        sets = [
            self.set_network is None,
            self.set_config is None,
            self.hello is None
        ]

        if sum([(1 if x else 0) for x in sets]) != 1:
            raise ValueError("exactly one request required")

        return self

class Response(BaseModel):
    ok: bool
    error: str | None = None

    @model_validator(mode='after')
    def confirm(self) -> Self:
        if not self.ok:
            if self.error is None:
                raise ValueError("non-ok response requires an error message")
        else:
            pass

        return self

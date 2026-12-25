import asyncio
import hashlib
import os
import secrets

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_CODE_CHARS = "abcdefghjkmnpqrstuvwxyz23456789"
_CRYPT_ITERATIONS = 600000
_CRYPT_DKLEN = 32
_HKDF_INFO = b"pipaper 1"

class CryptFailedError(RuntimeError):
    pass

class Key:
    code: str
    salt: bytes
    sid: bytes
    _keys: asyncio.Future | None
    _flip: bool

    def __init__(self, code: str | None = None, salt: bytes | None = None, flip: bool = False) -> None:
        if code is None:
            self.code = "".join(
                [secrets.choice(_CODE_CHARS) for _ in range(12)]
            )
        else:
            if len(code) != 12 or not all(x in _CODE_CHARS for x in code):
                raise ValueError("invalid code (must follow character set and be 12 characters long)")
            self.code = code

        if salt is None:
            self.salt = os.urandom(16)
        else:
            if len(salt) != 16:
                raise ValueError("salt must be 16 bytes")
            self.salt = salt
        self.sid = self.salt[:8]
        self._flip = flip
        self._keys = None

    def _generate_keys(self) -> tuple[bytes, bytes]:
        crypt = hashlib.pbkdf2_hmac(
            "sha256",
            self.code.encode(),
            self.salt,
            _CRYPT_ITERATIONS,
            _CRYPT_DKLEN
        )
        hkdf = HKDF(
            algorithm = hashes.SHA256(),
            length = _CRYPT_DKLEN * 2,
            salt = None,
            info = _HKDF_INFO,
        ).derive(crypt)
        if self._flip:
            return hkdf[32:], hkdf[:32]
        return hkdf[:32], hkdf[32:]

    def start(self) -> None:
        if self._keys is None:
            self._keys = asyncio.get_running_loop().run_in_executor(
                None, self._generate_keys
            )

    async def _get_keys(self) -> tuple[bytes, bytes]:
        self.start()
        assert self._keys is not None # impossible
        return await asyncio.shield(self._keys)

    async def encrypt(self, content: str) -> bytes:
        _, out_key = await self._get_keys()
        iv = os.urandom(12)
        return iv + AESGCM(out_key).encrypt(
            iv, content.encode(), self.salt
        )

    async def decrypt(self, content: bytes) -> str:
        if len(content) < 12 + 16:
            raise CryptFailedError("message too short")
        in_key, _ = await self._get_keys()
        try:
            return AESGCM(in_key).decrypt(content[:12], content[12:], self.salt).decode()
        except InvalidTag as e:
            raise CryptFailedError(e)
        except UnicodeDecodeError as e:
            raise CryptFailedError(e)

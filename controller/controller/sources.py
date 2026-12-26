import asyncio
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlsplit

import httpx

from . import pbm

# What we're willing to download for one element. Bigger responses are refused
# rather than truncated.
MAX_TEXT_BYTES = 4096
MAX_IMAGE_BYTES = 128 * 1024

FETCH_TIMEOUT_SECONDS = 10.0


class FetchError(Exception):
    """A source couldn't be read. The message is safe to log: it never
    contains the key, or anything but the host of the url."""


@dataclass(frozen = True, repr = False)
class SourceRef:
    """Identifies one thing to fetch: elements asking for the same ref share a download."""

    kind: Literal["text", "image"]
    url: str
    key: str | None = field(default = None)
    insecure: bool = False   # don't verify the server's certificate

    def __repr__(self) -> str:
        # Urls often carry tokens in the query and the key is a secret: show neither.
        return f"SourceRef({self.kind} {self.host})"

    @property
    def host(self) -> str:
        return urlsplit(self.url).netloc


class Fetcher:
    def __init__(self) -> None:
        # Verifying and non-verifying connections never share a client (or a pool).
        self._clients: dict[bool, httpx.AsyncClient] = {}

    def _client(self, insecure: bool) -> httpx.AsyncClient:
        if insecure not in self._clients:
            # Redirects are refused, not followed, so a key can't be carried to another host.
            self._clients[insecure] = httpx.AsyncClient(
                follow_redirects = False,
                headers = {"User-Agent": "pipaper"},
                verify = not insecure,
            )
        return self._clients[insecure]

    async def fetch(self, ref: SourceRef) -> str | bytes:
        """GET the source. Text comes back as a string, images as validated PBM bytes."""
        client = self._client(ref.insecure)

        headers = {"Accept": "text/plain" if ref.kind == "text" else "application/octet-stream"}
        if ref.key:
            headers["Authorization"] = f"Bearer {ref.key}"
        limit = MAX_TEXT_BYTES if ref.kind == "text" else MAX_IMAGE_BYTES

        body = bytearray()
        try:
            async with asyncio.timeout(FETCH_TIMEOUT_SECONDS * 2):
                async with client.stream("GET", ref.url, headers = headers, timeout = FETCH_TIMEOUT_SECONDS) as res:
                    if res.status_code != 200:
                        raise FetchError(f"{ref.host}: HTTP {res.status_code}")
                    declared = res.headers.get("content-length", "")
                    if declared.isdigit() and int(declared) > limit:
                        raise FetchError(f"{ref.host}: response too large")
                    async for chunk in res.aiter_bytes():
                        body += chunk
                        if len(body) > limit:
                            raise FetchError(f"{ref.host}: response too large")
        except FetchError:
            raise
        except (TimeoutError, httpx.TimeoutException) as e:
            raise FetchError(f"{ref.host}: timed out") from e
        except (httpx.HTTPError, OSError) as e:
            raise FetchError(f"{ref.host}: {type(e).__name__}") from e

        if ref.kind == "text":
            return clean_text(bytes(body))

        try:
            pbm.check(bytes(body))
        except pbm.PbmError as e:
            raise FetchError(f"{ref.host}: {e}") from e
        return bytes(body)

    async def close(self) -> None:
        clients, self._clients = list(self._clients.values()), {}
        for client in clients:
            await client.aclose()


def clean_text(raw: bytes) -> str:
    """Decode a text response for display: bad UTF-8 becomes U+FFFD, control
    characters other than newlines and tabs are dropped, trailing whitespace goes."""
    text = raw.decode("utf-8", errors = "replace")
    return "".join(c for c in text if c in "\n\t" or (c >= " " and c != "\x7f")).rstrip()

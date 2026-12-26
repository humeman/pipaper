import datetime
import ipaddress
import ssl
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from controller import sources
from controller.sources import FetchError, Fetcher, SourceRef

P4 = b"P4\n8 2\n\xff\x00"


class Api(BaseHTTPRequestHandler):
    seen: list[dict] = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        Api.seen.append({"path": self.path, "headers": dict(self.headers)})
        routes = {
            "/text": (200, b"hello\r\nworld \n\n", {}),
            "/utf8": (200, "café \x07bell\x00".encode(), {}),
            "/bad-utf8": (200, b"ok \xff\xfe", {}),
            "/pbm": (200, P4, {}),
            "/not-pbm": (200, b"GIF89a....", {}),
            "/truncated-pbm": (200, b"P4\n8 8\n\xff", {}),
            "/huge-text": (200, b"x" * 5000, {}),
            "/huge-image": (200, b"P4\n8 8\n" + b"\x00" * (200 * 1024), {}),
            "/missing": (404, b"nope", {}),
            "/redirect": (302, b"", {"Location": "/text"}),
            "/empty": (204, b"", {}),
        }
        if self.path.split("?")[0] == "/slow":
            time.sleep(2)
        status, body, headers = routes.get(self.path.split("?")[0], (200, b"?", {}))
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class FetchTest(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    async def asyncSetUp(self):
        Api.seen.clear()
        self.f = Fetcher()

    async def asyncTearDown(self):
        await self.f.close()

    def ref(self, path: str, kind="text", key=None) -> SourceRef:
        return SourceRef(kind, self.base + path, key)

    async def failure(self, path: str, kind="text") -> str:
        with self.assertRaises(FetchError) as cm:
            await self.f.fetch(self.ref(path, kind))
        return str(cm.exception)

    async def test_text(self):
        self.assertEqual(await self.f.fetch(self.ref("/text")), "hello\nworld")
        self.assertEqual(await self.f.fetch(self.ref("/utf8")), "café bell")
        self.assertEqual(await self.f.fetch(self.ref("/bad-utf8")), "ok ��")

    async def test_image(self):
        self.assertEqual(await self.f.fetch(self.ref("/pbm", "image")), P4)

    async def test_key_is_sent_as_a_bearer_token_only_when_given(self):
        await self.f.fetch(self.ref("/text", key="s3cret"))
        await self.f.fetch(self.ref("/text"))
        with_key, without = Api.seen
        self.assertEqual(with_key["headers"]["Authorization"], "Bearer s3cret")
        self.assertNotIn("Authorization", without["headers"])

    async def test_failures(self):
        self.assertIn("HTTP 404", await self.failure("/missing"))
        self.assertIn("HTTP 204", await self.failure("/empty"))
        self.assertIn("HTTP 302", await self.failure("/redirect"))     # never followed
        self.assertEqual([r["path"] for r in Api.seen], ["/missing", "/empty", "/redirect"])
        self.assertIn("too large", await self.failure("/huge-text"))
        self.assertIn("too large", await self.failure("/huge-image", "image"))
        self.assertIn("PBM", await self.failure("/not-pbm", "image"))
        self.assertIn("truncated", await self.failure("/truncated-pbm", "image"))

    async def test_unreachable_and_slow(self):
        dead = SourceRef("text", "http://127.0.0.1:1/x", "k")
        with self.assertRaises(FetchError) as cm:
            await self.f.fetch(dead)
        self.assertIn("127.0.0.1:1", str(cm.exception))

        sources.FETCH_TIMEOUT_SECONDS, saved = 0.3, sources.FETCH_TIMEOUT_SECONDS
        try:
            self.assertIn("timed out", await self.failure("/slow"))
        finally:
            sources.FETCH_TIMEOUT_SECONDS = saved

    async def test_errors_never_contain_the_key_or_query(self):
        ref = SourceRef("text", self.base + "/missing?token=queryseekrit", "keyseekrit")
        with self.assertRaises(FetchError) as cm:
            await self.f.fetch(ref)
        self.assertNotIn("seekrit", str(cm.exception))
        self.assertNotIn("seekrit", repr(ref))


def self_signed_context(host: str) -> ssl.SSLContext:
    """A server-side TLS context with a throwaway certificate nothing trusts."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])
    now = datetime.datetime.now(datetime.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes = 1))
        .not_valid_after(now + datetime.timedelta(days = 1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(host))]), critical = False)
        .sign(key, hashes.SHA256())
    )
    with tempfile.TemporaryDirectory() as d:
        (cert_path, key_path) = (f"{d}/cert.pem", f"{d}/key.pem")
        with open(cert_path, "wb") as f:
            f.write(cert.public_bytes(serialization.Encoding.PEM))
        with open(key_path, "wb") as f:
            f.write(key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ))
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert_path, key_path)
    return ctx


class SelfSignedTest(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        cls.server.socket = self_signed_context("127.0.0.1").wrap_socket(cls.server.socket, server_side = True)
        cls.url = f"https://127.0.0.1:{cls.server.server_port}/text"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    async def asyncSetUp(self):
        Api.seen.clear()
        self.f = Fetcher()

    async def asyncTearDown(self):
        await self.f.close()

    async def test_refused_unless_the_source_says_insecure(self):
        with self.assertRaises(FetchError) as cm:
            await self.f.fetch(SourceRef("text", self.url, "s3cret"))
        self.assertIn("127.0.0.1", str(cm.exception))
        self.assertEqual(Api.seen, [])   # failed in the handshake: the key never went out

    async def test_accepted_when_the_source_says_insecure(self):
        ref = SourceRef("text", self.url, "s3cret", insecure = True)
        self.assertEqual(await self.f.fetch(ref), "hello\nworld")
        self.assertEqual(Api.seen[0]["headers"]["Authorization"], "Bearer s3cret")

    async def test_insecure_does_not_loosen_other_sources(self):
        await self.f.fetch(SourceRef("text", self.url, insecure = True))
        with self.assertRaises(FetchError):
            await self.f.fetch(SourceRef("text", self.url))   # the same url, same fetcher, still checked
        self.assertNotEqual(SourceRef("text", self.url), SourceRef("text", self.url, insecure = True))


if __name__ == "__main__":
    unittest.main()

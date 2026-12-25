#!/usr/bin/env python3
"""Regenerates vectors.json from the REAL controller crypto, so the JS client is checked against it.

    controller/.venv/bin/python app/test/gen_vectors.py

Run it again whenever controller/controller/crypto.py changes.
"""
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "controller"))

from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # noqa: E402

from controller import crypto  # noqa: E402

CASES = [
    # (name, code, salt, c2s plaintext, s2c plaintext, iv for c2s, iv for s2c)
    ("basic", "abcdefghjkmn", bytes(range(16)),
     '{"hello": {}}', '{"ok":true,"error":null}', bytes(range(12)), bytes(range(100, 112))),
    ("unicode", "p2q3r4s5t6u7", bytes.fromhex("f0e1d2c3b4a5968778695a4b3c2d1e0f"),
     '{"set_config": {"type": "TEXT", "config": {"text": "café — 日本語 \U0001f600", "max_size": 20}}}',
     '{"ok":false,"error":"nmcli failed (4): bad password"}', bytes([7] * 12), bytes([9] * 12)),
]


async def main() -> None:
    out = []
    for name, code, salt, c2s_plain, s2c_plain, c2s_iv, s2c_iv in CASES:
        key = crypto.Key(code, salt)                    # the Pi's view: in = client->Pi, out = Pi->client
        in_key, out_key = key._generate_keys()
        c2s = c2s_iv + AESGCM(in_key).encrypt(c2s_iv, c2s_plain.encode(), salt)
        s2c = s2c_iv + AESGCM(out_key).encrypt(s2c_iv, s2c_plain.encode(), salt)
        # Sanity: the real Pi-side class must accept the client->Pi frame.
        assert await key.decrypt(c2s) == c2s_plain, "Key.decrypt rejected the c2s vector"
        out.append({
            "name": name, "code": code, "salt": salt.hex(),
            "keys": {"toPi": in_key.hex(), "fromPi": out_key.hex()},
            "c2s": {"iv": c2s_iv.hex(), "plaintext": c2s_plain, "frame": c2s.hex()},
            "s2c": {"iv": s2c_iv.hex(), "plaintext": s2c_plain, "frame": s2c.hex()},
        })
    path = Path(__file__).with_name("vectors.json")
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {path.relative_to(ROOT)} ({len(out)} cases, PBKDF2 iterations={crypto._CRYPT_ITERATIONS})")


asyncio.run(main())

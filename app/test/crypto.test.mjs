import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { fromHex, toHex, utf8Encode } from "../js/bytes.js";
import {
  decryptMessage, deriveKeyBytes, deriveKeys, encryptMessage, importClientKeys, normalizeCode, validateCode,
} from "../js/crypto.js";
import { ErrorCode } from "../js/errors.js";

const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));

describe("pairing code", () => {
  it("normalizes case, spaces and dashes", () => {
    assert.equal(normalizeCode("ABCD-efgh jkmn"), "abcdefghjkmn");
    assert.equal(normalizeCode("  abcd\tefgh\njkmn "), "abcdefghjkmn");
  });

  it("accepts exactly 12 characters from the alphabet", () => {
    assert.equal(validateCode("abcdefghjkmn"), true);
    assert.equal(validateCode("p2q3r4s5t6u7"), true);
  });

  it("rejects wrong length and characters that are not in the alphabet", () => {
    assert.equal(validateCode(""), false);
    assert.equal(validateCode("abcdefghjkm"), false);      // 11
    assert.equal(validateCode("abcdefghjkmnp"), false);    // 13
    for (const bad of ["i", "l", "o", "0", "1", "-", " ", "A"]) {
      assert.equal(validateCode("abcdefghjkm" + bad), false, `char ${JSON.stringify(bad)}`);
    }
  });
});

describe("key derivation matches the Python controller", () => {
  for (const v of vectors) {
    it(`derives the same key bytes (${v.name})`, async () => {
      const bytes = await deriveKeyBytes(v.code, fromHex(v.salt));
      assert.equal(bytes.length, 64);
      assert.equal(toHex(bytes.slice(0, 32)), v.keys.toPi);
      assert.equal(toHex(bytes.slice(32)), v.keys.fromPi);
    });
  }

  it("a different salt or code gives different keys", async () => {
    const [v] = vectors;
    const base = toHex(await deriveKeyBytes(v.code, fromHex(v.salt)));
    assert.notEqual(toHex(await deriveKeyBytes(v.code, new Uint8Array(16))), base);
    assert.notEqual(toHex(await deriveKeyBytes("zzzzzzzzzzzz", fromHex(v.salt))), base);
  });
});

describe("message encryption matches the Python controller", () => {
  for (const v of vectors) {
    it(`encrypts byte-for-byte like Python (${v.name})`, async () => {
      const { send } = await deriveKeys(v.code, fromHex(v.salt));
      const frame = await encryptMessage(send, fromHex(v.salt), v.c2s.plaintext, fromHex(v.c2s.iv));
      assert.equal(toHex(frame), v.c2s.frame);
    });

    it(`decrypts what Python encrypted (${v.name})`, async () => {
      const { recv } = await deriveKeys(v.code, fromHex(v.salt));
      assert.equal(await decryptMessage(recv, fromHex(v.salt), fromHex(v.s2c.frame)), v.s2c.plaintext);
    });
  }
});

describe("decryptMessage rejects bad input", () => {
  const v = vectors[0];
  const salt = fromHex(v.salt);
  const rejects = (promise) => assert.rejects(promise, (e) => e.code === ErrorCode.CRYPTO);

  it("rejects a message that is too short", async () => {
    const { recv } = await deriveKeys(v.code, salt);
    await rejects(decryptMessage(recv, salt, new Uint8Array(0)));
    await rejects(decryptMessage(recv, salt, new Uint8Array(27)));
  });

  it("rejects any flipped bit (iv, ciphertext, tag)", async () => {
    const { recv } = await deriveKeys(v.code, salt);
    const frame = fromHex(v.s2c.frame);
    for (const at of [0, 11, 12, frame.length - 17, frame.length - 1]) {
      const bad = frame.slice();
      bad[at] ^= 1;
      await rejects(decryptMessage(recv, salt, bad));
    }
  });

  it("rejects a message from a different session (wrong salt as AAD)", async () => {
    const { recv } = await deriveKeys(v.code, salt);
    const otherSalt = salt.slice();
    otherSalt[0] ^= 1;
    await rejects(decryptMessage(recv, otherSalt, fromHex(v.s2c.frame)));
  });

  it("rejects the wrong key, and a client->Pi frame replayed as if it came from the Pi", async () => {
    const wrong = await deriveKeys("zzzzzzzzzzzz", salt);
    await rejects(decryptMessage(wrong.recv, salt, fromHex(v.s2c.frame)));
    const { recv } = await deriveKeys(v.code, salt);
    await rejects(decryptMessage(recv, salt, fromHex(v.c2s.frame)));   // different direction key
  });
});

describe("encryptMessage", () => {
  it("uses a fresh random IV each time", async () => {
    const v = vectors[0];
    const { send } = await deriveKeys(v.code, fromHex(v.salt));
    const a = await encryptMessage(send, fromHex(v.salt), "same");
    const b = await encryptMessage(send, fromHex(v.salt), "same");
    assert.notEqual(toHex(a.slice(0, 12)), toHex(b.slice(0, 12)));
    assert.notEqual(toHex(a), toHex(b));
  });

  it("produces iv || ciphertext || 16-byte tag", async () => {
    const v = vectors[0];
    const { send } = await deriveKeys(v.code, fromHex(v.salt));
    const frame = await encryptMessage(send, fromHex(v.salt), "hello");
    assert.equal(frame.length, 12 + utf8Encode("hello").length + 16);
  });

  it("rejects an IV of the wrong size", async () => {
    const v = vectors[0];
    const { send } = await deriveKeys(v.code, fromHex(v.salt));
    await assert.rejects(encryptMessage(send, fromHex(v.salt), "x", new Uint8Array(11)), RangeError);
  });

  it("round-trips through a Pi-side key (the roles swapped)", async () => {
    const v = vectors[0];
    const raw = await deriveKeyBytes(v.code, fromHex(v.salt));
    const swapped = new Uint8Array([...raw.slice(32), ...raw.slice(0, 32)]);   // what the Pi would use
    const client = await importClientKeys(raw);
    const pi = await importClientKeys(swapped);
    // Client sends with raw[0:32]; the "Pi" receives with the key it calls `in`, which is raw[0:32]:
    const { subtle } = globalThis.crypto;
    const piIn = await subtle.importKey("raw", raw.slice(0, 32), "AES-GCM", false, ["decrypt"]);
    const frame = await encryptMessage(client.send, fromHex(v.salt), "ping");
    assert.equal(await decryptMessage(piIn, fromHex(v.salt), frame), "ping");
    assert.ok(pi.recv);
  });
});

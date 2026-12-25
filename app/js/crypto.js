// Pairing-code handling and message encryption. Mirrors controller/controller/crypto.py:
//
//   master = PBKDF2-HMAC-SHA256(code, salt, 600000 iterations, 32 bytes)
//   okm    = HKDF-SHA256(master, salt = none, info = "pipaper 1", 64 bytes)
//   client -> Pi key = okm[0:32]     (the Pi's "in" key)
//   Pi -> client key = okm[32:64]    (the Pi's "out" key)
//   message = iv(12) || AES-256-GCM(key, iv, plaintext, aad = salt) = iv || ciphertext || tag(16)
//
// Only Web Crypto is used, so there is nothing to install.

import {
  CODE_ALPHABET, CODE_LENGTH, HKDF_INFO, IV_LENGTH, KEY_LENGTH, PBKDF2_ITERATIONS, TAG_LENGTH,
} from "./constants.js";
import { concat, utf8Decode, utf8Encode } from "./bytes.js";
import { ErrorCode, PipaperError } from "./errors.js";

const subtle = () => globalThis.crypto.subtle;

/** Lowercase and strip spaces/dashes, so "ABCD-efgh jkmn" works as typed. */
export function normalizeCode(input) {
  return String(input).toLowerCase().replace(/[\s-]+/g, "");
}

/** True if `code` (already normalized) has the right length and only legal characters. */
export function validateCode(code) {
  if (code.length !== CODE_LENGTH) return false;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return false;
  return true;
}

/**
 * Derive the 64 raw key bytes for a code and salt: [client->Pi key (32)] [Pi->client key (32)].
 * Slow on purpose (600k PBKDF2 iterations): expect a few hundred ms.
 */
export async function deriveKeyBytes(code, salt) {
  const passwordKey = await subtle().importKey("raw", utf8Encode(code), "PBKDF2", false, ["deriveBits"]);
  const master = await subtle().deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    passwordKey,
    KEY_LENGTH * 8,
  );
  const hkdfKey = await subtle().importKey("raw", master, "HKDF", false, ["deriveBits"]);
  const okm = await subtle().deriveBits(
    // An empty salt is equivalent to the all-zero salt Python's HKDF(salt=None) uses.
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8Encode(HKDF_INFO) },
    hkdfKey,
    KEY_LENGTH * 2 * 8,
  );
  return new Uint8Array(okm);
}

/** Import 64 raw key bytes as the client's pair of non-extractable AES-GCM keys. */
export async function importClientKeys(keyBytes) {
  const [toPi, fromPi] = [keyBytes.slice(0, KEY_LENGTH), keyBytes.slice(KEY_LENGTH, KEY_LENGTH * 2)];
  return {
    send: await subtle().importKey("raw", toPi, "AES-GCM", false, ["encrypt"]),
    recv: await subtle().importKey("raw", fromPi, "AES-GCM", false, ["decrypt"]),
  };
}

/** Derive the client's { send, recv } keys. */
export async function deriveKeys(code, salt) {
  return importClientKeys(await deriveKeyBytes(code, salt));
}

/**
 * Encrypt a string for the Pi.
 * @param {CryptoKey} sendKey
 * @param {Uint8Array} salt the session salt, authenticated as AAD
 * @param {string} plaintext
 * @param {Uint8Array} [iv] fixed IV, for tests only; random by default
 * @returns {Promise<Uint8Array>} iv || ciphertext || tag
 */
export async function encryptMessage(sendKey, salt, plaintext, iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH))) {
  if (iv.length !== IV_LENGTH) throw new RangeError(`iv must be ${IV_LENGTH} bytes`);
  const sealed = await subtle().encrypt(
    { name: "AES-GCM", iv, additionalData: salt, tagLength: TAG_LENGTH * 8 },
    sendKey,
    utf8Encode(plaintext),
  );
  return concat(iv, new Uint8Array(sealed));
}

/**
 * Decrypt a message from the Pi.
 * @returns {Promise<string>}
 * @throws {PipaperError} CRYPTO if the message is too short, forged, or from another session
 */
export async function decryptMessage(recvKey, salt, message) {
  if (message.length < IV_LENGTH + TAG_LENGTH) {
    throw new PipaperError(ErrorCode.CRYPTO, "encrypted message is too short");
  }
  let opened;
  try {
    opened = await subtle().decrypt(
      { name: "AES-GCM", iv: message.slice(0, IV_LENGTH), additionalData: salt, tagLength: TAG_LENGTH * 8 },
      recvKey,
      message.slice(IV_LENGTH),
    );
  } catch {
    throw new PipaperError(ErrorCode.CRYPTO, "couldn't decrypt message (wrong key or tampered data)");
  }
  try {
    return utf8Decode(new Uint8Array(opened));
  } catch {
    throw new PipaperError(ErrorCode.CRYPTO, "decrypted message is not valid UTF-8");
  }
}

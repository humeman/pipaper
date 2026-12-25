// An in-process stand-in for the Pi, implementing the transport interface from js/transport.js.
// It follows the rules in controller/controller/receiver.py, but can be told to misbehave.
// (The real receiver is exercised separately by e2e.test.mjs.)

import { concat, equalBytes, fromHex, readU32be, toHex, u32be, utf8Decode, utf8Encode } from "../js/bytes.js";
import { deriveKeyBytes } from "../js/crypto.js";
import { PipaperError, ErrorCode } from "../js/errors.js";

const { subtle } = globalThis.crypto;

export const TEST_CODE = "abcdefghjkmn";
export const TEST_SALT = fromHex("0102030405060708090a0b0c0d0e0f10");

export class FakePi {
  /**
   * @param {object} [o]
   * @param {number} [o.mtu] reported in SESSION; also sizes RESP slices
   * @param {boolean} [o.busy] SESSION reads return empty
   * @param {(req: object) => any} [o.onRequest] returns { ok, error } (may be async or throw) for non-hello requests
   * @param {number} [o.maxAttempts] failed pairing attempts before the Pi closes the session
   */
  constructor({ mtu = 185, busy = false, onRequest = () => ({ ok: true, error: null }), maxAttempts = 10, code = TEST_CODE, salt = TEST_SALT } = {}) {
    Object.assign(this, { mtu, busy, onRequest, maxAttempts, code, salt });
    this.sid = salt.slice(0, 8);
    this.state = "IDLE";           // IDLE | WAITING | OK | CLOSED
    this.attempts = 0;
    this.closeReason = null;
    this.rx = new Uint8Array(0);
    this.tx = null;
    this.resIndex = 0;
    this.connected = false;
    this.handler = null;
    this.calls = [];               // every transport call, in order
    this.requests = [];            // decrypted requests the Pi accepted
    this.dataWrites = [];          // { flags } per DATA write, to check chunk ordering
    this.dropNext = null;          // set to an Error to make the next read/write fail
    this.keys = deriveKeyBytes(code, salt).then(async (raw) => ({
      fromClient: await subtle.importKey("raw", raw.slice(0, 32), "AES-GCM", false, ["decrypt"]),
      toClient: await subtle.importKey("raw", raw.slice(32), "AES-GCM", false, ["encrypt"]),
    }));
  }

  // ---- transport interface
  onDisconnect(handler) { this.handler = handler; }
  async connect() { this.calls.push("connect"); this.connected = true; }
  disconnect() { this.calls.push("disconnect"); this.connected = false; }

  async read(role) {
    this.#maybeFail();
    this.calls.push(`read ${role}`);
    if (role === "SESSION") return this.#readSession();
    if (role === "STATUS") return utf8Encode(this.statusText());
    if (role === "RESP") return this.#readResp();
    throw new Error(`unexpected read of ${role}`);
  }

  async write(role, bytes) {
    this.#maybeFail();
    this.calls.push(`write ${role}`);
    if (role === "DATA") return this.#writeData(bytes);
    if (role === "RESP_I") return this.#writeRespIndex(bytes);
    throw new Error(`unexpected write to ${role}`);
  }

  // ---- test controls
  statusText() {
    const sid = this.state === "WAITING" || this.state === "OK" ? toHex(this.sid) : "";   // the real Pi has no key once ended
    const extra = this.state === "WAITING" ? String(this.attempts) : this.state === "CLOSED" ? this.closeReason : null;
    return `${sid}:${this.state}${extra === null || extra === undefined ? "" : `:${extra}`}`;
  }

  /** The Pi ends the session (timeout, too many attempts, ...). */
  closeSession(reason) { this.state = "CLOSED"; this.closeReason = reason; this.tx = null; }

  /** The Bluetooth link drops under the client. */
  dropLink() { this.connected = false; this.handler?.(); }

  #maybeFail() {
    if (this.dropNext) { const e = this.dropNext; this.dropNext = null; throw e; }
  }

  #readSession() {
    if (this.busy) return new Uint8Array(0);
    if (this.state === "IDLE" || this.state === "CLOSED") { this.state = "WAITING"; this.attempts = 0; }
    if (this.state !== "WAITING") return new Uint8Array(0);
    return concat(this.salt, u32be(this.mtu));
  }

  #readResp() {
    if (this.state !== "OK" || this.tx === null) return new Uint8Array(0);
    const room = this.mtu - 1 - 16;
    return concat(this.sid, u32be(this.tx.length), u32be(this.resIndex), this.tx.slice(this.resIndex, this.resIndex + room));
  }

  #writeData(bytes) {
    if (this.state !== "WAITING" && this.state !== "OK") return;
    const flags = bytes[0];
    this.dataWrites.push({ flags, length: bytes.length });
    if (!equalBytes(bytes.slice(1, 9), this.sid)) return;
    if (flags & 1) this.rx = new Uint8Array(0);
    this.rx = concat(this.rx, bytes.slice(9));
    if (flags & 2) {
      const frame = this.rx;
      this.rx = new Uint8Array(0);
      this.tx = null;                 // the previous response is gone before the write is acknowledged
      this.resIndex = 0;
      setTimeout(() => this.#handle(frame).catch((e) => { this.lastError = e; }), 0);
    }
  }

  #writeRespIndex(bytes) {
    if (this.ignoreRespIndex) return;     // a misbehaving Pi that never moves its read cursor
    if (bytes.length !== 12 || !equalBytes(bytes.slice(0, 8), this.sid) || this.tx === null) return;
    const offset = readU32be(bytes, 8);
    if (offset <= this.tx.length) this.resIndex = offset;
  }

  async #handle(frame) {
    const { fromClient } = await this.keys;
    let request;
    try {
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: frame.slice(0, 12), additionalData: this.salt }, fromClient, frame.slice(12));
      request = JSON.parse(utf8Decode(new Uint8Array(plain)));
    } catch {
      if (this.state === "WAITING" && ++this.attempts > this.maxAttempts) this.closeSession("failed authentication");
      return;
    }
    if (this.state !== "WAITING" && this.state !== "OK") return;
    this.requests.push(request);

    if (request.hello && this.state === "WAITING") {
      this.state = "OK";
      return this.respond({ ok: true, error: null });
    }
    let response;
    try {
      response = await this.onRequest(request);
    } catch (e) {
      response = { ok: false, error: `unexpected error` };
    }
    if (response !== undefined) await this.respond(response);   // undefined = never answer (a hung operation)
  }

  /** Encrypt and publish a response (also usable directly by tests to inject odd ones). */
  async respond(response) {
    const { toClient } = await this.keys;
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const body = typeof response === "string" ? response : JSON.stringify(response);
    const sealed = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: this.salt }, toClient, utf8Encode(body));
    this.tx = concat(iv, new Uint8Array(sealed));
    this.resIndex = 0;
  }
}

export const domLikeError = (name, message) => Object.assign(new Error(message ?? name), { name });
export { PipaperError, ErrorCode };

// The session client: connect -> enter pairing code -> send requests, over any transport that
// implements the interface documented in transport.js.
//
//   const client = new PipaperClient(new WebBluetoothTransport());
//   await client.connect();            // from a click handler; the Pi now shows a pairing code
//   await client.authenticate(code);   // what the user read off the display
//   await client.setTextConfig("hello");
//   await client.disconnect();
//
// Failure policy (so callers know what to expect):
//   * WRONG_CODE, INVALID_CODE, REQUEST_FAILED, MESSAGE_TOO_LARGE, NOT_READY, BUSY leave the client usable.
//   * Everything else (link dropped, Pi closed the session, timeout, bad data) is fatal: the client moves
//     to CLOSED and the caller must connect() again. A request that times out is treated as fatal on
//     purpose, because responses carry no request id: a late answer could be mistaken for the next one.

import { MAX_REQUEST_LENGTH, MAX_RESPONSE_LENGTH, PI_STATE } from "./constants.js";
import { concat, equalBytes } from "./bytes.js";
import { decryptMessage, deriveKeys, encryptMessage, normalizeCode, validateCode } from "./crypto.js";
import { ErrorCode, PipaperError } from "./errors.js";
import {
  buildRespIndex, chunkFrame, chunkPayloadSize, decodeStatus, parseRespChunk, parseResponse, parseSession,
  requests, statusAttempts,
} from "./protocol.js";

export const ClientState = Object.freeze({
  DISCONNECTED: "disconnected",
  CONNECTING: "connecting",
  AWAITING_CODE: "awaiting-code",
  AUTHENTICATING: "authenticating",
  READY: "ready",
  CLOSED: "closed",
});

const DEFAULT_OPTIONS = Object.freeze({
  pollIntervalMs: 250,          // how often to poll while waiting on the Pi
  heartbeatMs: 5000,            // idle time before a ping; must stay well under the Pi's 15 s idle timeout
  timeoutsMs: Object.freeze({
    hello: 20000,
    ping: 10000,
    config: 15000,
    network: 60000,
    default: 15000,
  }),
});

const FATAL = new Set([
  ErrorCode.SESSION_CLOSED, ErrorCode.DISCONNECTED, ErrorCode.TRANSPORT,
  ErrorCode.PROTOCOL, ErrorCode.CRYPTO, ErrorCode.TIMEOUT,
]);

const LIVE_STATES = new Set([
  ClientState.CONNECTING, ClientState.AWAITING_CODE, ClientState.AUTHENTICATING, ClientState.READY,
]);

/** Runs async functions one at a time, in call order. */
class Mutex {
  #tail = Promise.resolve();
  run(fn) {
    const result = this.#tail.then(() => fn());
    this.#tail = result.then(() => {}, () => {});
    return result;
  }
}

const asPipaperError = (e) =>
  e instanceof PipaperError ? e : new PipaperError(ErrorCode.TRANSPORT, e?.message ?? String(e));

export class PipaperClient {
  #transport;
  #options;
  #listeners = new Map();
  #state = ClientState.DISCONNECTED;
  #closeError = null;
  #session = null;       // { salt, sid, sidHex, mtu, chunkSize }
  #keys = null;          // { send, recv }, only once authenticated
  #lock = new Mutex();
  #wakers = new Set();
  #lastActivity = 0;
  #heartbeat = null;

  /**
   * @param {object} transport see transport.js for the interface
   * @param {object} [options] pollIntervalMs, heartbeatMs, timeoutsMs (overrides, mainly for tests)
   */
  constructor(transport, options = {}) {
    this.#transport = transport;
    this.#options = {
      ...DEFAULT_OPTIONS,
      ...options,
      timeoutsMs: { ...DEFAULT_OPTIONS.timeoutsMs, ...options.timeoutsMs },
    };
    transport.onDisconnect(() => this.#onTransportDisconnect());
  }

  // ------------------------------------------------------------------ events and info

  /**
   * Events: "state" ({ state, reason }) and "log" (string).
   * @returns {() => void} unsubscribe
   */
  on(event, listener) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(listener);
    return () => this.#listeners.get(event)?.delete(listener);
  }

  get state() {
    return this.#state;
  }

  get info() {
    return {
      state: this.#state,
      sid: this.#session?.sidHex ?? null,
      mtu: this.#session?.mtu ?? null,
      chunkSize: this.#session?.chunkSize ?? null,
    };
  }

  // ------------------------------------------------------------------ session flow

  /** Open the Bluetooth link and start a session; the Pi then shows its pairing code. */
  async connect() {
    if (this.#state !== ClientState.DISCONNECTED && this.#state !== ClientState.CLOSED) {
      throw new PipaperError(ErrorCode.NOT_READY, `can't connect while ${this.#state}`);
    }
    this.#closeError = null;
    this.#session = null;
    this.#keys = null;
    this.#setState(ClientState.CONNECTING);

    try {
      await this.#transport.connect();
      this.#log("bluetooth connected");
      const session = parseSession(await this.#transport.read("SESSION"));
      this.#session = { ...session, chunkSize: chunkPayloadSize(session.mtu) };
      this.#log(`session ${session.sidHex} started (mtu ${session.mtu}, ${this.#session.chunkSize} bytes per write)`);
      this.#setState(ClientState.AWAITING_CODE);
      return this.info;
    } catch (e) {
      const error = asPipaperError(e);
      this.#close(error, ClientState.DISCONNECTED);
      throw error;
    }
  }

  /**
   * Prove we know the pairing code. On WRONG_CODE the session stays open for another attempt.
   * @param {string} code as typed; case, spaces and dashes are ignored
   */
  async authenticate(code) {
    this.#requireState(ClientState.AWAITING_CODE);
    const normalized = normalizeCode(code);
    if (!validateCode(normalized)) {
      throw new PipaperError(ErrorCode.INVALID_CODE, "the pairing code is 12 characters: letters a-z (no i, l or o) and digits 2-9");
    }

    this.#setState(ClientState.AUTHENTICATING);
    try {
      const keys = await deriveKeys(normalized, this.#session.salt);
      this.#ensureOpen();

      const baseline = await this.#readStatus();
      this.#assertSessionAlive(baseline);
      const attemptsBefore = statusAttempts(baseline) ?? 0;

      await this.#lock.run(async () => {
        await this.#sendMessage(requests.hello(), keys);
        const response = await this.#awaitHello(keys, attemptsBefore);
        if (!response.ok) throw new PipaperError(ErrorCode.REQUEST_FAILED, response.error ?? "the Pi refused the pairing");
      });

      this.#keys = keys;
      this.#touch();
      this.#setState(ClientState.READY);
      this.#startHeartbeat();
      this.#log("authenticated");
    } catch (e) {
      const error = asPipaperError(e);
      if (error.code === ErrorCode.WRONG_CODE || error.code === ErrorCode.REQUEST_FAILED) {
        if (this.#state === ClientState.AUTHENTICATING) this.#setState(ClientState.AWAITING_CODE);
      } else {
        this.#closeIfFatal(error);
      }
      throw error;
    }
  }

  /** Close the link and forget the session. */
  disconnect() {
    this.#close(new PipaperError(ErrorCode.DISCONNECTED, "disconnected"), ClientState.DISCONNECTED);
  }

  // ------------------------------------------------------------------ requests (READY only)

  async ping() {
    return this.#request(requests.ping(), this.#options.timeoutsMs.ping);
  }

  /**
   * Replace what the display shows with a text block.
   * @param {number} [maxSize] font size cap in pixels
   * @throws {PipaperError} INVALID_ARGUMENT if text/maxSize are unusable (nothing is sent)
   */
  async setTextConfig(text, maxSize) {
    return this.#request(this.#build(() => requests.setTextConfig(text, maxSize)), this.#options.timeoutsMs.config);
  }

  /**
   * Read back what the Pi is set to show: the same `{ duration?, screens: [...] }` that a set_screens
   * request takes (a single config set with setTextConfig comes back as a program of one screen), or
   * null if the Pi has nothing to report. Source keys are included, so it can be edited and sent back as is.
   * @returns {Promise<{ duration?: number, screens: object[] } | null>}
   */
  async getConfig() {
    const response = await this.#request(requests.getConfig(), this.#options.timeoutsMs.config);
    return response.config ?? null;
  }

  /**
   * Replace what the Pi shows with a list of screens (see getConfig for the shape). The Pi checks all of it
   * and says what is wrong in the REQUEST_FAILED message; nothing changes unless all of it is valid.
   * @param {{ duration?: number, screens: object[] }} program
   */
  async setScreens(program) {
    return this.#request(this.#build(() => requests.setScreens(program)), this.#options.timeoutsMs.config);
  }

  async setNetwork(ssid, passkey) {
    return this.#request(this.#build(() => requests.setNetwork(ssid, passkey)), this.#options.timeoutsMs.network);
  }

  /**
   * Send any request object. Resolves with the Pi's { ok, error }, and throws REQUEST_FAILED if ok is false.
   * @param {object} body e.g. { ping: {} }
   */
  request(body, { timeoutMs = this.#options.timeoutsMs.default } = {}) {
    return this.#request(body, timeoutMs);
  }

  /** Turn a request builder's TypeError/RangeError into a PipaperError the UI can show as ordinary input trouble. */
  #build(buildRequest) {
    try {
      return buildRequest();
    } catch (e) {
      if (e instanceof TypeError || e instanceof RangeError) throw new PipaperError(ErrorCode.INVALID_ARGUMENT, e.message);
      throw e;
    }
  }

  async #request(body, timeoutMs) {
    this.#requireState(ClientState.READY);
    try {
      const response = await this.#lock.run(async () => {
        this.#ensureOpen();
        await this.#sendMessage(body, this.#keys);
        return this.#awaitResponse(this.#keys, timeoutMs);
      });
      this.#touch();
      if (!response.ok) throw new PipaperError(ErrorCode.REQUEST_FAILED, response.error ?? "the Pi reported an error");
      return response;
    } catch (e) {
      const error = asPipaperError(e);
      this.#closeIfFatal(error);
      throw error;
    }
  }

  // ------------------------------------------------------------------ talking to the Pi

  async #sendMessage(body, keys) {
    const frame = await encryptMessage(keys.send, this.#session.salt, JSON.stringify(body));
    if (frame.length > MAX_REQUEST_LENGTH) {
      throw new PipaperError(ErrorCode.MESSAGE_TOO_LARGE, `request is ${frame.length} bytes; the limit is ${MAX_REQUEST_LENGTH}`);
    }
    for (const chunk of chunkFrame(frame, this.#session.sid, this.#session.chunkSize)) {
      this.#ensureOpen();
      await this.#transport.write("DATA", chunk);
    }
  }

  /** Wait for the answer to `hello`, noticing a wrong code via the Pi's failed-attempt counter. */
  async #awaitHello(keys, attemptsBefore) {
    const deadline = Date.now() + this.#options.timeoutsMs.hello;
    for (;;) {
      this.#ensureOpen();
      const status = await this.#readStatus();
      this.#assertSessionAlive(status);

      const attempts = statusAttempts(status);
      if (attempts !== null && attempts > attemptsBefore) {
        throw new PipaperError(ErrorCode.WRONG_CODE, `that code didn't work (failed attempt ${attempts})`, { attempts });
      }
      if (status.state === PI_STATE.OK) {
        const blob = await this.#readResponse();
        if (blob) return this.#decodeResponse(blob, keys);
      }
      if (Date.now() > deadline) throw new PipaperError(ErrorCode.TIMEOUT, "the Pi didn't answer the pairing request in time");
      await this.#sleep(this.#options.pollIntervalMs);
    }
  }

  /** Poll for the response to the request we just sent. */
  async #awaitResponse(keys, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      this.#ensureOpen();
      const blob = await this.#readResponse();
      if (blob) return this.#decodeResponse(blob, keys);

      // Nothing yet: make sure the session is still alive before waiting longer.
      const status = await this.#readStatus();
      this.#assertSessionAlive(status);
      if (Date.now() > deadline) throw new PipaperError(ErrorCode.TIMEOUT, `no answer from the Pi within ${timeoutMs} ms`);
      await this.#sleep(this.#options.pollIntervalMs);
    }
  }

  async #decodeResponse(blob, keys) {
    return parseResponse(await decryptMessage(keys.recv, this.#session.salt, blob));
  }

  /**
   * Read the whole encrypted response, or null if there isn't one yet. The Pi serves it in slices of
   * (MTU - 17) bytes: read a slice, then select the next offset through RESP_I and read again.
   */
  async #readResponse() {
    let chunk = parseRespChunk(await this.#transport.read("RESP"));
    if (chunk === null) return null;
    this.#checkRespChunk(chunk);

    if (chunk.offset !== 0) {                       // the Pi's cursor was left mid-response: rewind
      await this.#selectOffset(0);
      chunk = parseRespChunk(await this.#transport.read("RESP"));
      if (chunk === null) return null;
      this.#checkRespChunk(chunk);
      if (chunk.offset !== 0) throw new PipaperError(ErrorCode.PROTOCOL, "couldn't rewind the response");
    }

    const { total } = chunk;
    const parts = [chunk.data];
    let have = chunk.data.length;
    while (have < total) {
      this.#ensureOpen();
      await this.#selectOffset(have);
      const next = parseRespChunk(await this.#transport.read("RESP"));
      if (next === null) throw new PipaperError(ErrorCode.PROTOCOL, "the response vanished while reading it");
      this.#checkRespChunk(next);
      if (next.total !== total || next.offset !== have) {
        throw new PipaperError(ErrorCode.PROTOCOL, `unexpected response slice (offset ${next.offset}, wanted ${have})`);
      }
      parts.push(next.data);
      have += next.data.length;
    }
    if (have !== total) throw new PipaperError(ErrorCode.PROTOCOL, "response is longer than announced");
    return concat(...parts);
  }

  #checkRespChunk(chunk) {
    const bad = (message) => new PipaperError(ErrorCode.PROTOCOL, message);
    if (!equalBytes(chunk.sid, this.#session.sid)) throw bad("response belongs to a different session");
    if (chunk.total === 0 || chunk.total > MAX_RESPONSE_LENGTH) throw bad(`implausible response size ${chunk.total}`);
    if (chunk.data.length === 0 && chunk.offset < chunk.total) throw bad("empty response slice");
  }

  #selectOffset(offset) {
    return this.#transport.write("RESP_I", buildRespIndex(this.#session.sid, offset));
  }

  async #readStatus() {
    return decodeStatus(await this.#transport.read("STATUS"));
  }

  #assertSessionAlive(status) {
    if (status.state === PI_STATE.CLOSED) {
      throw new PipaperError(ErrorCode.SESSION_CLOSED, `the Pi closed the session: ${status.extra ?? "no reason given"}`, { reason: status.extra });
    }
    if (status.state === PI_STATE.IDLE) {
      throw new PipaperError(ErrorCode.SESSION_CLOSED, "the Pi ended the session", { reason: null });
    }
    if (status.sid !== this.#session.sidHex) {
      throw new PipaperError(ErrorCode.SESSION_CLOSED, "the Pi started a different session", { reason: null });
    }
  }

  // ------------------------------------------------------------------ heartbeat

  #startHeartbeat() {
    const token = {};
    this.#heartbeat = token;
    void (async () => {
      while (this.#heartbeat === token) {
        await this.#sleep(this.#options.heartbeatMs);
        if (this.#heartbeat !== token) return;
        if (Date.now() - this.#lastActivity < this.#options.heartbeatMs) continue;   // we talked recently
        try {
          await this.ping();
        } catch (e) {
          if (this.#heartbeat !== token) return;
          this.#log(`heartbeat failed: ${e.message}`);       // fatal errors already closed the client
        }
      }
    })();
  }

  // ------------------------------------------------------------------ lifecycle plumbing

  #onTransportDisconnect() {
    if (!LIVE_STATES.has(this.#state)) return;
    this.#close(new PipaperError(ErrorCode.DISCONNECTED, "the Bluetooth link dropped"), ClientState.CLOSED);
  }

  #closeIfFatal(error) {
    if (FATAL.has(error.code)) this.#close(error, ClientState.CLOSED);
  }

  /** Move to a terminal state, stop everything, and release the link. Idempotent. */
  #close(error, finalState) {
    if (!LIVE_STATES.has(this.#state)) return;
    this.#closeError = error;
    this.#heartbeat = null;
    this.#keys = null;
    this.#wake();
    try { this.#transport.disconnect(); } catch { /* the link may already be gone */ }
    if (finalState === ClientState.DISCONNECTED) this.#session = null;   // CLOSED keeps it, for context
    this.#setState(finalState, error.message);
  }

  /** Throws the reason we closed, so in-flight waits unwind with a meaningful error. */
  #ensureOpen() {
    if (!LIVE_STATES.has(this.#state)) {
      throw this.#closeError ?? new PipaperError(ErrorCode.DISCONNECTED, "not connected");
    }
  }

  #requireState(state) {
    if (this.#state !== state) {
      if (!LIVE_STATES.has(this.#state) && this.#closeError && state === ClientState.READY) throw this.#closeError;
      throw new PipaperError(ErrorCode.NOT_READY, `this needs the client to be ${state}, but it is ${this.#state}`);
    }
  }

  #setState(state, reason = null) {
    this.#state = state;
    this.#emit("state", { state, reason });
  }

  #touch() {
    this.#lastActivity = Date.now();
  }

  /** Sleep that ends early if the client closes, so nothing lingers after disconnect(). */
  #sleep(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.#wakers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.#wakers.add(wake);
    });
  }

  #wake() {
    for (const wake of [...this.#wakers]) wake();
  }

  #emit(event, payload) {
    for (const listener of [...(this.#listeners.get(event) ?? [])]) {
      try {
        listener(payload);
      } catch (e) {
        console.error(`pipaper: "${event}" listener threw`, e);
      }
    }
  }

  #log(message) {
    this.#emit("log", message);
  }
}

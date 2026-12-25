// Wire formats: everything that is bytes-in / bytes-out, with no BLE or crypto state.
// Mirrors controller/controller/{receiver,data}.py.

import {
  ATT_OVERHEAD, DATA_HEADER_LENGTH, FLAG_FIRST, FLAG_LAST, MAX_ATTRIBUTE_LENGTH,
  MIN_MTU, MTU_FIELD_LENGTH, PI_STATE, RESP_HEADER_LENGTH, SALT_LENGTH, SID_LENGTH,
} from "./constants.js";
import { concat, readU32be, toHex, u32be, utf8Decode } from "./bytes.js";
import { ErrorCode, PipaperError } from "./errors.js";

const protocolError = (message) => new PipaperError(ErrorCode.PROTOCOL, message);

// ---------------------------------------------------------------- SESSION characteristic

/**
 * Parse the SESSION read: salt(16) || mtu(u32, big endian).
 * An empty value means the Pi is busy with another session.
 */
export function parseSession(bytes) {
  if (bytes.length === 0) {
    throw new PipaperError(ErrorCode.BUSY, "the Pi is busy with another session, try again shortly");
  }
  if (bytes.length < SALT_LENGTH + MTU_FIELD_LENGTH) {
    throw protocolError(`SESSION value too short (${bytes.length} bytes)`);
  }
  const salt = bytes.slice(0, SALT_LENGTH);
  const sid = salt.slice(0, SID_LENGTH);
  const reportedMtu = readU32be(bytes, SALT_LENGTH);
  const mtu = Math.max(MIN_MTU, reportedMtu); // 0 or garbage -> the protocol minimum
  return { salt, sid, sidHex: toHex(sid), mtu };
}

/**
 * How many payload bytes fit in one DATA write: the ATT payload is MTU - 3 (and never more than a
 * characteristic can hold), minus our 9-byte header. Keeping every write within one ATT packet avoids
 * long writes, which the Pi side can't reassemble.
 */
export function chunkPayloadSize(mtu) {
  const writeLimit = Math.min(Math.max(MIN_MTU, mtu) - ATT_OVERHEAD, MAX_ATTRIBUTE_LENGTH);
  return writeLimit - DATA_HEADER_LENGTH;
}

// ---------------------------------------------------------------- STATUS characteristic

/**
 * Parse "<sid hex>:<STATE>[:<extra>]". `sid` is "" when the Pi has no session key; `extra` keeps
 * any further colons (close reasons are free text).
 */
export function parseStatus(text) {
  const first = text.indexOf(":");
  if (first < 0) throw protocolError(`malformed STATUS: ${JSON.stringify(text)}`);
  const sid = text.slice(0, first);
  const rest = text.slice(first + 1);
  const second = rest.indexOf(":");
  const state = second < 0 ? rest : rest.slice(0, second);
  const extra = second < 0 ? null : rest.slice(second + 1);
  if (!Object.values(PI_STATE).includes(state)) throw protocolError(`unknown Pi state ${JSON.stringify(state)}`);
  return { sid, state, extra };
}

/** Failed-attempt counter, which the Pi reports as the extra text while WAITING. */
export function statusAttempts(status) {
  if (status.state !== PI_STATE.WAITING || status.extra === null) return null;
  return /^\d+$/.test(status.extra) ? Number(status.extra) : null;
}

export function decodeStatus(bytes) {
  let text;
  try {
    text = utf8Decode(bytes);
  } catch {
    throw protocolError("STATUS is not valid UTF-8");
  }
  return parseStatus(text);
}

// ---------------------------------------------------------------- DATA characteristic (requests)

/**
 * Split an encrypted frame into DATA writes: [flags][sid][payload]. FIRST marks the start of a message
 * (the Pi discards any partial one), LAST marks the end. A frame that fits in one write has both flags.
 */
export function chunkFrame(frame, sid, payloadSize) {
  if (sid.length !== SID_LENGTH) throw new RangeError("sid must be 8 bytes");
  if (!Number.isInteger(payloadSize) || payloadSize < 1) throw new RangeError("payloadSize must be >= 1");
  if (frame.length === 0) throw new RangeError("cannot send an empty frame");

  const chunks = [];
  for (let offset = 0; offset < frame.length; offset += payloadSize) {
    const end = Math.min(offset + payloadSize, frame.length);
    const flags = (offset === 0 ? FLAG_FIRST : 0) | (end === frame.length ? FLAG_LAST : 0);
    chunks.push(concat(Uint8Array.of(flags), sid, frame.subarray(offset, end)));
  }
  return chunks;
}

// ---------------------------------------------------------------- RESP / RESP_I (responses)

/** The RESP_I write that selects the offset of the next RESP read: sid || offset(u32). */
export function buildRespIndex(sid, offset) {
  if (sid.length !== SID_LENGTH) throw new RangeError("sid must be 8 bytes");
  return concat(sid, u32be(offset));
}

/** Parse a RESP read. An empty value means "no response yet": returns null. */
export function parseRespChunk(bytes) {
  if (bytes.length === 0) return null;
  if (bytes.length < RESP_HEADER_LENGTH) throw protocolError(`RESP value too short (${bytes.length} bytes)`);
  return {
    sid: bytes.slice(0, SID_LENGTH),
    total: readU32be(bytes, SID_LENGTH),
    offset: readU32be(bytes, SID_LENGTH + 4),
    data: bytes.slice(RESP_HEADER_LENGTH),
  };
}

// ---------------------------------------------------------------- requests and responses (JSON)

export const requests = Object.freeze({
  hello: () => ({ hello: {} }),
  ping: () => ({ ping: {} }),
  getConfig: () => ({ get_config: {} }),
  /** @param {{ duration?: number, screens: object[] }} program as getConfig returns it */
  setScreens(program) {
    if (typeof program !== "object" || program === null || !Array.isArray(program.screens) || program.screens.length === 0) {
      throw new TypeError("a program needs a non-empty `screens` list");
    }
    return { set_screens: program };
  },
  /** @param {number} [maxSize] largest font size in pixels; omit for the driver's default */
  setTextConfig(text, maxSize) {
    if (typeof text !== "string") throw new TypeError("text must be a string");
    const config = { text };
    if (maxSize !== undefined && maxSize !== null) {
      if (!Number.isInteger(maxSize) || maxSize < 1) throw new RangeError("maxSize must be a positive integer");
      config.max_size = maxSize;
    }
    return { set_config: { type: "TEXT", config } };
  },
  setNetwork(ssid, passkey) {
    if (typeof ssid !== "string" || ssid.length === 0) throw new TypeError("ssid must be a non-empty string");
    if (typeof passkey !== "string") throw new TypeError("passkey must be a string");
    return { set_network: { ssid, passkey } };
  },
});

/**
 * Parse the decrypted response JSON: { ok: boolean, error: string | null, config?: object }.
 * `config` is only present on a get_config answer that had something to report.
 */
export function parseResponse(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw protocolError("response is not valid JSON");
  }
  if (typeof value !== "object" || value === null || typeof value.ok !== "boolean") {
    throw protocolError("response has no boolean `ok`");
  }
  const error = value.error ?? null;
  if (error !== null && typeof error !== "string") throw protocolError("response `error` is not a string");
  const response = { ok: value.ok, error };
  if (value.config !== undefined && value.config !== null) {
    if (typeof value.config !== "object" || Array.isArray(value.config)) throw protocolError("response `config` is not an object");
    response.config = value.config;
  }
  return response;
}


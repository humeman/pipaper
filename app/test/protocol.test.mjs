import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { concat, toHex, u32be } from "../js/bytes.js";
import { MAX_ATTRIBUTE_LENGTH } from "../js/constants.js";
import { ErrorCode } from "../js/errors.js";
import {
  buildRespIndex, chunkFrame, chunkPayloadSize, decodeStatus, parseRespChunk, parseResponse, parseSession,
  parseStatus, requests, statusAttempts,
} from "../js/protocol.js";

const salt = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const sid = salt.slice(0, 8);

describe("parseSession", () => {
  it("splits salt, sid and mtu", () => {
    const s = parseSession(concat(salt, u32be(185)));
    assert.deepEqual(s.salt, salt);
    assert.deepEqual(s.sid, sid);
    assert.equal(s.sidHex, "0102030405060708");
    assert.equal(s.mtu, 185);
  });

  it("treats an empty value as BUSY", () => {
    assert.throws(() => parseSession(new Uint8Array(0)), (e) => e.code === ErrorCode.BUSY);
  });

  it("rejects a truncated value", () => {
    assert.throws(() => parseSession(salt), (e) => e.code === ErrorCode.PROTOCOL);
    assert.throws(() => parseSession(concat(salt, new Uint8Array(3))), (e) => e.code === ErrorCode.PROTOCOL);
  });

  it("raises a missing or tiny mtu to the ATT minimum of 23", () => {
    assert.equal(parseSession(concat(salt, u32be(0))).mtu, 23);
    assert.equal(parseSession(concat(salt, u32be(5))).mtu, 23);
  });
});

describe("chunkPayloadSize", () => {
  it("is MTU - 3 - 9", () => {
    assert.equal(chunkPayloadSize(23), 11);
    assert.equal(chunkPayloadSize(185), 173);
  });

  it("never lets a write exceed a characteristic's 512-byte limit", () => {
    for (const mtu of [512, 515, 517, 1000]) {
      assert.ok(chunkPayloadSize(mtu) + 9 <= MAX_ATTRIBUTE_LENGTH, `mtu ${mtu}`);
    }
    assert.equal(chunkPayloadSize(517), 503);
  });

  it("falls back to the minimum for nonsense", () => {
    assert.equal(chunkPayloadSize(0), 11);
    assert.equal(chunkPayloadSize(-50), 11);
  });
});

describe("parseStatus", () => {
  it("parses each state shape the Pi sends", () => {
    assert.deepEqual(parseStatus(":IDLE"), { sid: "", state: "IDLE", extra: null });
    assert.deepEqual(parseStatus("0102030405060708:WAITING:0"), { sid: "0102030405060708", state: "WAITING", extra: "0" });
    assert.deepEqual(parseStatus("0102030405060708:OK"), { sid: "0102030405060708", state: "OK", extra: null });
  });

  it("keeps colons inside a close reason", () => {
    assert.deepEqual(parseStatus("aa:CLOSED:failed: too many attempts"), { sid: "aa", state: "CLOSED", extra: "failed: too many attempts" });
  });

  it("rejects malformed and unknown-state text", () => {
    assert.throws(() => parseStatus("nonsense"), (e) => e.code === ErrorCode.PROTOCOL);
    assert.throws(() => parseStatus("aa:EXPLODED"), (e) => e.code === ErrorCode.PROTOCOL);
    assert.throws(() => decodeStatus(Uint8Array.of(0xff, 0xfe)), (e) => e.code === ErrorCode.PROTOCOL);
  });

  it("reads the failed-attempt counter only while WAITING", () => {
    assert.equal(statusAttempts(parseStatus("aa:WAITING:3")), 3);
    assert.equal(statusAttempts(parseStatus("aa:WAITING")), null);
    assert.equal(statusAttempts(parseStatus("aa:WAITING:x")), null);
    assert.equal(statusAttempts(parseStatus("aa:CLOSED:3")), null);
  });
});

describe("chunkFrame", () => {
  const reassemble = (chunks) => concat(...chunks.map((c) => c.slice(9)));

  it("sends a small frame as one chunk flagged FIRST|LAST", () => {
    const chunks = chunkFrame(Uint8Array.of(1, 2, 3), sid, 100);
    assert.equal(chunks.length, 1);
    assert.equal(toHex(chunks[0]), "03" + "0102030405060708" + "010203");
  });

  it("flags FIRST, then nothing, then LAST", () => {
    const frame = Uint8Array.from({ length: 25 }, (_, i) => i);
    const chunks = chunkFrame(frame, sid, 10);
    assert.deepEqual(chunks.map((c) => c[0]), [1, 0, 2]);
    assert.deepEqual(chunks.map((c) => c.length - 9), [10, 10, 5]);
    assert.deepEqual(reassemble(chunks), frame);
  });

  it("handles an exact multiple of the payload size", () => {
    const frame = new Uint8Array(30).fill(7);
    const chunks = chunkFrame(frame, sid, 10);
    assert.deepEqual(chunks.map((c) => c[0]), [1, 0, 2]);
    assert.deepEqual(reassemble(chunks), frame);
  });

  it("puts the sid in every chunk", () => {
    for (const c of chunkFrame(new Uint8Array(50), sid, 10)) assert.deepEqual(c.slice(1, 9), sid);
  });

  it("works with one-byte chunks", () => {
    const frame = Uint8Array.of(9, 8, 7);
    const chunks = chunkFrame(frame, sid, 1);
    assert.deepEqual(chunks.map((c) => c[0]), [1, 0, 2]);
    assert.deepEqual(reassemble(chunks), frame);
  });

  it("rejects empty frames, bad sids and bad sizes", () => {
    assert.throws(() => chunkFrame(new Uint8Array(0), sid, 10), RangeError);
    assert.throws(() => chunkFrame(Uint8Array.of(1), new Uint8Array(7), 10), RangeError);
    assert.throws(() => chunkFrame(Uint8Array.of(1), sid, 0), RangeError);
    assert.throws(() => chunkFrame(Uint8Array.of(1), sid, 1.5), RangeError);
  });
});

describe("RESP / RESP_I", () => {
  it("builds the offset selector as sid || u32", () => {
    assert.equal(toHex(buildRespIndex(sid, 258)), "0102030405060708" + "00000102");
    assert.throws(() => buildRespIndex(sid, -1), RangeError);
    assert.throws(() => buildRespIndex(sid, 2 ** 32), RangeError);
    assert.throws(() => buildRespIndex(new Uint8Array(4), 0), RangeError);
  });

  it("parses a RESP chunk", () => {
    const c = parseRespChunk(concat(sid, u32be(300), u32be(20), Uint8Array.of(5, 6, 7)));
    assert.deepEqual(c.sid, sid);
    assert.equal(c.total, 300);
    assert.equal(c.offset, 20);
    assert.deepEqual(c.data, Uint8Array.of(5, 6, 7));
  });

  it("treats an empty read as 'no response yet'", () => {
    assert.equal(parseRespChunk(new Uint8Array(0)), null);
  });

  it("rejects a value shorter than the header", () => {
    assert.throws(() => parseRespChunk(new Uint8Array(15)), (e) => e.code === ErrorCode.PROTOCOL);
  });
});

describe("requests", () => {
  it("match the controller's Request model", () => {
    assert.deepEqual(requests.hello(), { hello: {} });
    assert.deepEqual(requests.ping(), { ping: {} });
    assert.deepEqual(requests.getConfig(), { get_config: {} });
    const program = { screens: [{ type: "TEXT", config: { text: "hi" } }] };
    assert.deepEqual(requests.setScreens(program), { set_screens: program });
    for (const bad of [null, {}, { screens: [] }, { screens: "x" }]) assert.throws(() => requests.setScreens(bad), TypeError);
    assert.deepEqual(requests.setTextConfig("hi"), { set_config: { type: "TEXT", config: { text: "hi" } } });
    assert.deepEqual(requests.setTextConfig("hi", 32), { set_config: { type: "TEXT", config: { text: "hi", max_size: 32 } } });
    assert.deepEqual(requests.setNetwork("ssid", "pass"), { set_network: { ssid: "ssid", passkey: "pass" } });
  });

  it("never sends max_size: null (the driver rejects it)", () => {
    assert.ok(!("max_size" in requests.setTextConfig("hi", null).set_config.config));
    assert.ok(!("max_size" in requests.setTextConfig("hi", undefined).set_config.config));
  });

  it("validates its arguments before anything is sent", () => {
    assert.throws(() => requests.setTextConfig(5), TypeError);
    assert.throws(() => requests.setTextConfig("x", 0), RangeError);
    assert.throws(() => requests.setTextConfig("x", 12.5), RangeError);
    assert.throws(() => requests.setTextConfig("x", "big"), RangeError);
    assert.throws(() => requests.setNetwork("", "pw"), TypeError);
    assert.throws(() => requests.setNetwork("a", 5), TypeError);
  });
});

describe("parseResponse", () => {
  it("parses success and failure", () => {
    assert.deepEqual(parseResponse('{"ok":true,"error":null}'), { ok: true, error: null });
    assert.deepEqual(parseResponse('{"ok":false,"error":"nope"}'), { ok: false, error: "nope" });
    assert.deepEqual(parseResponse('{"ok":true}'), { ok: true, error: null });
  });

  it("passes a config through, and treats a null one as none", () => {
    const config = { screens: [{ type: "TEXT", config: { text: "hi" } }] };
    assert.deepEqual(parseResponse(JSON.stringify({ ok: true, config })), { ok: true, error: null, config });
    assert.deepEqual(parseResponse('{"ok":true,"config":null}'), { ok: true, error: null });
  });

  it("rejects garbage", () => {
    for (const bad of ["not json", "[]", "null", '{"ok":true,"config":"x"}', '{"ok":true,"config":[]}', '{"ok":"yes"}', '{"error":"x"}', '{"ok":true,"error":5}']) {
      assert.throws(() => parseResponse(bad), (e) => e.code === ErrorCode.PROTOCOL, bad);
    }
  });
});

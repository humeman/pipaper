// The JS client against the REAL controller Receiver (through pi_bridge.py). Skipped if the controller's
// virtualenv isn't there.

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { ClientState, PipaperClient } from "../js/client.js";
import { ErrorCode } from "../js/errors.js";
import { BridgeTransport, DEFAULT_DEVICE, readPairingCode } from "./bridge_transport.js";
import { BridgeProcess, bridgeAvailable } from "./bridge_process.js";

const FAST = { pollIntervalMs: 10, heartbeatMs: 400 };
const skip = bridgeAvailable() ? false : "controller/.venv is missing (run `task controller:setup`)";
const code = (c) => (e) => e.code === c;

describe("client <-> real Receiver", { skip }, () => {
  let bridge;
  let transport;
  let client;
  let pi;     // shorthand for bridge.send

  before(async () => { bridge = await BridgeProcess.start(); pi = bridge.send; });
  after(async () => { await bridge?.close(); });

  const fresh = async (resetOptions = {}, clientOptions = {}) => {
    client?.disconnect();
    await pi({ op: "reset", ...resetOptions });
    transport = new BridgeTransport(pi);
    client = new PipaperClient(transport, { ...FAST, ...clientOptions });
  };

  /** connect, read the code off the "display", authenticate */
  const pair = async () => {
    await client.connect();
    const pairingCode = await readPairingCode(pi);
    await client.authenticate(pairingCode);
  };

  beforeEach(() => fresh());
  after(() => client?.disconnect());

  it("pairs, restores the display, and writes a TEXT config the driver can read", async () => {
    await client.connect();
    const shown = await readPairingCode(pi);
    assert.match(shown, /^[a-z2-9]{12}$/);
    assert.equal((await pi({ op: "display" })).has_backup, true, "original config is backed up while the code is shown");

    await client.authenticate(shown);
    assert.equal(client.state, ClientState.READY);
    const restored = await pi({ op: "display" });
    assert.equal(restored.text, "ORIGINAL", "the display goes back once paired");
    assert.equal(restored.has_backup, false);
    assert.equal((await pi({ op: "state" })).state, "OK");

    await client.setTextConfig("hello from the browser", 24);
    assert.deepEqual((await pi({ op: "display" })).config, { type: "TEXT", config: { text: "hello from the browser", max_size: 24 } });

    await client.setTextConfig("no size given");
    assert.deepEqual((await pi({ op: "display" })).config, { type: "TEXT", config: { text: "no size given" } });
    await client.ping();
  });

  it("reads back what the Pi was given, keys and disabled screens included", async () => {
    await pair();
    // Nothing was ever set on this Pi: it reports what its display config is.
    assert.deepEqual(await client.getConfig(), { screens: [{ type: "TEXT", config: { text: "ORIGINAL" } }] });

    const program = {
      duration: 30,
      screens: [
        { name: "weather", type: "LAYOUT", config: { elements: [{ type: "text", text: "--", source: { url: "http://127.0.0.1:1/temp", key: "s3cret", refresh: 60 } }] } },
        { type: "TEXT", config: { text: "off for now" }, disabled: true, duration: 20 },
      ],
    };
    await client.request({ set_screens: program });
    assert.deepEqual(await client.getConfig(), program);

    // A single config is a program of one screen.
    await client.setTextConfig("hello", 20);
    assert.deepEqual(await client.getConfig(), { screens: [{ type: "TEXT", config: { text: "hello", max_size: 20 } }] });
  });

  it("detects a wrong code immediately, then accepts the right one on the same session", async () => {
    await client.connect();
    const right = await readPairingCode(pi);
    const wrong = right.replace(/^./, right[0] === "a" ? "b" : "a");
    await assert.rejects(client.authenticate(wrong), (e) => e.code === ErrorCode.WRONG_CODE && e.details.attempts === 1);
    await assert.rejects(client.authenticate(wrong), (e) => e.code === ErrorCode.WRONG_CODE && e.details.attempts === 2);
    assert.equal(client.state, ClientState.AWAITING_CODE);
    await client.authenticate(right);
    assert.equal(client.state, ClientState.READY);
  });

  it("is closed by the Pi after too many wrong codes, and the display is restored", async () => {
    await client.connect();
    await readPairingCode(pi);
    let error;
    for (let i = 0; i < 12 && !error; i++) {
      error = await client.authenticate("zzzzzzzzzzzz").then(() => null, (e) => (e.code === ErrorCode.WRONG_CODE ? null : e));
    }
    assert.equal(error?.code, ErrorCode.SESSION_CLOSED);
    assert.match(error.message, /failed authentication/);
    assert.equal(client.state, ClientState.CLOSED);
    // STATUS flips to CLOSED immediately; the display restore is async I/O that finishes just after.
    for (let i = 0; i < 50 && (await pi({ op: "display" })).text !== "ORIGINAL"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal((await pi({ op: "display" })).text, "ORIGINAL");
  });

  it("round-trips text at the smallest MTU (11-byte chunks, 6-byte response slices)", async () => {
    await fresh({ mtu: 23 });
    await pair();
    assert.equal(client.info.chunkSize, 11);
    const text = "unicode: café — 日本語 😀 ".repeat(8);
    await client.setTextConfig(text);
    assert.equal((await pi({ op: "display" })).text, text);
  });

  it("sends a large request (several KB) at a normal MTU", async () => {
    await pair();
    const text = "lorem ipsum ".repeat(900);   // ~10.8 KB
    await client.setTextConfig(text);
    assert.equal((await pi({ op: "display" })).text, text);
  });

  it("refuses a request over the Pi's size limit before sending it", async () => {
    await pair();
    await assert.rejects(client.setTextConfig("x".repeat(70000)), code(ErrorCode.MESSAGE_TOO_LARGE));
    assert.equal(client.state, ClientState.READY);
  });

  it("serializes concurrent requests so none are lost or interleaved", async () => {
    await fresh({ mtu: 23 });
    await pair();
    const texts = ["alpha ".repeat(10), "bravo ".repeat(10), "charlie ".repeat(10)];
    await Promise.all(texts.map((t) => client.setTextConfig(t)));
    assert.equal((await pi({ op: "display" })).text, texts.at(-1), "the last request wins, intact");
  });

  it("reports a Pi-side failure and stays usable", async () => {
    await pair();
    await assert.rejects(
      client.setNetwork("fail", "whatever1"),
      (e) => e.code === ErrorCode.REQUEST_FAILED && e.message === '"fail" refused the password.',   // the reason, not "unexpected error"
    );
    assert.equal(client.state, ClientState.READY);
    await client.setNetwork("HomeWifi", "correct horse");
    assert.deepEqual((await pi({ op: "nmcli_calls" })).calls.at(-1), { ssid: "HomeWifi", passkey: "correct horse" });
  });

  it("tells a second phone the Pi is busy, without disturbing the first session", async () => {
    await pair();
    const other = "/org/bluez/hci0/dev_BB_BB_BB_BB_BB_BB";
    await pi({ op: "set_caller", device: other });
    const intruder = new PipaperClient(new BridgeTransport(pi, { device: other }), FAST);
    await assert.rejects(intruder.connect(), code(ErrorCode.BUSY));
    await pi({ op: "set_caller", device: DEFAULT_DEVICE });
    await client.setTextConfig("still mine");
    assert.equal((await pi({ op: "display" })).text, "still mine");
  });

  it("ignores another device's writes to our session", async () => {
    await pair();
    await pi({ op: "set_caller", device: "/org/bluez/hci0/dev_BB_BB_BB_BB_BB_BB" });
    // The intruder can read STATUS, but can't drive the session: its DATA write is dropped.
    await pi({ op: "write", name: "DATA", value: "03" + "00".repeat(8) + "ff" });
    await pi({ op: "set_caller", device: "/org/bluez/hci0/dev_AA_AA_AA_AA_AA_AA" });
    await client.ping();
  });

  it("lets the Pi end the session when the link drops, and a new session can start", async () => {
    await pair();
    await transport.simulateLinkLoss();
    assert.equal(client.state, ClientState.CLOSED);
    assert.equal((await pi({ op: "state" })).state, "IDLE");

    transport = new BridgeTransport(pi);
    client = new PipaperClient(transport, FAST);
    await pair();                                   // brand new session, new code
    await client.setTextConfig("second session");
    assert.equal((await pi({ op: "display" })).text, "second session");
  });

  it("restores the original display if we leave before pairing", async () => {
    await client.connect();
    await readPairingCode(pi);
    client.disconnect();
    for (let i = 0; i < 50 && (await pi({ op: "display" })).text !== "ORIGINAL"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal((await pi({ op: "display" })).text, "ORIGINAL");
    assert.equal((await pi({ op: "state" })).state, "IDLE");
  });

  it("is closed by the Pi if we never enter the code (auth timeout), then recovers", async () => {
    await fresh({ auth_timeout: 1 });
    await client.connect();
    await readPairingCode(pi);
    await new Promise((r) => setTimeout(r, 2500));
    await assert.rejects(client.authenticate("abcdefghjkmn"), (e) => e.code === ErrorCode.SESSION_CLOSED && /auth timeout/.test(e.message));
    assert.equal((await pi({ op: "display" })).text, "ORIGINAL");

    await fresh({ auth_timeout: 30 });             // and the Pi accepts a new session afterwards
    await pair();
  });

  it("keeps a session alive with heartbeats past the Pi's idle timeout", async () => {
    await fresh({ idle_timeout: 1.5 }, { heartbeatMs: 300 });
    await pair();
    await new Promise((r) => setTimeout(r, 3500));
    assert.equal(client.state, ClientState.READY);
    assert.equal((await pi({ op: "state" })).state, "OK");
    await client.setTextConfig("still here");
  });

  it("is closed by the Pi when the client goes silent (no heartbeat), and reports why", async () => {
    await fresh({ idle_timeout: 1 }, { heartbeatMs: 600000 });
    await pair();
    await new Promise((r) => setTimeout(r, 2800));
    await assert.rejects(client.ping(), (e) => e.code === ErrorCode.SESSION_CLOSED && /session timeout/.test(e.message));
    assert.equal(client.state, ClientState.CLOSED);
    assert.equal((await pi({ op: "state" })).state, "CLOSED");
  });
});

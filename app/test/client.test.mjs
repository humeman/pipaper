import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fromHex, utf8Decode } from "../js/bytes.js";
import { ClientState, PipaperClient } from "../js/client.js";
import { ErrorCode, PipaperError } from "../js/errors.js";
import { FakePi, TEST_CODE, domLikeError } from "./fake_pi.js";

const FAST = { pollIntervalMs: 2, heartbeatMs: 60, timeoutsMs: { hello: 1500, ping: 500, config: 1500, network: 1500, default: 1500 } };

function setup(piOptions = {}, clientOptions = {}) {
  const pi = new FakePi(piOptions);
  const client = new PipaperClient(pi, { ...FAST, ...clientOptions, timeoutsMs: { ...FAST.timeoutsMs, ...clientOptions.timeoutsMs } });
  const states = [];
  client.on("state", ({ state }) => states.push(state));
  return { pi, client, states };
}

async function ready(piOptions, clientOptions) {
  const ctx = setup(piOptions, clientOptions);
  await ctx.client.connect();
  await ctx.client.authenticate(TEST_CODE);
  return ctx;
}

const code = (error) => (e) => e instanceof PipaperError && e.code === error;
const until = async (predicate, ms = 1500) => {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("connect", () => {
  it("starts a session and reports mtu and chunk size", async () => {
    const { client, pi, states } = setup({ mtu: 185 });
    const info = await client.connect();
    assert.equal(client.state, ClientState.AWAITING_CODE);
    assert.deepEqual(states, ["connecting", "awaiting-code"]);
    assert.equal(info.mtu, 185);
    assert.equal(info.chunkSize, 173);
    assert.equal(info.sid, "0102030405060708");
    assert.equal(pi.state, "WAITING");
  });

  it("fails with BUSY and releases the link when the Pi already has a session", async () => {
    const { client, pi } = setup({ busy: true });
    await assert.rejects(client.connect(), code(ErrorCode.BUSY));
    assert.equal(client.state, ClientState.DISCONNECTED);
    assert.ok(pi.calls.includes("disconnect"));
  });

  it("returns to DISCONNECTED when the user dismisses the chooser", async () => {
    const { client, pi } = setup();
    pi.connect = async () => { throw new PipaperError(ErrorCode.CANCELLED, "no device was chosen"); };
    await assert.rejects(client.connect(), code(ErrorCode.CANCELLED));
    assert.equal(client.state, ClientState.DISCONNECTED);
  });

  it("can't connect twice", async () => {
    const { client } = setup();
    await client.connect();
    await assert.rejects(client.connect(), code(ErrorCode.NOT_READY));
  });

  it("can reconnect after a disconnect, starting a fresh session", async () => {
    const { client, pi } = setup();
    await client.connect();
    client.disconnect();
    assert.equal(client.state, ClientState.DISCONNECTED);
    pi.closeSession("client left");
    await client.connect();
    assert.equal(client.state, ClientState.AWAITING_CODE);
  });
});

describe("authenticate", () => {
  it("accepts the right code and becomes READY", async () => {
    const { client, pi, states } = setup();
    await client.connect();
    await client.authenticate(TEST_CODE);
    assert.equal(client.state, ClientState.READY);
    assert.equal(pi.state, "OK");
    assert.deepEqual(states, ["connecting", "awaiting-code", "authenticating", "ready"]);
    client.disconnect();
  });

  it("accepts a code typed with capitals, spaces and dashes", async () => {
    const { client } = setup();
    await client.connect();
    await client.authenticate("ABCD-efgh jkmn");
    assert.equal(client.state, ClientState.READY);
    client.disconnect();
  });

  it("rejects a malformed code without sending anything", async () => {
    const { client, pi } = setup();
    await client.connect();
    for (const bad of ["", "short", "abcdefghjkmnp", "abcdefghjkm1", "abcdefghjkmo"]) {
      await assert.rejects(client.authenticate(bad), code(ErrorCode.INVALID_CODE), bad);
    }
    assert.equal(client.state, ClientState.AWAITING_CODE);
    assert.equal(pi.dataWrites.length, 0);
    assert.ok(!pi.calls.includes("write DATA"));
  });

  it("reports a wrong code, counts attempts, and allows a retry on the same session", async () => {
    const { client, pi } = setup();
    await client.connect();
    await assert.rejects(client.authenticate("zzzzzzzzzzzz"), (e) => e.code === ErrorCode.WRONG_CODE && e.details.attempts === 1);
    assert.equal(client.state, ClientState.AWAITING_CODE);
    await assert.rejects(client.authenticate("yyyyyyyyyyyy"), (e) => e.code === ErrorCode.WRONG_CODE && e.details.attempts === 2);
    await client.authenticate(TEST_CODE);
    assert.equal(client.state, ClientState.READY);
    assert.equal(pi.attempts, 2);
    client.disconnect();
  });

  it("ends in CLOSED when the Pi gives up after too many wrong codes", async () => {
    const { client } = setup({ maxAttempts: 2 });
    await client.connect();
    await assert.rejects(client.authenticate("zzzzzzzzzzzz"), code(ErrorCode.WRONG_CODE));
    await assert.rejects(client.authenticate("zzzzzzzzzzzy"), code(ErrorCode.WRONG_CODE));
    await assert.rejects(client.authenticate("zzzzzzzzzzzx"), (e) => e.code === ErrorCode.SESSION_CLOSED && /failed authentication/.test(e.message));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("notices when the Pi closes the session while we wait", async () => {
    const { client, pi } = setup();
    await client.connect();
    pi.closeSession("auth timeout");
    await assert.rejects(client.authenticate(TEST_CODE), (e) => e.code === ErrorCode.SESSION_CLOSED && e.details.reason === "auth timeout");
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("notices when the Pi started a different session", async () => {
    const { client, pi } = setup();
    await client.connect();
    pi.sid = fromHex("ffffffffffffffff");
    await assert.rejects(client.authenticate(TEST_CODE), code(ErrorCode.SESSION_CLOSED));
  });

  it("times out if the Pi never answers", async () => {
    const { client, pi } = setup({}, { timeoutsMs: { hello: 80 } });
    await client.connect();
    pi.respond = async () => {};          // the Pi swallows the answer
    await assert.rejects(client.authenticate(TEST_CODE), code(ErrorCode.TIMEOUT));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("must be called in the right state", async () => {
    const { client } = setup();
    await assert.rejects(client.authenticate(TEST_CODE), code(ErrorCode.NOT_READY));
  });
});

describe("requests", () => {
  it("sends a TEXT config the Pi can decrypt, in the shape the controller expects", async () => {
    const { client, pi } = await ready();
    await client.setTextConfig("hello pi", 24);
    await client.setTextConfig("no cap");
    assert.deepEqual(pi.requests.slice(1), [
      { set_config: { type: "TEXT", config: { text: "hello pi", max_size: 24 } } },
      { set_config: { type: "TEXT", config: { text: "no cap" } } },
    ]);
    client.disconnect();
  });

  it("reads the config back", async () => {
    const program = { duration: 30, screens: [{ type: "TEXT", config: { text: "hi" } }, { type: "LAYOUT", disabled: true, config: { elements: [] } }] };
    const { client, pi } = await ready({ onRequest: (req) => (req.get_config ? { ok: true, error: null, config: program } : { ok: true, error: null }) });
    assert.deepEqual(await client.getConfig(), program);
    assert.deepEqual(pi.requests.at(-1), { get_config: {} });
    client.disconnect();
  });

  it("sends a program", async () => {
    const { client, pi } = await ready();
    const program = { duration: 30, screens: [{ type: "TEXT", config: { text: "hi" }, disabled: true }] };
    await client.setScreens(program);
    assert.deepEqual(pi.requests.at(-1), { set_screens: program });
    await assert.rejects(client.setScreens({ screens: [] }), code(ErrorCode.INVALID_ARGUMENT));
    client.disconnect();
  });

  it("reads null when the Pi has no config to report", async () => {
    const { client } = await ready({ onRequest: () => ({ ok: true, error: null }) });
    assert.equal(await client.getConfig(), null);
    client.disconnect();
  });

  it("round-trips unicode text", async () => {
    const { client, pi } = await ready();
    await client.setTextConfig("café — 日本語 😀");
    assert.equal(pi.requests.at(-1).set_config.config.text, "café — 日本語 😀");
    client.disconnect();
  });

  it("splits a large request into FIRST...LAST chunks that fit the MTU", async () => {
    const { client, pi } = await ready({ mtu: 23 });         // 11-byte payloads: many chunks
    pi.dataWrites.length = 0;
    await client.setTextConfig("x".repeat(200));
    assert.ok(pi.dataWrites.length > 10);
    assert.equal(pi.dataWrites[0].flags, 1);
    assert.equal(pi.dataWrites.at(-1).flags, 2);
    assert.ok(pi.dataWrites.slice(1, -1).every((w) => w.flags === 0));
    assert.ok(pi.dataWrites.every((w) => w.length <= 20), "every write fits one ATT packet (mtu 23)");
    assert.equal(pi.requests.at(-1).set_config.config.text, "x".repeat(200));
    client.disconnect();
  });

  it("reads a response that spans many slices (mtu 23 gives 6 bytes per read)", async () => {
    const long = "e".repeat(300);
    const { client } = await ready({ mtu: 23, onRequest: () => ({ ok: false, error: long }) });
    await assert.rejects(client.setTextConfig("x"), (e) => e.code === ErrorCode.REQUEST_FAILED && e.message === long);
    assert.equal(client.state, ClientState.READY, "REQUEST_FAILED doesn't end the session");
    client.disconnect();
  });

  it("detects a Pi that serves the wrong slice instead of assembling garbage", async () => {
    // 15 chars makes the encrypted response exactly 66 bytes: 11 slices of 6, so a client that skipped the
    // offset check would still assemble the right *length* (from the wrong bytes) and only the offset
    // check can notice.
    const { client, pi } = await ready({ mtu: 23, onRequest: () => ({ ok: false, error: "e".repeat(15) }) });
    pi.ignoreRespIndex = true;          // RESP_I writes have no effect: every read returns slice 0
    await assert.rejects(client.setTextConfig("x"), code(ErrorCode.PROTOCOL));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("surfaces { ok: false } as REQUEST_FAILED and stays usable", async () => {
    let n = 0;
    const { client } = await ready({ onRequest: () => (++n === 1 ? { ok: false, error: "nmcli failed" } : { ok: true, error: null }) });
    await assert.rejects(client.setTextConfig("a"), (e) => e.code === ErrorCode.REQUEST_FAILED && e.message === "nmcli failed");
    await client.setTextConfig("b");
    assert.equal(client.state, ClientState.READY);
    client.disconnect();
  });

  it("refuses an oversized request without sending or closing", async () => {
    const { client, pi } = await ready();
    const before = pi.dataWrites.length;
    await assert.rejects(client.setTextConfig("x".repeat(70000)), code(ErrorCode.MESSAGE_TOO_LARGE));
    assert.equal(pi.dataWrites.length, before);
    assert.equal(client.state, ClientState.READY);
    client.disconnect();
  });

  it("validates arguments before sending", async () => {
    const { client, pi } = await ready();
    const before = pi.dataWrites.length;
    await assert.rejects(client.setTextConfig(42), code(ErrorCode.INVALID_ARGUMENT));
    await assert.rejects(client.setTextConfig("x", 0), code(ErrorCode.INVALID_ARGUMENT));
    await assert.rejects(client.setTextConfig("x", 1.5), code(ErrorCode.INVALID_ARGUMENT));
    await assert.rejects(client.setNetwork("", "pw"), code(ErrorCode.INVALID_ARGUMENT));
    assert.equal(pi.dataWrites.length, before);
    assert.equal(client.state, ClientState.READY, "bad input doesn't end the session");
    client.disconnect();
  });

  it("serializes concurrent requests: no interleaved chunks, and each gets its own answer", async () => {
    const { client, pi } = await ready({
      mtu: 23,
      onRequest: async (req) => {
        await new Promise((r) => setTimeout(r, 10));
        return { ok: true, error: `for:${JSON.stringify(req)}` };
      },
    });
    pi.dataWrites.length = 0;
    const bodies = ["one", "two", "three"].map((t) => ({ set_config: { type: "TEXT", config: { text: t.repeat(20) } } }));
    const answers = await Promise.all(bodies.map((b) => client.request(b)));
    answers.forEach((a, i) => assert.equal(a.error, `for:${JSON.stringify(bodies[i])}`));

    // FIRST ... LAST, FIRST ... LAST, ... with nothing in between
    let open = false;
    for (const { flags } of pi.dataWrites) {
      if (flags & 1) { assert.equal(open, false, "FIRST while a message was still open"); open = true; }
      else assert.equal(open, true, "continuation outside a message");
      if (flags & 2) open = false;
    }
    assert.equal(open, false);
    client.disconnect();
  });

  it("never returns the previous response for a new request", async () => {
    let call = 0;
    const { client } = await ready({
      onRequest: async () => {
        const me = ++call;
        if (me === 2) await new Promise((r) => setTimeout(r, 60));   // slow second operation
        return { ok: true, error: `answer-${me}` };
      },
    });
    assert.equal((await client.request({ ping: {} })).error, "answer-1");
    assert.equal((await client.request({ ping: {} })).error, "answer-2");
    client.disconnect();
  });

  it("times out a request that never completes, and ends the session", async () => {
    const { client } = await ready({ onRequest: () => new Promise(() => {}) }, { timeoutsMs: { config: 80 } });
    await assert.rejects(client.setTextConfig("stuck"), code(ErrorCode.TIMEOUT));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("requires READY", async () => {
    const { client } = setup();
    await assert.rejects(client.ping(), code(ErrorCode.NOT_READY));
    await client.connect();
    await assert.rejects(client.ping(), code(ErrorCode.NOT_READY));
  });
});

describe("failures after pairing", () => {
  it("surfaces a dropped link mid-request as DISCONNECTED and closes", async () => {
    const { client, pi } = await ready({ onRequest: () => new Promise(() => {}) });
    const pending = client.setTextConfig("never answered");
    await until(() => pi.requests.length === 2);
    pi.dropLink();
    await assert.rejects(pending, code(ErrorCode.DISCONNECTED));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("reports the Pi's close reason on the next request", async () => {
    const { client, pi } = await ready();
    pi.closeSession("session timeout");
    await assert.rejects(client.ping(), (e) => e.code === ErrorCode.SESSION_CLOSED && e.details.reason === "session timeout");
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("treats a transport error as fatal", async () => {
    const { client, pi } = await ready();
    pi.dropNext = new PipaperError(ErrorCode.TRANSPORT, "GATT write failed");
    await assert.rejects(client.ping(), code(ErrorCode.TRANSPORT));
    assert.equal(client.state, ClientState.CLOSED);
  });

  it("treats malformed or undecryptable responses as fatal", async () => {
    const cases = [
      ["not JSON", ErrorCode.PROTOCOL, () => "this is not json"],
      ["no `ok` field", ErrorCode.PROTOCOL, () => ({ nope: 1 })],
      ["ciphertext that doesn't authenticate", ErrorCode.CRYPTO, (pi) => {
        pi.tx = new Uint8Array(40).fill(7);          // publish garbage directly
        pi.resIndex = 0;
        return undefined;
      }],
    ];
    for (const [name, expected, answer] of cases) {
      const ctx = await ready({ onRequest: () => answer(ctx.pi) });
      await assert.rejects(ctx.client.ping(), code(expected), name);
      assert.equal(ctx.client.state, ClientState.CLOSED, name);
    }
  });

  it("after the session closes, requests keep failing with the reason", async () => {
    const { client } = await ready();
    client.disconnect();
    await assert.rejects(client.ping(), code(ErrorCode.DISCONNECTED));
    await assert.rejects(client.setTextConfig("x"), code(ErrorCode.DISCONNECTED));
  });
});

describe("heartbeat", () => {
  it("pings while idle", async () => {
    const { client, pi } = await ready();
    await until(() => pi.requests.filter((r) => r.ping).length >= 2, 1500);
    client.disconnect();
  });

  it("does not ping while the client is busy talking", async () => {
    const { client, pi } = await ready({}, { heartbeatMs: 100 });
    const end = Date.now() + 350;
    while (Date.now() < end) {
      await client.setTextConfig("tick");
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(pi.requests.filter((r) => r.ping).length, 0);
    client.disconnect();
  });

  it("stops after disconnect()", async () => {
    const { client, pi } = await ready();
    client.disconnect();
    const count = pi.requests.filter((r) => r.ping).length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(pi.requests.filter((r) => r.ping).length, count);
  });

  it("closes the client if the Pi stops answering pings", async () => {
    const { client } = await ready({ onRequest: () => undefined }, { heartbeatMs: 30, timeoutsMs: { ping: 60 } });
    await until(() => client.state === ClientState.CLOSED, 1500);
  });
});

describe("events", () => {
  it("emits state changes with a reason when closing, and survives a throwing listener", async () => {
    const { client, pi } = setup();
    const seen = [];
    client.on("state", () => { throw new Error("listener bug"); });
    client.on("state", (s) => seen.push(s));
    const off = client.on("log", () => {});
    off();
    await client.connect();
    pi.dropLink();
    assert.equal(client.state, ClientState.CLOSED);
    assert.equal(seen.at(-1).state, "closed");
    assert.match(seen.at(-1).reason, /Bluetooth link dropped/);
  });

  it("logs without leaking the pairing code", async () => {
    const { client } = setup();
    const lines = [];
    client.on("log", (l) => lines.push(l));
    await client.connect();
    await client.authenticate(TEST_CODE);
    assert.ok(lines.length > 0);
    assert.ok(lines.every((l) => !l.includes(TEST_CODE)));
    client.disconnect();
  });

  it("forgets the session on a user disconnect, but keeps it when the session closes on its own", async () => {
    const a = setup();
    await a.client.connect();
    a.client.disconnect();
    assert.equal(a.client.info.sid, null);

    const b = setup();
    await b.client.connect();
    b.pi.dropLink();
    assert.equal(b.client.state, ClientState.CLOSED);
    assert.equal(b.client.info.sid, "0102030405060708", "kept so you can see which session ended");
  });

  it("disconnect() is idempotent", async () => {
    const { client } = setup();
    await client.connect();
    client.disconnect();
    client.disconnect();
    assert.equal(client.state, ClientState.DISCONNECTED);
  });
});

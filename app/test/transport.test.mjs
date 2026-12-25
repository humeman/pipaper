import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CHARACTERISTICS, SERVICE_UUID } from "../js/constants.js";
import { ErrorCode } from "../js/errors.js";
import { WebBluetoothTransport } from "../js/transport.js";

// A stand-in for navigator.bluetooth, recording what the transport asks of it.
function fakeBluetooth({ requestError, connectError, readError, writeError, withResponse = true, values = {} } = {}) {
  const log = { requestFilters: null, services: [], characteristics: [], writes: [], disconnects: 0 };
  const events = new EventTarget();
  const characteristic = (uuid) => {
    const c = {
      readValue: async () => {
        if (readError) throw readError;
        // A DataView over a bigger buffer, to prove byteOffset/byteLength are respected.
        const raw = values[uuid] ?? Uint8Array.of(1, 2, 3);
        const padded = new Uint8Array(raw.length + 6);
        padded.set(raw, 3);
        return new DataView(padded.buffer, 3, raw.length);
      },
      writeValue: async (bytes) => {
        if (writeError) throw writeError;
        log.writes.push({ uuid, bytes, via: "writeValue" });
      },
    };
    if (withResponse) {
      c.writeValueWithResponse = async (bytes) => {
        if (writeError) throw writeError;
        log.writes.push({ uuid, bytes, via: "withResponse" });
      };
    }
    return c;
  };
  const device = {
    addEventListener: (...a) => events.addEventListener(...a),
    removeEventListener: (...a) => events.removeEventListener(...a),
    gatt: {
      connect: async () => {
        if (connectError) throw connectError;
        return {
          getPrimaryService: async (uuid) => {
            log.services.push(uuid);
            return { getCharacteristic: async (u) => (log.characteristics.push(u), characteristic(u)) };
          },
        };
      },
      disconnect: () => { log.disconnects++; },
    },
  };
  return {
    log,
    dropLink: () => events.dispatchEvent(new Event("gattserverdisconnected")),
    requestDevice: async (options) => {
      log.requestFilters = options;
      if (requestError) throw requestError;
      return device;
    },
  };
}

const domError = (name, message = name) => Object.assign(new Error(message), { name });

describe("WebBluetoothTransport", () => {
  it("reports whether Web Bluetooth exists", () => {
    assert.equal(WebBluetoothTransport.isSupported(undefined), false);
    assert.equal(WebBluetoothTransport.isSupported({}), false);
    assert.equal(WebBluetoothTransport.isSupported(fakeBluetooth()), true);
  });

  it("throws UNSUPPORTED when there is no bluetooth object", async () => {
    await assert.rejects(new WebBluetoothTransport({ bluetooth: undefined }).connect(), (e) => e.code === ErrorCode.UNSUPPORTED);
  });

  it("asks for devices advertising our service and resolves every characteristic", async () => {
    const bt = fakeBluetooth();
    await new WebBluetoothTransport({ bluetooth: bt }).connect();
    assert.deepEqual(bt.log.requestFilters, { filters: [{ services: [SERVICE_UUID] }] });
    assert.deepEqual(bt.log.services, [SERVICE_UUID]);
    assert.deepEqual(bt.log.characteristics.sort(), Object.values(CHARACTERISTICS).sort());
  });

  it("maps a dismissed chooser to CANCELLED, and other chooser failures to TRANSPORT", async () => {
    await assert.rejects(
      new WebBluetoothTransport({ bluetooth: fakeBluetooth({ requestError: domError("NotFoundError") }) }).connect(),
      (e) => e.code === ErrorCode.CANCELLED,
    );
    await assert.rejects(
      new WebBluetoothTransport({ bluetooth: fakeBluetooth({ requestError: domError("SecurityError", "insecure") }) }).connect(),
      (e) => e.code === ErrorCode.TRANSPORT && /insecure/.test(e.message),
    );
  });

  it("disconnects the device again if GATT setup fails", async () => {
    const bt = fakeBluetooth({ connectError: domError("NetworkError", "gatt failed") });
    await assert.rejects(new WebBluetoothTransport({ bluetooth: bt }).connect(), (e) => e.code === ErrorCode.DISCONNECTED);
    assert.equal(bt.log.disconnects, 1);
  });

  it("returns reads as standalone Uint8Arrays (respecting the DataView window)", async () => {
    const bt = fakeBluetooth({ values: { [CHARACTERISTICS.STATUS]: Uint8Array.of(7, 8, 9, 10) } });
    const t = new WebBluetoothTransport({ bluetooth: bt });
    await t.connect();
    const bytes = await t.read("STATUS");
    assert.ok(bytes instanceof Uint8Array);
    assert.deepEqual(Array.from(bytes), [7, 8, 9, 10]);
  });

  it("writes with an acknowledged write, falling back to writeValue on old browsers", async () => {
    const modern = fakeBluetooth();
    const a = new WebBluetoothTransport({ bluetooth: modern });
    await a.connect();
    await a.write("DATA", Uint8Array.of(1));
    assert.equal(modern.log.writes[0].via, "withResponse");
    assert.equal(modern.log.writes[0].uuid, CHARACTERISTICS.DATA);

    const old = fakeBluetooth({ withResponse: false });
    const b = new WebBluetoothTransport({ bluetooth: old });
    await b.connect();
    await b.write("RESP_I", Uint8Array.of(2));
    assert.equal(old.log.writes[0].via, "writeValue");
  });

  it("calls the disconnect handler when the link drops, once", async () => {
    const bt = fakeBluetooth();
    const t = new WebBluetoothTransport({ bluetooth: bt });
    let calls = 0;
    t.onDisconnect(() => calls++);
    await t.connect();
    bt.dropLink();
    bt.dropLink();
    assert.equal(calls, 1);
  });

  it("does not report a disconnect we asked for ourselves", async () => {
    const bt = fakeBluetooth();
    const t = new WebBluetoothTransport({ bluetooth: bt });
    let calls = 0;
    t.onDisconnect(() => calls++);
    await t.connect();
    t.disconnect();
    bt.dropLink();
    assert.equal(calls, 0);
    assert.equal(bt.log.disconnects, 1);
  });

  it("refuses to read or write when not connected", async () => {
    const t = new WebBluetoothTransport({ bluetooth: fakeBluetooth() });
    await assert.rejects(t.read("STATUS"), (e) => e.code === ErrorCode.DISCONNECTED);
    await assert.rejects(t.write("DATA", Uint8Array.of(1)), (e) => e.code === ErrorCode.DISCONNECTED);
  });

  it("maps a NetworkError during a read or write to DISCONNECTED", async () => {
    const bt = fakeBluetooth({ readError: domError("NetworkError", "GATT Server is disconnected"), writeError: domError("NetworkError") });
    const t = new WebBluetoothTransport({ bluetooth: bt });
    await t.connect();
    await assert.rejects(t.read("STATUS"), (e) => e.code === ErrorCode.DISCONNECTED);
    await assert.rejects(t.write("DATA", Uint8Array.of(1)), (e) => e.code === ErrorCode.DISCONNECTED);
  });

  it("maps any other read or write failure to TRANSPORT, keeping the message", async () => {
    const bt = fakeBluetooth({ readError: domError("NotSupportedError", "no read"), writeError: domError("InvalidStateError", "bad state") });
    const t = new WebBluetoothTransport({ bluetooth: bt });
    await t.connect();
    await assert.rejects(t.read("RESP"), (e) => e.code === ErrorCode.TRANSPORT && /no read/.test(e.message));
    await assert.rejects(t.write("DATA", Uint8Array.of(1)), (e) => e.code === ErrorCode.TRANSPORT && /bad state/.test(e.message));
  });
});

// The only file that touches the Web Bluetooth API. Everything above it (client.js) talks to this
// small interface, so it can be swapped for a fake in tests:
//
//   transport.connect()           -> Promise<void>        shows the device chooser, connects GATT
//   transport.read(role)          -> Promise<Uint8Array>  role is a key of CHARACTERISTICS
//   transport.write(role, bytes)  -> Promise<void>        acknowledged write
//   transport.disconnect()        -> void
//   transport.onDisconnect(fn)    -> void                 fn() is called when the link drops

import { CHARACTERISTICS, SERVICE_UUID } from "./constants.js";
import { bytesFromDataView } from "./bytes.js";
import { ErrorCode, PipaperError } from "./errors.js";

export class WebBluetoothTransport {
  #bluetooth;
  #device = null;
  #characteristics = null;
  #disconnectHandler = null;

  /** @param {{ bluetooth?: object }} [options] `bluetooth` defaults to navigator.bluetooth */
  constructor({ bluetooth = globalThis.navigator?.bluetooth } = {}) {
    this.#bluetooth = bluetooth;
  }

  static isSupported(bluetooth = globalThis.navigator?.bluetooth) {
    return Boolean(bluetooth) && typeof bluetooth.requestDevice === "function";
  }

  onDisconnect(handler) {
    this.#disconnectHandler = handler;
  }

  /**
   * Must be called directly from a user gesture (a click handler): browsers refuse to show the
   * device chooser otherwise.
   */
  async connect() {
    if (!WebBluetoothTransport.isSupported(this.#bluetooth)) {
      throw new PipaperError(
        ErrorCode.UNSUPPORTED,
        "Web Bluetooth isn't available here. Use Chrome or Edge, on https:// or localhost.",
      );
    }

    let device;
    try {
      device = await this.#bluetooth.requestDevice({ filters: [{ services: [SERVICE_UUID] }] });
    } catch (e) {
      if (e?.name === "NotFoundError") {
        throw new PipaperError(ErrorCode.CANCELLED, "no device was chosen", { cause: e.message });
      }
      throw new PipaperError(ErrorCode.TRANSPORT, `couldn't open the device chooser: ${e?.message ?? e}`);
    }

    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE_UUID);
      const characteristics = {};
      for (const [role, uuid] of Object.entries(CHARACTERISTICS)) {
        characteristics[role] = await service.getCharacteristic(uuid);
      }
      this.#device = device;
      this.#characteristics = characteristics;
      device.addEventListener("gattserverdisconnected", this.#onGattDisconnected);
    } catch (e) {
      try { device.gatt?.disconnect(); } catch { /* already gone */ }
      throw this.#wrap(e, "couldn't connect to the Pi");
    }
  }

  async read(role) {
    try {
      return bytesFromDataView(await this.#characteristic(role).readValue());
    } catch (e) {
      throw this.#wrap(e, `reading ${role} failed`);
    }
  }

  async write(role, bytes) {
    const characteristic = this.#characteristic(role);
    try {
      // writeValueWithResponse is the acknowledged write; older browsers only have writeValue.
      const write = characteristic.writeValueWithResponse ?? characteristic.writeValue;
      await write.call(characteristic, bytes);
    } catch (e) {
      throw this.#wrap(e, `writing ${role} failed`);
    }
  }

  disconnect() {
    this.#device?.removeEventListener?.("gattserverdisconnected", this.#onGattDisconnected);
    try { this.#device?.gatt?.disconnect(); } catch { /* already gone */ }
    this.#device = null;
    this.#characteristics = null;
  }

  #characteristic(role) {
    const characteristic = this.#characteristics?.[role];
    if (!characteristic) throw new PipaperError(ErrorCode.DISCONNECTED, "not connected to the Pi");
    return characteristic;
  }

  #onGattDisconnected = () => {
    this.#device?.removeEventListener?.("gattserverdisconnected", this.#onGattDisconnected);
    this.#device = null;
    this.#characteristics = null;
    this.#disconnectHandler?.();
  };

  #wrap(e, context) {
    if (e instanceof PipaperError) return e;
    // Chrome reports a dropped link as a NetworkError ("GATT Server is disconnected").
    const code = e?.name === "NetworkError" ? ErrorCode.DISCONNECTED : ErrorCode.TRANSPORT;
    return new PipaperError(code, `${context}: ${e?.message ?? e}`);
  }
}

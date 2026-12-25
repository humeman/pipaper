// A transport (see js/transport.js) that talks to pi_bridge.py instead of Bluetooth. It works anywhere
// `send(op) -> Promise<reply>` does: over stdio in Node tests, over fetch() in the browser fake page.

import { fromHex, toHex } from "../js/bytes.js";
import { ErrorCode, PipaperError } from "../js/errors.js";

export const DEFAULT_DEVICE = "/org/bluez/hci0/dev_AA_AA_AA_AA_AA_AA";

export class BridgeTransport {
  #send;
  #device;
  #handler = null;
  #connected = false;

  /** @param {(op: object) => Promise<object>} send  @param {{ device?: string }} [options] this phone's BlueZ path */
  constructor(send, { device = DEFAULT_DEVICE } = {}) {
    this.#send = send;
    this.#device = device;
  }

  onDisconnect(handler) { this.#handler = handler; }

  async connect() { this.#connected = true; }

  async read(role) {
    const reply = await this.#call({ op: "read", name: role });
    return fromHex(reply.value);
  }

  async write(role, bytes) {
    await this.#call({ op: "write", name: role, value: toHex(bytes) });
  }

  /** The client hung up: the Pi sees the link drop. */
  disconnect() {
    if (!this.#connected) return;
    this.#connected = false;
    this.#send({ op: "link_down", device: this.#device }).catch(() => {});
  }

  /** The link dropped under the client (phone walked away): the Pi notices and so does the client. */
  async simulateLinkLoss() {
    this.#connected = false;
    await this.#send({ op: "link_down", device: this.#device });
    this.#handler?.();
  }

  async #call(op) {
    const reply = await this.#send(op);
    if (reply.error) throw new PipaperError(ErrorCode.TRANSPORT, `simulated Pi: ${reply.error}`);
    return reply;
  }
}

/** Read the pairing code the simulated Pi put on its "display", like a person looking at the screen. */
export async function readPairingCode(send, { timeoutMs = 3000 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { text } = await send({ op: "display" });
    const match = text?.match(/Pairing code:\s+(\S+)/);
    if (match) return match[1];
    if (Date.now() > end) throw new Error("the simulated Pi never showed a pairing code");
    await new Promise((r) => setTimeout(r, 20));
  }
}

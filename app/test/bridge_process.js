// Node-only: launches pi_bridge.py and exposes send(op) over its stdin/stdout.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";

const ROOT = new URL("../../", import.meta.url).pathname;
export const PYTHON = `${ROOT}controller/.venv/bin/python`;
export const BRIDGE = `${ROOT}app/test/pi_bridge.py`;

/** True if the controller's virtualenv exists, so tests that need the real receiver can run. */
export const bridgeAvailable = () => existsSync(PYTHON);

export class BridgeProcess {
  #child;
  #pending = new Map();
  #nextId = 1;
  stderr = "";

  static async start() {
    const bridge = new BridgeProcess();
    await bridge.#ready;
    return bridge;
  }

  #ready;

  constructor() {
    this.#child = spawn(PYTHON, [BRIDGE, "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child.stderr.on("data", (d) => { this.stderr += d; });
    const lines = createInterface({ input: this.#child.stdout });
    this.#ready = new Promise((resolve, reject) => {
      this.#child.on("error", reject);
      this.#child.on("exit", (code) => {
        const error = new Error(`pi_bridge exited (${code}):\n${this.stderr.slice(-2000)}`);
        reject(error);
        for (const { reject: r } of this.#pending.values()) r(error);
      });
      lines.on("line", (line) => {
        const message = JSON.parse(line);
        if (message.ready) return resolve();
        const waiter = this.#pending.get(message.id);
        if (waiter) {
          this.#pending.delete(message.id);
          waiter.resolve(message);
        }
      });
    });
    this.#ready.catch(() => {});
  }

  /** @returns {Promise<object>} the bridge's reply (which has `error` set on failure) */
  send = (op) => new Promise((resolve, reject) => {
    const id = this.#nextId++;
    this.#pending.set(id, { resolve, reject });
    this.#child.stdin.write(`${JSON.stringify({ ...op, id })}\n`);
  });

  async close() {
    this.#child.stdin.end();
    this.#child.kill();
  }
}

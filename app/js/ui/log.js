// Everything worth knowing about what happened, kept from page load whether or not anyone is looking.
// Never put secrets in here: no pairing codes, source keys or wifi passwords. (The client's own log
// already leaves the code out.)

const MAX_LINES = 1000;

export class LogStore {
  #lines = [];
  #listeners = new Set();
  #now;

  constructor(now = () => new Date()) {
    this.#now = now;
  }

  /** @param {"info" | "warn" | "error"} [level] */
  add(message, level = "info") {
    this.#lines.push({ time: this.#now(), level, message: String(message) });
    if (this.#lines.length > MAX_LINES) this.#lines.splice(0, this.#lines.length - MAX_LINES);
    for (const listener of this.#listeners) listener();
  }

  get lines() {
    return this.#lines;
  }

  clear() {
    this.#lines = [];
    for (const listener of this.#listeners) listener();
  }

  /** @returns {() => void} unsubscribe */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  static format(line) {
    return `[${line.time.toISOString().slice(11, 23)}] ${line.level === "info" ? "" : `${line.level}: `}${line.message}`;
  }

  toText() {
    return this.#lines.map(LogStore.format).join("\n");
  }
}

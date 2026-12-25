// One error type with a stable `code`, so UI code can branch without parsing messages.

export const ErrorCode = Object.freeze({
  UNSUPPORTED: "UNSUPPORTED",           // no Web Bluetooth in this browser
  CANCELLED: "CANCELLED",               // user dismissed the device chooser
  TRANSPORT: "TRANSPORT",               // a GATT operation failed
  BUSY: "BUSY",                         // the Pi already has a session (or is starting one)
  INVALID_CODE: "INVALID_CODE",         // malformed pairing code (never sent anywhere)
  WRONG_CODE: "WRONG_CODE",             // well-formed but incorrect; retry is allowed
  SESSION_CLOSED: "SESSION_CLOSED",     // the Pi ended or replaced our session
  DISCONNECTED: "DISCONNECTED",         // the Bluetooth link dropped
  TIMEOUT: "TIMEOUT",
  PROTOCOL: "PROTOCOL",                 // the Pi sent something we can't parse
  CRYPTO: "CRYPTO",                     // decryption/authentication failed
  REQUEST_FAILED: "REQUEST_FAILED",     // the Pi answered { ok: false, error }
  MESSAGE_TOO_LARGE: "MESSAGE_TOO_LARGE",
  INVALID_ARGUMENT: "INVALID_ARGUMENT", // a request argument failed validation (nothing was sent)
  NOT_READY: "NOT_READY",               // method called in the wrong client state
});

export class PipaperError extends Error {
  /**
   * @param {string} code one of ErrorCode
   * @param {string} message human readable
   * @param {object} [details] extra machine-readable data (e.g. { attempts })
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PipaperError";
    this.code = code;
    this.details = details;
  }
}

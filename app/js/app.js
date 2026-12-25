// DOM glue for the debug UI. All the protocol logic lives in client.js; this file only reads inputs,
// calls the client, and shows state. When you design the real UI, keep the client calls and the
// state -> enabled/disabled mapping, and replace everything else.

import { ClientState, PipaperClient } from "./client.js";
import { PipaperError } from "./errors.js";
import { WebBluetoothTransport } from "./transport.js";

const MAX_LOG_LINES = 500;

/**
 * @param {Document} doc
 * @param {object} options
 * @param {() => object} options.createTransport  returns a transport (see transport.js)
 * @param {boolean} [options.isSupported]         false shows the "unsupported browser" notice
 * @param {object} [options.clientOptions]        forwarded to PipaperClient
 */
export function createApp(doc, { createTransport, isSupported = WebBluetoothTransport.isSupported(), clientOptions } = {}) {
  const $ = (id) => {
    const element = doc.getElementById(id);
    if (!element) throw new Error(`debug.html is missing #${id}`);
    return element;
  };

  const client = new PipaperClient(createTransport(), clientOptions);
  let pending = false;       // an operation is in flight: its buttons stay disabled

  // ---------------------------------------------------------------- log and errors

  function log(message) {
    const out = $("log-output");
    const time = new Date().toISOString().slice(11, 23);
    const lines = (out.textContent + `[${time}] ${message}\n`).split("\n");
    out.textContent = lines.slice(-MAX_LOG_LINES - 1).join("\n");
  }

  function showError(error) {
    const text = error instanceof PipaperError ? `${error.code}: ${error.message}` : `Unexpected error: ${error?.message ?? error}`;
    $("error").textContent = text;
    log(`error: ${text}`);
  }

  /** Run an operation: clears the old error, disables controls while it runs, shows any failure. */
  async function run(label, operation) {
    $("error").textContent = "";
    pending = true;
    render();
    log(`> ${label}`);
    try {
      const result = await operation();
      log(`< ${label}: ok`);
      return result;
    } catch (e) {
      showError(e);
      return undefined;
    } finally {
      pending = false;
      render();
    }
  }

  // ---------------------------------------------------------------- rendering

  function render() {
    const state = client.state;
    const info = client.info;
    $("state").textContent = state;
    $("session-sid").textContent = info.sid ?? "-";
    $("session-mtu").textContent = info.mtu ?? "-";
    $("session-chunk").textContent = info.chunkSize ?? "-";

    const canConnect = state === ClientState.DISCONNECTED || state === ClientState.CLOSED;
    const live = [ClientState.CONNECTING, ClientState.AWAITING_CODE, ClientState.AUTHENTICATING, ClientState.READY].includes(state);
    $("connect").disabled = !isSupported || !canConnect || pending;
    $("disconnect").disabled = !live;
    $("code").disabled = $("pair-submit").disabled = state !== ClientState.AWAITING_CODE || pending;
    const ready = state === ClientState.READY && !pending;
    for (const id of ["text", "max-size", "text-submit", "ping"]) $(id).disabled = !ready;
  }

  // ---------------------------------------------------------------- events

  client.on("state", ({ state, reason }) => {
    log(`state: ${state}${reason ? ` (${reason})` : ""}`);
    // The session ended without the user asking (link dropped, the Pi closed it): say why.
    if (state === ClientState.CLOSED) $("error").textContent = `Session ended: ${reason ?? "unknown reason"}`;
    render();
  });
  client.on("log", log);

  $("connect").addEventListener("click", () => {
    // Called straight from the click: the browser only shows the device chooser inside a user gesture.
    run("connect", () => client.connect());
  });
  $("disconnect").addEventListener("click", () => client.disconnect());

  $("pair-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = $("code").value;
    run("authenticate", async () => {
      await client.authenticate(code);
      $("code").value = "";
    });
  });

  $("text-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = $("max-size").value.trim();
    const maxSize = raw === "" ? undefined : Number(raw);
    run("set text config", () => client.setTextConfig($("text").value, maxSize));
  });

  $("ping").addEventListener("click", () => run("ping", () => client.ping()));
  $("clear-log").addEventListener("click", () => { $("log-output").textContent = ""; });

  // ---------------------------------------------------------------- start

  if (!isSupported) {
    $("support").textContent = "This browser has no Web Bluetooth. Use Chrome or Edge (desktop or Android), on https:// or http://localhost.";
  } else {
    $("support").textContent = "Web Bluetooth is available.";
  }
  render();
  log("ready");

  // Handy from the devtools console: pipaper.client.ping(), pipaper.client.info, ...
  if (doc.defaultView) doc.defaultView.pipaper = { client };
  return { client, log, render };
}

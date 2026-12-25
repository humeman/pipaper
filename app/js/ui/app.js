// The real UI: connect -> pairing code -> load config -> edit pages -> send. All protocol work is the
// client's (js/client.js); this file decides which screen to show and owns the working copy of the program.
//
//   createUi(document.getElementById("app"), { createTransport: () => new WebBluetoothTransport() });
//
// Which screen shows is mostly a function of the client's state: not connected is the welcome screen,
// waiting for the code is the pairing screen, and once ready it is whatever `state.view` says.

import { ClientState, PipaperClient } from "../client.js";
import { ErrorCode, PipaperError } from "../errors.js";
import { WebBluetoothTransport } from "../transport.js";
import { explainPiError } from "./explain.js";
import { LogStore } from "./log.js";
import * as model from "./model.js";
import { editorView } from "./views/editor.js";
import { homeView } from "./views/home.js";
import { loadingView, pairView, welcomeView } from "./views/connect.js";
import { logView } from "./views/log.js";
import { settingsView } from "./views/settings.js";

const VIEWS = { welcome: welcomeView, pair: pairView, loading: loadingView, home: homeView, editor: editorView, settings: settingsView, log: logView };

/** The Pi gives short reasons when it ends a session; say them the way a person would. */
export function friendlyReason(reason) {
  const text = String(reason ?? "");
  if (/failed authentication/i.test(text)) return "too many wrong codes, so the Pi closed the connection";
  if (/auth timeout/i.test(text)) return "the code wasn't entered in time";
  if (/session timeout/i.test(text)) return "the connection went quiet and timed out";
  return text || "the connection ended";
}

/** One line for any error, for banners and the log. */
export function describe(error) {
  if (error instanceof PipaperError) return error.message;
  return `Unexpected error: ${error?.message ?? error}`;
}

/**
 * @param {HTMLElement} root
 * @param {object} options
 * @param {() => object} options.createTransport  see js/transport.js
 * @param {boolean} [options.isSupported]
 * @param {object} [options.clientOptions]        forwarded to PipaperClient
 */
export function createUi(root, { createTransport, isSupported = WebBluetoothTransport.isSupported(), clientOptions } = {}) {
  const log = new LogStore();
  const client = new PipaperClient(createTransport(), clientOptions);

  const nextColor = model.colorPicker();
  const colors = new WeakMap();

  const state = {
    view: "loading",         // which screen to show once connected
    program: null,           // the working copy, edited in place
    saved: null,             // serialize(program) as the Pi last had it, to tell what changed
    screenIdx: null,         // page open in the editor
    selected: null,          // element expanded in the editor
    busy: null,              // label of the operation in flight
    notice: null,            // { kind: "error" | "info" | "ok", text }
    code: "",                // pairing code as typed
    loadError: null,
    userDisconnect: false,
  };

  let shownView = null;

  /** `describe`, with a refusal from the Pi put in terms of the pages and elements being edited. */
  const explain = (error) => (error?.code === ErrorCode.REQUEST_FAILED ? explainPiError(error.message, state.program) : describe(error));

  const ctx = {
    state, client, log, isSupported,
    render, go, run, send, loadConfig, dirty, refreshDirty, revert,
    dismissNotice() {
      state.notice = null;
      render();
    },
    colorOf(el) {
      if (!colors.has(el)) colors.set(el, nextColor());
      return colors.get(el);
    },
    notify(kind, text) {
      state.notice = { kind, text };
    },
  };

  // ---------------------------------------------------------------- rendering

  function currentView() {
    switch (client.state) {
      case ClientState.READY: return state.view;
      case ClientState.AWAITING_CODE:
      case ClientState.AUTHENTICATING: return "pair";
      default: return "welcome";
    }
  }

  function render() {
    const name = currentView();
    root.replaceChildren(VIEWS[name](ctx));
    if (name !== shownView) {
      shownView = name;
      globalThis.scrollTo?.(0, 0);
    }
    root.querySelector("[data-autofocus]")?.focus({ preventScroll: true });
    refreshDirty();
  }

  /** Change screens. Notices belong to the screen they were raised on, so they are cleared unless one is given. */
  function go(view, patch = {}) {
    Object.assign(state, { notice: null }, patch, { view });
    render();
  }

  function dirty() {
    return state.program !== null && model.serialize(state.program) !== state.saved;
  }

  /** The "unsaved changes" indicators and buttons change as you type, without redrawing the screen you are typing in. */
  function refreshDirty() {
    const changed = dirty();
    for (const el of root.querySelectorAll("[data-dirty-label]")) {
      el.textContent = changed ? "Unsaved changes" : "Matches the Pi";
      el.classList.toggle("dirty", changed);
    }
    for (const el of root.querySelectorAll("[data-needs-dirty]")) el.disabled = !changed || Boolean(state.busy);
  }

  function revert() {
    state.program = model.clone(JSON.parse(state.saved));
    state.screenIdx = null;
    state.selected = null;
    log.add("reverted to what the Pi has");
    go("home", { notice: { kind: "info", text: "Changes discarded." } });
  }

  // ---------------------------------------------------------------- doing things

  /**
   * Run an operation with its buttons disabled, log it, and turn a failure into a banner.
   * @returns {Promise<{ ok: true, value: any } | { ok: false, error: Error }>}
   */
  async function run(label, operation, { quiet = false } = {}) {
    state.busy = label;
    state.notice = null;
    render();
    log.add(`> ${label}`);
    try {
      const value = await operation();
      log.add(`< ${label}: ok`);
      return { ok: true, value };
    } catch (error) {
      log.add(`${label} failed: ${describe(error)}`, "error");
      if (!quiet) state.notice = { kind: "error", text: explain(error) };
      return { ok: false, error };
    } finally {
      state.busy = null;
      render();
    }
  }

  async function loadConfig() {
    state.view = "loading";
    state.loadError = null;
    render();
    log.add("> get config");
    try {
      const program = await client.getConfig();
      state.program = program ? model.clone(program) : model.emptyProgram();
      state.saved = model.serialize(state.program);
      state.screenIdx = null;
      state.selected = null;
      log.add(`< get config: ${state.program.screens.length} page(s)`);
      state.view = "home";
    } catch (error) {
      // If the session died, the state handler has already moved to the welcome screen.
      log.add(`get config failed: ${describe(error)}`, "error");
      state.loadError = describe(error);
    }
    render();
  }

  async function send() {
    const program = model.clone(state.program);
    const result = await run(`send ${program.screens.length} page(s)`, () => client.setScreens(program));
    if (result.ok) {
      state.saved = model.serialize(program);
      state.notice = { kind: "ok", text: "Sent. The display will update in a moment." };
      render();
    }
  }

  // ---------------------------------------------------------------- client events

  function endSession() {
    state.program = null;
    state.saved = null;
    state.screenIdx = null;
    state.selected = null;
    state.view = "loading";
    state.loadError = null;
    state.code = "";
  }

  client.on("log", (message) => log.add(message));
  client.on("state", ({ state: next, reason }) => {
    log.add(`state: ${next}${reason ? ` (${reason})` : ""}`);
    if (next === ClientState.CLOSED) {
      endSession();
      state.notice = { kind: "error", text: `Disconnected: ${friendlyReason(reason)}.` };
    } else if (next === ClientState.DISCONNECTED) {
      endSession();
      if (state.userDisconnect) state.notice = { kind: "info", text: "Disconnected." };
      state.userDisconnect = false;
    }
    render();
  });

  ctx.disconnect = () => {
    state.userDisconnect = true;
    client.disconnect();
  };

  // ---------------------------------------------------------------- start

  render();
  log.add(isSupported ? "ready" : "ready (this browser has no Web Bluetooth)");

  // Handy from the devtools console: pipaper.client, pipaper.state, pipaper.log, pipaper.ui
  if (globalThis.window) globalThis.window.pipaper = { client, state, log, ui: ctx };
  return ctx;
}

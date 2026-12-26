// Before there is a config to edit: the welcome screen, the pairing code, and the wait while it loads.

import { ClientState } from "../../client.js";
import { ErrorCode } from "../../errors.js";
import { h } from "../dom.js";
import { button, noticeEl, spinner } from "./parts.js";

const MAX_CODE_ATTEMPTS = 10;   // the Pi closes the session after this many wrong codes

export function welcomeView(ctx) {
  const { state, client, isSupported } = ctx;
  const connecting = client.state === ClientState.CONNECTING;

  return h("main", { class: "hero" },
    h("h1", {}, "pipaper"),
    h("button", {
      type: "button", class: "primary big", disabled: !isSupported || connecting,
      // Straight from the click: the browser only shows its device chooser inside a user gesture.
      onclick: () => ctx.run("connect", async () => {
        await client.connect();
        state.view = "loading";
        state.code = "";
      }),
    }, connecting ? "Connecting..." : "Connect"),
    connecting ? h("p", { class: "muted" }, "Choose your display in the browser's list.") : null,
    noticeEl(state.notice),
    isSupported ? null : h("p", { class: "notice error", role: "alert" },
      "This browser can't use Bluetooth. Use Chrome or Edge, on https:// or http://localhost."));
}

export function pairView(ctx) {
  const { state, client } = ctx;
  const checking = client.state === ClientState.AUTHENTICATING;

  async function submit(event) {
    event.preventDefault();
    const result = await ctx.run("authenticate", () => client.authenticate(state.code), { quiet: true });
    if (result.ok) {
      state.code = "";
      await ctx.loadConfig();
      return;
    }
    const { error } = result;
    // If the Pi ended the session, the state handler has already said why; don't talk over it.
    if (client.state !== ClientState.AWAITING_CODE) return;
    if (error.code === ErrorCode.WRONG_CODE) {
      const tries = error.details?.attempts;
      state.notice = {
        kind: "error",
        text: `That code is wrong${tries ? ` (try ${tries} of ${MAX_CODE_ATTEMPTS})` : ""}. Check the display and try again.`,
      };
    } else if (error.code === ErrorCode.INVALID_CODE) {
      state.notice = { kind: "error", text: "The code is 12 characters: the letters a-z (no i, l or o) and the digits 2-9." };
    } else {
      state.notice = { kind: "error", text: error.message };
    }
    ctx.render();
  }

  const input = h("input", {
    type: "text", name: "code", class: "code-input", value: state.code, disabled: checking,
    autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: false,
    inputmode: "text", maxlength: 24, placeholder: "code from the display",
    "aria-label": "Pairing code", "data-autofocus": true,
    oninput: () => { state.code = input.value; },
  });

  return h("main", { class: "hero" },
    h("h1", {}, "pipaper"),
    h("form", { class: "pair", onsubmit: submit },
      h("p", {}, "Type the code shown on the display."),
      h("div", { class: "pair-row" },
        input,
        h("button", { type: "submit", class: "primary", disabled: checking }, checking ? "Checking..." : "Pair")),
      noticeEl(state.notice)),
    button("Cancel", () => ctx.disconnect(), { kind: "link" }));
}

export function loadingView(ctx) {
  const { state } = ctx;
  if (state.loadError) {
    return h("main", { class: "hero" },
      h("h1", {}, "pipaper"),
      h("p", { class: "notice error", role: "alert" }, `Couldn't read the display's settings: ${state.loadError}`),
      h("div", { class: "row" },
        button("Try again", () => ctx.loadConfig(), { kind: "primary" }),
        button("Disconnect", () => ctx.disconnect())));
  }
  return h("main", { class: "hero" },
    h("h1", {}, "pipaper"),
    spinner("Loading the display's settings..."));
}

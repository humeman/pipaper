// Pieces shared by the screens.

import { h } from "../dom.js";

export function spinner(label) {
  return h("div", { class: "spinner-row", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), label);
}

/** The banner at the top of a screen: what just failed, or worked. */
export function noticeEl(notice) {
  if (!notice) return null;
  return h("p", { class: `notice ${notice.kind}`, role: notice.kind === "error" ? "alert" : "status" }, notice.text);
}

/**
 * @param {object} ctx
 * @param {object} options
 * @param {{ label: string, onclick: () => void }} [options.back] shows a back button instead of the site name
 * @param {string} [options.title] shown after the back button
 * @param {Array<HTMLElement | null>} [options.actions] buttons on the right
 */
export function topbar(ctx, { back, title, actions = [] } = {}) {
  return h("header", { class: "topbar" },
    h("div", { class: "topbar-left" },
      back
        ? h("button", { type: "button", class: "link back", onclick: back.onclick }, `< ${back.label}`)
        : h("span", { class: "brand" }, "pipaper"),
      title ? h("span", { class: "topbar-title" }, title) : null),
    h("div", { class: "topbar-actions" }, actions));
}

export function button(label, onclick, { kind = "", disabled = false, title } = {}) {
  return h("button", { type: "button", class: kind, onclick, disabled, title }, label);
}

/** Stays at the bottom of the screen: whether there is anything unsent, and the Send button. */
export function sendBar(ctx) {
  const { state } = ctx;
  const empty = state.program.screens.length === 0;
  return h("footer", { class: "sendbar" },
    state.notice
      ? h("div", { class: `notice ${state.notice.kind}`, role: state.notice.kind === "error" ? "alert" : "status" },
        h("span", { class: "notice-text" }, state.notice.text),
        h("button", { type: "button", class: "link", "aria-label": "Dismiss", onclick: () => ctx.dismissNotice() }, "x"))
      : null,
    h("div", { class: "sendbar-row" },
    h("span", { class: "dirty-label", "data-dirty-label": true }),
    h("div", { class: "sendbar-actions" },
      h("button", { type: "button", class: "", "data-needs-dirty": true, onclick: () => ctx.revert() }, "Revert"),
      h("button", {
        type: "button", class: "primary", disabled: Boolean(state.busy) || empty,
        title: empty ? "Add a page first: the Pi needs at least one" : undefined,
        onclick: () => ctx.send(),
      }, state.busy?.startsWith("send") ? "Sending..." : "Send to Pi"))));
}

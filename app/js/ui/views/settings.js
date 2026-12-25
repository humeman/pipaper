import { h } from "../dom.js";
import { noticeEl, topbar } from "./parts.js";

// Kept across redraws (and out of the log): what has been typed so far.
const form = { ssid: "", password: "" };

export function settingsView(ctx) {
  const { state, client } = ctx;
  const busy = state.busy === "set network";

  async function submit(event) {
    event.preventDefault();
    if (form.ssid === "") return;
    // The password never goes in the log.
    const result = await ctx.run("set network", () => client.setNetwork(form.ssid, form.password));
    if (result.ok) {
      form.password = "";
      state.notice = { kind: "ok", text: `Sent. The Pi is switching to "${form.ssid}". This connection may drop while it does.` };
      ctx.render();
    }
  }

  return h("div", { class: "view" },
    topbar(ctx, { back: { label: "Pages", onclick: () => ctx.go("home") }, title: "Settings" }),
    h("main", { class: "container" },
      noticeEl(state.notice),
      h("form", { class: "card", onsubmit: submit },
        h("h2", {}, "WiFi"),
        h("p", { class: "muted" }, "The network the display should join. It leaves the one it is on now, so if it can't join this one you may need to reach it some other way."),
        h("label", { class: "field" },
          h("span", { class: "label" }, "Network name (SSID)"),
          h("input", { type: "text", value: form.ssid, autocomplete: "off", autocapitalize: "off", spellcheck: false, required: true, oninput: (e) => { form.ssid = e.target.value; } })),
        h("label", { class: "field" },
          h("span", { class: "label" }, "Password"),
          h("input", { type: "password", value: form.password, autocomplete: "off", oninput: (e) => { form.password = e.target.value; } })),
        h("div", { class: "row" },
          h("button", { type: "submit", class: "primary", disabled: busy }, busy ? "Setting…" : "Set"),
          busy ? h("span", { class: "muted" }, "This can take up to a minute.") : null))));
}


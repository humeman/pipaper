// The page list: what the display cycles through, with each page's disabled flag and duration.

import { h } from "../dom.js";
import * as model from "../model.js";
import { button, sendBar, topbar } from "./parts.js";

/** "" -> unset, otherwise the number as typed (the Pi says if it is out of range). */
function optionalNumber(text) {
  const t = text.trim();
  if (t === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

function setOrDelete(object, key, value) {
  if (value === undefined) delete object[key];
  else object[key] = value;
}

export function homeView(ctx) {
  const { state } = ctx;
  const program = state.program;
  const warnings = model.programWarnings(program);

  const open = (index, selected = null) => ctx.go("editor", { screenIdx: index, selected });

  const row = (screen, i) => {
    const count = model.elements(screen).length;
    const meta = screen.type === "TEXT"
      ? "Text"
      : `${count} element${count === 1 ? "" : "s"}`;

    return h("li", { class: `page${screen.disabled ? " is-disabled" : ""}` },
      h("div", { class: "page-order" },
        button("↑", () => { model.move(program.screens, i, -1); ctx.render(); }, { disabled: i === 0, title: "Move earlier" }),
        button("↓", () => { model.move(program.screens, i, 1); ctx.render(); }, { disabled: i === program.screens.length - 1, title: "Move later" })),
      h("button", { type: "button", class: "page-main", onclick: () => open(i) },
        h("strong", {}, model.screenLabel(screen, i)),
        h("span", { class: "muted" }, ` ${meta}`)),
      h("div", { class: "page-controls" },
        h("label", { class: "check" },
          h("input", {
            type: "checkbox", checked: Boolean(screen.disabled),
            onchange: (e) => {
              setOrDelete(screen, "disabled", e.target.checked ? true : undefined);
              e.target.closest(".page").classList.toggle("is-disabled", e.target.checked);
              ctx.refreshDirty();
            },
          }),
          "Disabled"),
        h("label", { class: "duration" },
          h("input", {
            type: "text", inputmode: "numeric", value: screen.duration ?? "", "aria-label": `Seconds on screen for ${model.screenLabel(screen, i)}`,
            placeholder: String(program.duration ?? model.DEFAULT_DURATION),
            oninput: (e) => { setOrDelete(screen, "duration", optionalNumber(e.target.value)); ctx.refreshDirty(); },
          }),
          " s"),
        button("Delete", () => {
          if (!globalThis.confirm(`Delete "${model.screenLabel(screen, i)}"?`)) return;
          program.screens.splice(i, 1);
          ctx.log.add(`deleted page ${i + 1}`);
          ctx.render();
        }, { kind: "danger" })));
  };

  const list = program.screens.length === 0
    ? h("p", { class: "muted empty" }, "No pages yet. Add one to put something on the display.")
    : h("ol", { class: "pages" }, program.screens.map(row));

  return h("div", { class: "view has-sendbar" },
    topbar(ctx, {
      actions: [
        button("Settings", () => ctx.go("settings")),
        button("Log", () => ctx.go("log")),
        button("Disconnect", () => ctx.disconnect()),
      ],
    }),
    h("main", { class: "container" },
      h("section", { class: "card" },
        h("div", { class: "card-head" },
          h("h2", {}, "Pages"),
          h("label", { class: "duration" },
            "Default time per page ",
            h("input", {
              type: "text", inputmode: "numeric", value: program.duration ?? "", placeholder: String(model.DEFAULT_DURATION),
              "aria-label": "Default seconds per page",
              oninput: (e) => { setOrDelete(program, "duration", optionalNumber(e.target.value)); ctx.refreshDirty(); },
            }),
            " s")),
        list,
        h("div", { class: "row" },
          button("+ Add page", () => {
            program.screens.push(model.newScreen(program.screens.length + 1));
            open(program.screens.length - 1);
          }, { kind: "primary", disabled: program.screens.length >= model.MAX_SCREENS }),
          h("span", { class: "muted" }, program.screens.length > 1
            ? "Pages show in this order, each for its time, and then it starts over."
            : "With one page the display just stays on it."))),
      warnings.length === 0 ? null : h("section", { class: "card warnings" },
        h("h2", {}, "Check these"),
        h("ul", {}, warnings.map((w) => h("li", {}, h("button", { type: "button", class: "link", onclick: () => open(w.screen, w.element) }, w.text)))))),
    sendBar(ctx));
}

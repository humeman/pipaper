import { h } from "../dom.js";
import { button, topbar } from "./parts.js";

export function logView(ctx) {
  const { log } = ctx;

  const list = h("ol", { class: "log" }, log.lines.map((line) =>
    h("li", { class: line.level }, h("time", {}, line.time.toISOString().slice(11, 23)), ` ${line.message}`)));
  if (log.lines.length === 0) list.append(h("li", { class: "muted" }, "Nothing logged yet."));

  const copy = button("Copy", async () => {
    try {
      await navigator.clipboard.writeText(log.toText());
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Couldn't copy";
    }
  });

  // Follow the log while this screen is open: when something is added, redraw (the app is the only listener).
  const view = h("div", { class: "view" },
    topbar(ctx, {
      back: { label: "Pages", onclick: () => ctx.go("home") },
      title: "Log",
      actions: [copy, button("Clear", () => log.clear(), { kind: "danger" })],
    }),
    h("main", { class: "container" }, h("section", { class: "card" }, list)));

  const stop = log.onChange(() => {
    if (!view.isConnected) return stop();
    ctx.render();
  });
  return view;
}


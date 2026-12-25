// One page: its name/time/disabled flag, a mini display showing where every element sits, and a card per
// element with a raw input for each field the Pi accepts. Elements are drawn in list order, so moving
// one down puts it on top of the ones above it.

import { h } from "../dom.js";
import { FIELDS, SOURCE_FIELDS, formatValue, parseInput } from "../fields.js";
import { createMinimap } from "../minimap.js";
import * as model from "../model.js";
import { parsePbm, pbmSizeOf, toBase64 } from "../pbm.js";
import { button, sendBar, topbar } from "./parts.js";

const MAX_UPLOAD_BYTES = 48 * 1024;   // a request can be 64 KB in all, and base64 adds a third

function setOrDelete(object, key, value) {
  if (value === undefined) delete object[key];
  else object[key] = value;
}

// --------------------------------------------------------------------- inputs

/** One labelled input bound to `target[def.key]`. `touch` is called after every edit. */
function control(def, target, touch) {
  const value = formatValue(def, target[def.key]);
  let input;

  if (def.kind === "text") {
    input = h("textarea", { rows: 3, value, spellcheck: false });
  } else if (def.kind === "bool" || def.kind === "enum") {
    const options = def.kind === "bool" ? ["true", "false"] : def.options;
    input = h("select", { value },
      h("option", { value: "" }, "(default)"),
      options.map((option) => h("option", { value: option, selected: option === value }, option)));
  } else {
    input = h("input", {
      type: def.kind === "secret" ? "password" : "text",
      value,
      inputmode: def.kind === "int" ? "numeric" : undefined,
      placeholder: def.kind === "int" && def.min !== undefined ? `${def.min} to ${def.max}` : undefined,
      autocomplete: "off", autocapitalize: "off", spellcheck: false,
    });
  }

  input.addEventListener("input", () => {
    setOrDelete(target, def.key, parseInput(def, input.value));
    touch();
  });

  return h("label", { class: `field${def.wide ? " wide" : ""}` },
    h("span", { class: "label" }, def.key),
    input,
    def.hint ? h("small", { class: "hint" }, def.hint) : null);
}

/** Upload a PBM into `el.pbm`, or clear it. */
function pbmControl(ctx, el, touch, redraw) {
  const info = h("small", { class: "hint" });
  const showInfo = () => {
    const size = pbmSizeOf(el.pbm);
    info.className = "hint";
    info.textContent = el.pbm === undefined
      ? "Upload a .pbm (P1 or P4, 1 bit). PNGs and the like need converting first."
      : size ? `Uploaded image, ${size.width}×${size.height} px.` : "The stored image can't be read as a PBM.";
  };
  showInfo();

  const file = h("input", {
    type: "file", accept: ".pbm,image/x-portable-bitmap",
    onchange: async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      try {
        const bytes = new Uint8Array(await chosen.arrayBuffer());
        if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`that file is ${bytes.length} bytes; the limit is ${MAX_UPLOAD_BYTES}`);
        const { width, height, format } = parsePbm(bytes);
        el.pbm = toBase64(bytes);
        ctx.log.add(`uploaded ${chosen.name}: ${format}, ${width}x${height}, ${bytes.length} bytes`);
        touch();
        redraw();
      } catch (e) {
        file.value = "";
        info.className = "hint bad";
        info.textContent = `Couldn't use that file: ${e.message}.`;
        ctx.log.add(`upload of ${chosen.name} refused: ${e.message}`, "warn");
      }
    },
  });

  return h("div", { class: "field wide" },
    h("span", { class: "label" }, "pbm"),
    h("div", { class: "row" },
      file,
      el.pbm === undefined ? null : button("Remove image", () => { delete el.pbm; touch(); redraw(); })),
    info);
}

function sourceSection(el, touch, redraw) {
  const toggle = h("label", { class: "check" },
    h("input", {
      type: "checkbox", checked: Boolean(el.source),
      onchange: (e) => {
        if (e.target.checked) el.source = { url: "" };
        else delete el.source;
        touch();
        redraw();
      },
    }),
    "Fetch the content from a URL");

  const help = el.type === "text"
    ? "The controller GETs the URL and shows the plain text it returns. The text above shows until the first answer."
    : "The controller GETs the URL and shows the raw PBM file it returns. The image above shows until the first answer.";

  return h("details", { class: "section", open: Boolean(el.source) },
    h("summary", {}, "Live content"),
    toggle,
    el.source
      ? h("div", { class: "fields" }, h("p", { class: "muted wide" }, help), SOURCE_FIELDS.map((def) => control(def, el.source, touch)))
      : null);
}

// --------------------------------------------------------------------- one element

function elementCard(ctx, screen, index, refresh, redraw) {
  const { state } = ctx;
  const el = model.elements(screen)[index];
  const list = model.elements(screen);
  const spec = FIELDS[el.type];
  const open = state.selected === index;

  const summary = h("span", { class: "el-summary" }, model.elementSummary(el));
  const warnings = h("ul", { class: "warn-list" });
  const update = () => {
    summary.textContent = model.elementSummary(el);
    warnings.replaceChildren(...model.elementWarnings(el).map((w) => h("li", {}, w)));
  };
  const touch = () => {
    update();
    refresh();
    ctx.refreshDirty();
  };
  update();

  const fieldGroup = (title, defs) => (defs.length === 0 ? null : h("div", { class: "section" },
    title ? h("h4", {}, title) : null,
    h("div", { class: "fields" }, defs.map((def) => (def.kind === "pbm"
      ? pbmControl(ctx, el, touch, redraw)
      : control(def, el, touch))))));

  const select = () => {
    state.selected = open ? null : index;
    redraw({ scrollTo: !open });
  };

  const header = h("div", { class: "el-head" },
    h("button", { type: "button", class: "el-toggle", "aria-expanded": String(open), onclick: select },
      h("span", { class: "swatch", style: { background: ctx.colorOf(el) } }),
      h("strong", {}, `${index + 1}. ${el.type}`),
      summary),
    h("div", { class: "el-buttons" },
      button("↑", () => { state.selected = model.move(list, index, -1); redraw(); }, { disabled: index === 0, title: "Draw earlier (further back)" }),
      button("↓", () => { state.selected = model.move(list, index, 1); redraw(); }, { disabled: index === list.length - 1, title: "Draw later (on top)" }),
      button("✕", () => {
        list.splice(index, 1);
        state.selected = null;
        ctx.log.add(`deleted element ${index + 1}`);
        redraw();
      }, { kind: "danger", title: "Delete this element" })));

  return h("article", {
    class: `el${open ? " open" : ""}`, style: { "--c": ctx.colorOf(el) }, dataset: { index },
  },
  header,
  warnings,
  open
    ? h("div", { class: "el-body" },
      fieldGroup("Position", spec.position),
      fieldGroup(el.type === "text" ? "Text" : el.type === "image" ? "Image" : null, spec.content),
      spec.source ? sourceSection(el, touch, redraw) : null,
      h("details", { class: "section" }, h("summary", {}, "Style"), fieldGroup(null, spec.style)))
    : null);
}

// --------------------------------------------------------------------- the page

function pageCard(ctx, screen, index) {
  const { state } = ctx;
  const touch = () => ctx.refreshDirty();
  const program = state.program;

  return h("section", { class: "card page-card" },
    h("div", { class: "fields" },
      control({ key: "name", kind: "string", hint: "only for you" }, screen, touch),
      control({ key: "duration", kind: "int", min: 10, max: 86400, hint: `seconds (default ${program.duration ?? model.DEFAULT_DURATION})` }, screen, touch),
      control({ key: "disabled", kind: "bool", hint: "skipped, but kept" }, screen, touch)));
}

function textScreenCard(ctx, screen) {
  const touch = () => ctx.refreshDirty();
  return h("section", { class: "card" },
    h("h2", {}, "Text page"),
    h("p", { class: "muted" }, "This page is a single block of text filling the display. Convert it to a layout to place text, images and shapes."),
    h("div", { class: "fields" },
      control({ key: "text", kind: "text", keepEmpty: true, wide: true }, screen.config, touch),
      control({ key: "max_size", kind: "int", min: 1, max: 1000, hint: "largest font size" }, screen.config, touch)),
    h("div", { class: "row" },
      button("Convert to layout", () => {
        const index = ctx.state.screenIdx;
        ctx.state.program.screens[index] = model.textScreenToLayout(screen);
        ctx.log.add(`converted page ${index + 1} to a layout`);
        ctx.render();
      })));
}

export function editorView(ctx) {
  const { state } = ctx;
  const screen = state.program.screens[state.screenIdx];
  const back = () => ctx.go("home");
  if (!screen) {
    queueMicrotask(back);
    return h("div", { class: "view" });
  }
  const index = state.screenIdx;
  const label = model.screenLabel(screen, index);
  const topBar = topbar(ctx, { back: { label: "Pages", onclick: back }, title: label });

  if (screen.type === "TEXT") {
    return h("div", { class: "view has-sendbar" },
      topBar,
      h("main", { class: "container" }, pageCard(ctx, screen, index), textScreenCard(ctx, screen)),
      sendBar(ctx));
  }

  const list = model.elements(screen);
  const minimap = createMinimap({
    onSelect: (i) => {
      state.selected = i;
      redraw({ scrollTo: true });
    },
  });
  const refresh = () => minimap.update(list, state.selected, ctx.colorOf);
  refresh();

  const elementsEl = h("div", { class: "elements" });
  const emptyEl = h("p", { class: "muted empty" }, "Nothing here yet. Add an element.");
  const fill = () => {
    elementsEl.replaceChildren(...list.map((_, i) => elementCard(ctx, screen, i, refresh, redraw)));
    emptyEl.hidden = list.length > 0;
  };

  function redraw({ scrollTo = false } = {}) {
    fill();
    refresh();
    ctx.refreshDirty();
    if (scrollTo && state.selected !== null) {
      elementsEl.querySelector(`[data-index="${state.selected}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
  fill();

  const add = (type) => {
    list.push(model.newElement(type));
    state.selected = list.length - 1;
    ctx.log.add(`added a ${type} element`);
    redraw({ scrollTo: true });
  };

  return h("div", { class: "view has-sendbar" },
    topBar,
    h("main", { class: "container" },
      pageCard(ctx, screen, index),
      h("div", { class: "editor-grid" },
        h("section", { class: "card preview" },
          minimap.el,
          h("p", { class: "muted caption" },
            `${model.DISPLAY.width} × ${model.DISPLAY.height} px. Each colored box is where an element sits (not what it looks like). Tap one to edit it.`)),
        h("section", { class: "card elements-card" },
          h("div", { class: "card-head" },
            h("h2", {}, "Elements"),
            h("span", { class: "muted" }, "Drawn top to bottom: later ones sit on top.")),
          emptyEl,
          elementsEl,
          h("div", { class: "row add-row" },
            model.ELEMENT_TYPES.map((type) => button(`+ ${type}`, () => add(type))))))),
    sendBar(ctx));
}

// The `pbm` field of an image element: upload or download a PBM file, make a blank one, and draw on it.
//
// The picture is held as a Bitmap while it is being edited and written back to `el.pbm` (base64 of a
// P4 file) when a stroke ends, so a drag stays cheap. A file that is only uploaded is stored as it
// came (a P1 stays a P1) until it is first drawn on.

import { h } from "../dom.js";
import { Bitmap, MAX_EDIT_SIZE, decodePbm, drawLine, encodePbm } from "../bitmap.js";
import { fromBase64, parsePbm, toBase64 } from "../pbm.js";
import { button } from "./parts.js";

const MAX_UPLOAD_BYTES = 48 * 1024;   // a request can be 64 KB in all, and base64 adds a third
const MAX_UNDO = 50;
const MIN_CELL = 3;
const MAX_CELL = 24;
const DEFAULT_SIZE = 32;

// Kept while the page is open, so the pen and grid stay as they were from one image to the next.
const session = { color: 1, grid: true };
const filenames = new WeakMap();   // element -> name of the file it came from, for the download

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "image/x-portable-bitmap" }));
  const link = h("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A whole number in a text box, or null. */
function readSize(input) {
  const n = Number(input.value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_EDIT_SIZE ? n : null;
}

/**
 * @param {object} ctx
 * @param {object} el the image element; `el.pbm` is read and written
 * @param {() => void} touch called after any change, to refresh the mini display and the "unsent" marker
 * @param {() => void} redraw rebuilds the element card (used when the image is replaced or removed)
 */
export function pbmControl(ctx, el, touch, redraw) {
  const info = h("small", { class: "hint" });
  const setInfo = (text, bad = false) => {
    info.className = bad ? "hint bad" : "hint";
    info.textContent = text;
  };

  const bytes = el.pbm === undefined ? null : fromBase64(el.pbm);
  let header = null;
  let problem = null;
  if (el.pbm !== undefined) {
    try {
      if (!bytes) throw new Error("it isn't valid base64");
      header = parsePbm(bytes);
    } catch (e) {
      problem = `The stored image can't be read: ${e.message}.`;
    }
  }

  // ---- file buttons

  const file = h("input", {
    type: "file", accept: ".pbm,image/x-portable-bitmap", hidden: true,
    onchange: async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      try {
        const data = new Uint8Array(await chosen.arrayBuffer());
        if (data.length > MAX_UPLOAD_BYTES) throw new Error(`that file is ${data.length} bytes; the limit is ${MAX_UPLOAD_BYTES}`);
        const { width, height, format } = parsePbm(data);
        decodePbm(data);   // the pixels too, so a truncated P1 is refused here and not by the Pi
        el.pbm = toBase64(data);
        filenames.set(el, chosen.name);
        ctx.log.add(`uploaded ${chosen.name}: ${format}, ${width}x${height}, ${data.length} bytes`);
        touch();
        redraw();
      } catch (e) {
        file.value = "";
        setInfo(`Couldn't use that file: ${e.message}.`, true);
        ctx.log.add(`upload of ${chosen.name} refused: ${e.message}`, "warn");
      }
    },
  });

  const buttons = h("div", { class: "row bitmap-files" },
    file,
    button("Upload .pbm...", () => file.click()),
    el.pbm === undefined ? null : button("Download", () => {
      // What is stored now, not what was there when this was built: it may have been drawn on since.
      const current = fromBase64(el.pbm);
      if (current) download(current, filenames.get(el) ?? "image.pbm");
    }, { disabled: !bytes }),
    el.pbm === undefined ? null : button("Remove image", () => { delete el.pbm; touch(); redraw(); }, { kind: "danger" }));

  const wrap = (...children) => h("div", { class: "field wide bitmap" }, h("span", { class: "label" }, "pbm"), buttons, ...children, info);

  // ---- nothing yet: offer a blank one

  if (el.pbm === undefined) {
    const numeric = (v) => (Number.isInteger(v) && v >= 1 && v <= MAX_EDIT_SIZE ? v : DEFAULT_SIZE);
    const w = h("input", { type: "text", inputmode: "numeric", value: numeric(el.w), "aria-label": "Width in pixels" });
    const hh = h("input", { type: "text", inputmode: "numeric", value: numeric(el.h), "aria-label": "Height in pixels" });
    setInfo("Upload a .pbm (P1 or P4, 1 bit), or draw one. PNGs and the like need converting first.");
    return wrap(h("div", { class: "row bitmap-new" },
      "New image",
      h("label", { class: "inline" }, w, " wide"),
      h("label", { class: "inline" }, hh, " high"),
      button("Draw it", () => {
        const width = readSize(w), height = readSize(hh);
        if (width === null || height === null) return setInfo(`The size must be whole numbers from 1 to ${MAX_EDIT_SIZE}.`, true);
        el.pbm = toBase64(encodePbm(new Bitmap(width, height)));
        filenames.delete(el);
        ctx.log.add(`started a blank ${width}x${height} image`);
        touch();
        redraw();
      }, { kind: "primary" })));
  }

  if (problem) {
    setInfo(problem, true);
    return wrap();
  }

  const { width, height, format } = header;
  if (width > MAX_EDIT_SIZE || height > MAX_EDIT_SIZE) {
    setInfo(`${width}x${height} px. Too big to edit here (the limit is ${MAX_EDIT_SIZE}x${MAX_EDIT_SIZE}), but it can be downloaded or replaced.`);
    return wrap();
  }

  // ---- the editor

  let bitmap;
  try {
    bitmap = decodePbm(bytes);
  } catch (e) {
    setInfo(`The stored image can't be read: ${e.message}.`, true);
    return wrap();
  }

  const undo = [];
  let cell = MIN_CELL;
  let drawing = false;
  let last = null;
  let changed = false;

  const canvas = h("canvas", { class: "bitmap-canvas", role: "img", "aria-label": "Drawing area: drag to draw" });
  const ctx2d = canvas.getContext("2d");
  const scroller = h("div", { class: "bitmap-scroll" }, canvas);

  const describe = () => setInfo(`${bitmap.width}x${bitmap.height} px${format === "P1" && !changed ? " (P1; drawing on it saves it as P4)" : ""}.`);

  const gridOn = () => session.grid && cell >= 4;
  /** Position of grid line k of n: on a pixel boundary so it stays one device pixel wide. */
  const line = (k, n) => (k === n ? n * cell - 0.5 : k * cell + 0.5);

  function paintCell(x, y) {
    ctx2d.fillStyle = bitmap.get(x, y) ? "#000" : "#fff";
    ctx2d.fillRect(x * cell, y * cell, cell, cell);
    if (!gridOn()) return;
    ctx2d.strokeStyle = "rgba(128, 128, 128, 0.55)";
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    ctx2d.moveTo(line(x, bitmap.width), y * cell); ctx2d.lineTo(line(x, bitmap.width), (y + 1) * cell);
    ctx2d.moveTo(line(x + 1, bitmap.width), y * cell); ctx2d.lineTo(line(x + 1, bitmap.width), (y + 1) * cell);
    ctx2d.moveTo(x * cell, line(y, bitmap.height)); ctx2d.lineTo((x + 1) * cell, line(y, bitmap.height));
    ctx2d.moveTo(x * cell, line(y + 1, bitmap.height)); ctx2d.lineTo((x + 1) * cell, line(y + 1, bitmap.height));
    ctx2d.stroke();
  }

  function paintAll() {
    const ratio = globalThis.devicePixelRatio || 1;
    canvas.width = bitmap.width * cell * ratio;
    canvas.height = bitmap.height * cell * ratio;
    canvas.style.width = `${bitmap.width * cell}px`;
    canvas.style.height = `${bitmap.height * cell}px`;
    ctx2d.setTransform(ratio, 0, 0, ratio, 0, 0);

    ctx2d.fillStyle = "#fff";
    ctx2d.fillRect(0, 0, bitmap.width * cell, bitmap.height * cell);
    ctx2d.fillStyle = "#000";
    for (let y = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++) if (bitmap.get(x, y)) ctx2d.fillRect(x * cell, y * cell, cell, cell);
    }
    if (gridOn()) {
      ctx2d.strokeStyle = "rgba(128, 128, 128, 0.55)";
      ctx2d.lineWidth = 1;
      ctx2d.beginPath();
      for (let x = 0; x <= bitmap.width; x++) { ctx2d.moveTo(line(x, bitmap.width), 0); ctx2d.lineTo(line(x, bitmap.width), bitmap.height * cell); }
      for (let y = 0; y <= bitmap.height; y++) { ctx2d.moveTo(0, line(y, bitmap.height)); ctx2d.lineTo(bitmap.width * cell, line(y, bitmap.height)); }
      ctx2d.stroke();
    }
  }

  /** Make the cells as big as fit, within reason; wider than the screen scrolls. */
  function fit() {
    const room = scroller.clientWidth || 320;
    cell = clamp(Math.floor(room / bitmap.width), MIN_CELL, MAX_CELL);
    paintAll();
  }

  function commit() {
    el.pbm = toBase64(encodePbm(bitmap));
    changed = true;
    describe();
    touch();
  }

  function remember() {
    undo.push(bitmap.clone());
    if (undo.length > MAX_UNDO) undo.shift();
    undoButton.disabled = false;
  }

  function cellAt(event) {
    const box = canvas.getBoundingClientRect();
    return [
      clamp(Math.floor((event.clientX - box.left) / cell), 0, bitmap.width - 1),
      clamp(Math.floor((event.clientY - box.top) / cell), 0, bitmap.height - 1),
    ];
  }

  function stroke(from, to) {
    for (const [x, y] of drawLine(bitmap, from[0], from[1], to[0], to[1], session.color)) paintCell(x, y);
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    remember();
    drawing = true;
    last = cellAt(event);
    stroke(last, last);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    const here = cellAt(event);
    stroke(last, here);
    last = here;
  });
  const finish = () => {
    if (!drawing) return;
    drawing = false;
    commit();
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);

  // ---- tools

  const pen = (value, label) => h("button", {
    type: "button", "aria-pressed": String(session.color === value), dataset: { pen: value },
    onclick: () => {
      session.color = value;
      for (const b of tools.querySelectorAll("[data-pen]")) b.setAttribute("aria-pressed", String(Number(b.dataset.pen) === value));
    },
  }, label);

  const gridBox = h("input", {
    type: "checkbox", checked: session.grid,
    onchange: () => { session.grid = gridBox.checked; paintAll(); },
  });

  const undoButton = button("Undo", () => {
    const previous = undo.pop();
    if (!previous) return;
    bitmap = previous;
    undoButton.disabled = undo.length === 0;
    sizeW.value = bitmap.width;
    sizeH.value = bitmap.height;
    fit();
    commit();
  }, { disabled: true });

  /** Run a whole-image change as one undoable step. */
  const edit = (change) => () => {
    remember();
    bitmap = change(bitmap) ?? bitmap;
    sizeW.value = bitmap.width;
    sizeH.value = bitmap.height;
    fit();
    commit();
  };

  const tools = h("div", { class: "row bitmap-tools" },
    h("span", { class: "segmented", role: "group", "aria-label": "Pen colour" }, pen(1, "Black"), pen(0, "White")),
    h("label", { class: "check" }, gridBox, "Grid lines"),
    undoButton,
    button("Clear", edit((b) => { b.clear(); })),
    button("Invert", edit((b) => { b.invert(); })));

  const sizeW = h("input", { type: "text", inputmode: "numeric", value: bitmap.width, "aria-label": "Width in pixels" });
  const sizeH = h("input", { type: "text", inputmode: "numeric", value: bitmap.height, "aria-label": "Height in pixels" });
  const size = h("div", { class: "row bitmap-size" },
    "Size",
    h("label", { class: "inline" }, sizeW, " wide"),
    h("label", { class: "inline" }, sizeH, " high"),
    button("Resize", () => {
      const width = readSize(sizeW), newHeight = readSize(sizeH);
      if (width === null || newHeight === null) return setInfo(`The size must be whole numbers from 1 to ${MAX_EDIT_SIZE}.`, true);
      if (width === bitmap.width && newHeight === bitmap.height) return;
      edit((b) => b.resized(width, newHeight))();
    }),
    h("span", { class: "hint" }, "Keeps the top-left; new space is white."));

  // The canvas needs to be on the page to be measured, and measured again if the page changes width.
  if (globalThis.ResizeObserver) new ResizeObserver(() => { if (!drawing) fit(); }).observe(scroller);
  else queueMicrotask(fit);
  paintAll();
  describe();

  return wrap(tools, size, scroller);
}

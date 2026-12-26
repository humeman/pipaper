// The editable program, and the geometry the mini display needs. No DOM in here, so it can be tested in Node.
//
// A program is exactly what the Pi's set_screens takes and get_config returns:
//   { duration?, screens: [{ name?, type, config, duration?, disabled? }] }
// The editor works on it in place, and unset fields are simply absent: the Pi applies its defaults.

import { pbmSizeOf } from "./pbm.js";

export const DISPLAY = Object.freeze({ width: 250, height: 122 });
export const MIN_DURATION = 10;
export const DEFAULT_DURATION = 60;
export const MAX_SCREENS = 16;

export const ELEMENT_TYPES = Object.freeze(["text", "image", "rect", "line"]);

// ------------------------------------------------------------------ building

export function newScreen(n = 1) {
  return { name: `Page ${n}`, type: "LAYOUT", config: { elements: [] } };
}

export function newElement(type) {
  switch (type) {
    case "text": return { type, x: 0, y: 0, w: 120, h: 30, text: "Hello" };
    case "image": return { type, x: 0, y: 0 };
    case "rect": return { type, x: 0, y: 0, w: 60, h: 30 };
    case "line": return { type, x1: 0, y1: 0, x2: -1, y2: -1 };
    default: throw new RangeError(`unknown element type ${type}`);
  }
}

/** A text screen as a layout with one element filling the screen, so it can be edited element by element. */
export function textScreenToLayout(screen) {
  if (screen.type !== "TEXT") return screen;
  const text = { type: "text", text: screen.config.text ?? "" };
  if (screen.config.max_size !== undefined) text.max_size = screen.config.max_size;
  return { ...screen, type: "LAYOUT", config: { elements: [text] } };
}

export function elements(screen) {
  return screen.type === "LAYOUT" ? screen.config.elements : [];
}

export function emptyProgram() {
  return { screens: [] };
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Serialize for sending, and for comparing against what the Pi has. */
export function serialize(program) {
  return JSON.stringify(program);
}

/** Move array[index] by delta places (-1 up, +1 down), in place. Returns the new index. */
export function move(array, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= array.length || to < 0 || to >= array.length) return index;
  const [item] = array.splice(index, 1);
  array.splice(to, 0, item);
  return to;
}

export function screenLabel(screen, index) {
  return screen.name?.trim() || `Page ${index + 1}`;
}

/** One-line description of an element, for its card header. */
export function elementSummary(el) {
  switch (el.type) {
    case "text": {
      const text = el.text ?? (el.source ? "(from a URL)" : "");
      return text.length > 28 ? `${text.slice(0, 25)}...` : text || "(empty)";
    }
    case "image": return el.source ? "from a URL" : el.asset ?? (el.pbm ? "uploaded PBM" : "(no image yet)");
    case "rect": return el.fill ? "filled" : "outline";
    case "line": return `(${el.x1 ?? "?"},${el.y1 ?? "?"}) to (${el.x2 ?? "?"},${el.y2 ?? "?"})`;
    default: return "";
  }
}

// ------------------------------------------------------------------ colors

/** Distinct colors that still look random: the hue steps by the golden angle from a random start. */
export function colorPicker(random = Math.random) {
  let hue = random() * 360;
  return () => {
    hue = (hue + 137.508) % 360;
    return `hsl(${hue.toFixed(0)} 70% 42%)`;
  };
}

// ------------------------------------------------------------------ geometry

const number = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : undefined);
const start = (v, extent) => (v < 0 ? extent + v : v);

/** Size an image has with no w/h: itself, scaled, plus border and padding. Unknown images get a placeholder. */
export function intrinsicSize(el) {
  const inset = (number(el.border) ?? 0) + (number(el.padding) ?? 0);
  const scale = Math.max(1, number(el.scale) ?? 1);
  const known = typeof el.pbm === "string" ? pbmSizeOf(el.pbm) : null;
  const { width, height } = known ?? { width: 32, height: 32 };
  return { w: width * scale + 2 * inset, h: height * scale + 2 * inset, known: known !== null };
}

function extent(value, from, screenExtent, intrinsic) {
  if (value === "fill") return Math.max(0, screenExtent - from);
  const pixels = number(value);
  if (pixels !== undefined) return Math.max(0, pixels);
  return intrinsic ?? Math.max(0, screenExtent - from);
}

/**
 * Where an element sits on the screen, the way the driver works it out: negative x/y count from the
 * far edge, "fill" runs to the screen edge, and an image with no w/h is its own size. Boxes may hang
 * off the screen (the driver clips them). A line's box is the one around its two ends.
 * @returns {{ x: number, y: number, w: number, h: number, line?: object }}
 */
export function resolveBox(el, canvas = DISPLAY) {
  const { width: W, height: H } = canvas;

  if (el.type === "line") {
    const x1 = start(number(el.x1) ?? 0, W), y1 = start(number(el.y1) ?? 0, H);
    const x2 = start(number(el.x2) ?? 0, W), y2 = start(number(el.y2) ?? 0, H);
    const t = Math.max(1, number(el.thickness) ?? 1);
    const left = Math.min(x1, x2) - Math.floor(t / 2);
    const top = Math.min(y1, y2) - Math.floor(t / 2);
    return {
      x: left, y: top,
      w: Math.abs(x2 - x1) + t, h: Math.abs(y2 - y1) + t,
      line: { x1, y1, x2, y2, thickness: t },
    };
  }

  const x = start(number(el.x) ?? 0, W);
  const y = start(number(el.y) ?? 0, H);
  const intrinsic = el.type === "image" ? intrinsicSize(el) : null;
  return {
    x, y,
    w: extent(el.w, x, W, intrinsic?.w),
    h: extent(el.h, y, H, intrinsic?.h),
  };
}

// ------------------------------------------------------------------ checks

/**
 * Things that are probably not what was meant, found without asking the Pi. These only warn: the Pi
 * is the one that accepts or refuses a program.
 */
export function elementWarnings(el) {
  const warnings = [];
  if (el.type === "text" && el.text === undefined && !el.source) warnings.push("Needs text, or a URL to fetch it from.");
  if (el.type === "image") {
    const given = (el.pbm !== undefined) + (el.asset !== undefined);
    if (given === 0 && !el.source) warnings.push("Needs an image: upload a PBM, name an asset, or fetch one from a URL.");
    if (given > 1) warnings.push("Both an uploaded image and an asset are set. Keep one.");
  }
  if (el.source && !String(el.source.url ?? "").match(/^https?:\/\/\S+$/i)) warnings.push("The URL must start with http:// or https://.");
  return warnings;
}

export function programWarnings(program) {
  const out = [];
  program.screens.forEach((screen, i) => {
    elements(screen).forEach((el, j) => {
      for (const w of elementWarnings(el)) out.push({ screen: i, element: j, text: `${screenLabel(screen, i)}, element ${j + 1}: ${w}` });
    });
  });
  return out;
}

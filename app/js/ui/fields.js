// What each kind of element accepts, as data, so the editor can show every field as a plain input.
// This mirrors the Pi's models (controller/controller/data.py); the Pi is still the one that checks,
// and its error message is shown when Send is refused.
//
// Field kinds:
//   int     whole number (min/max shown as hints)
//   dim     a number of pixels or the word "fill"
//   size    a font size or the word "fit"
//   string  one line of text
//   text    several lines; empty is kept (an empty text is not the same as no text)
//   bool    unset / true / false
//   enum    one of `options`, or unset
//   font    one of the fonts in fonts.js, shown in its own face

const ALIGNS = ["left", "center", "right"];
const VALIGNS = ["top", "middle", "bottom"];

const box = {
  position: [
    { key: "x", kind: "int", min: -2000, max: 2000, hint: "negative counts from the right" },
    { key: "y", kind: "int", min: -2000, max: 2000, hint: "negative counts from the bottom" },
    { key: "w", kind: "dim", hint: "pixels or fill" },
    { key: "h", kind: "dim", hint: "pixels or fill" },
  ],
  style: [
    { key: "padding", kind: "int", min: 0, max: 200 },
    { key: "border", kind: "int", min: 0, max: 200 },
    { key: "invert", kind: "bool" },
    { key: "blend", kind: "enum", options: ["over", "replace", "xor"] },
  ],
};

export const FIELDS = Object.freeze({
  text: {
    position: box.position,
    content: [
      { key: "text", kind: "text", keepEmpty: true, wide: true, hint: "{time} {date} {hostname} {ip} are filled in on the Pi, {{ and }} are literal braces." },
    ],
    style: [
      { key: "size", kind: "size", hint: "pixels (4-500) or fit" },
      { key: "max_size", kind: "int", min: 1, max: 1000, hint: "largest size when fitting" },
      { key: "align", kind: "enum", options: ALIGNS },
      { key: "valign", kind: "enum", options: VALIGNS },
      { key: "line_spacing", kind: "int", min: -50, max: 200 },
      { key: "overflow", kind: "enum", options: ["clip", "ellipsis"] },
      { key: "font", kind: "font", hint: "which font on the display" },
      ...box.style,
    ],
    source: true,
  },
  image: {
    position: box.position,
    content: [
      { key: "pbm", kind: "pbm" },
      { key: "asset", kind: "string", hint: "name of a .pbm on the Pi" },
    ],
    style: [
      { key: "scale", kind: "int", min: 1, max: 16 },
      { key: "align", kind: "enum", options: ALIGNS },
      { key: "valign", kind: "enum", options: VALIGNS },
      ...box.style,
    ],
    source: true,
  },
  rect: {
    position: box.position,
    content: [],
    style: [{ key: "fill", kind: "bool" }, ...box.style],
    source: false,
  },
  line: {
    position: [
      { key: "x1", kind: "int", min: -2000, max: 2000 },
      { key: "y1", kind: "int", min: -2000, max: 2000 },
      { key: "x2", kind: "int", min: -2000, max: 2000, hint: "-1 is the last column" },
      { key: "y2", kind: "int", min: -2000, max: 2000, hint: "-1 is the last row" },
    ],
    content: [],
    style: [
      { key: "thickness", kind: "int", min: 1, max: 50 },
      { key: "color", kind: "enum", options: ["black", "white"] },
    ],
    source: false,
  },
});

export const SOURCE_FIELDS = Object.freeze([
  { key: "url", kind: "string", wide: true, hint: "http:// or https://" },
  { key: "key", kind: "secret", hint: "sent as a bearer token; optional" },
  { key: "refresh", kind: "int", min: 10, max: 86400, hint: "seconds (default 60)" },
  { key: "insecure", kind: "bool", hint: "true accepts a self-signed certificate and trusts the network" },
]);

/**
 * Turn what was typed into the value to store. undefined means "unset": the key is removed.
 * Nothing is rejected here: a value that can't be right is kept as typed so the Pi can say why.
 */
export function parseInput(def, raw) {
  const text = typeof raw === "string" ? raw : String(raw ?? "");
  switch (def.kind) {
    case "text":
      return text === "" && !def.keepEmpty ? undefined : text;
    case "bool":
      return text === "true" ? true : text === "false" ? false : undefined;
    case "int": {
      if (text.trim() === "") return undefined;
      const n = Number(text);
      return Number.isFinite(n) ? n : text;
    }
    case "dim":
    case "size": {
      const word = def.kind === "dim" ? "fill" : "fit";
      const t = text.trim();
      if (t === "") return undefined;
      if (t.toLowerCase() === word) return word;
      const n = Number(t);
      return Number.isFinite(n) ? n : t;
    }
    default:   // string, secret, enum
      return text === "" ? undefined : text;
  }
}

/** The inverse, for filling an input. */
export function formatValue(def, value) {
  if (value === undefined || value === null) return "";
  if (def.kind === "bool") return String(value);
  return String(value);
}

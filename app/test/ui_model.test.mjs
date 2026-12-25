import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FIELDS, parseInput } from "../js/ui/fields.js";
import {
  colorPicker, elementWarnings, intrinsicSize, move, newElement, programWarnings, resolveBox, textScreenToLayout,
} from "../js/ui/model.js";
import { fromBase64, parsePbm, pbmSizeOf, toBase64 } from "../js/ui/pbm.js";
import { LogStore } from "../js/ui/log.js";

const P4 = new TextEncoder().encode("P4\n16 2\n").length;
const pbm = (header, data = []) => Uint8Array.from([...new TextEncoder().encode(header), ...data]);

describe("pbm", () => {
  it("reads P4 and P1 headers, comments included", () => {
    assert.deepEqual(parsePbm(pbm("P4\n16 2\n", [1, 2, 3, 4])), { format: "P4", width: 16, height: 2 });
    assert.deepEqual(parsePbm(pbm("P1\n# made by hand\n3 2\n101\n010\n")), { format: "P1", width: 3, height: 2 });
    assert.equal(P4, 8);
  });

  it("refuses what the Pi would", () => {
    for (const bad of [pbm(""), pbm("P6\n1 1\n"), pbm("GIF89a"), pbm("P4\n0 5\n"), pbm("P4\n99999 99999\n"), pbm("P4\n8 8\n", [1]), pbm("P4\n8")]) {
      assert.throws(() => parsePbm(bad));
    }
  });

  it("round-trips base64 and reports sizes", () => {
    const bytes = pbm("P4\n16 2\n", [1, 2, 3, 4]);
    assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
    assert.deepEqual(pbmSizeOf(toBase64(bytes)), { width: 16, height: 2 });
    assert.equal(pbmSizeOf("!!!"), null);
    assert.equal(pbmSizeOf(toBase64(pbm("nope"))), null);
    assert.equal(pbmSizeOf(undefined), null);
    const big = new Uint8Array(100000).fill(65);   // more than one btoa chunk
    assert.deepEqual(fromBase64(toBase64(big)), big);
  });
});

describe("resolveBox (the driver's rules)", () => {
  const box = (el) => { const { x, y, w, h } = resolveBox(el); return { x, y, w, h }; };

  it("takes x, y, w, h as given and fills the rest", () => {
    assert.deepEqual(box({ type: "rect", x: 10, y: 20, w: 30, h: 15 }), { x: 10, y: 20, w: 30, h: 15 });
    assert.deepEqual(box({ type: "rect", x: 100, y: 100 }), { x: 100, y: 100, w: 150, h: 22 });
    assert.deepEqual(box({ type: "text", w: "fill", h: "fill", x: 50 }), { x: 50, y: 0, w: 200, h: 122 });
    assert.deepEqual(box({ type: "rect" }), { x: 0, y: 0, w: 250, h: 122 });
  });

  it("counts negative x and y from the far edge", () => {
    assert.deepEqual(box({ type: "rect", x: -60, y: -10, w: 60, h: 10 }), { x: 190, y: 112, w: 60, h: 10 });
    assert.deepEqual(box({ type: "rect", x: -20, y: -10 }), { x: 230, y: 112, w: 20, h: 10 });
  });

  it("lets boxes hang off the screen, and keeps a zero size", () => {
    assert.deepEqual(box({ type: "rect", x: 245, y: 120, w: 50, h: 50 }), { x: 245, y: 120, w: 50, h: 50 });
    assert.equal(box({ type: "rect", w: 0, h: 5 }).w, 0);
    assert.equal(box({ type: "rect", x: 300 }).w, 0);
  });

  it("sizes an image with no w/h from the image, scale, border and padding", () => {
    const b64 = toBase64(pbm("P4\n16 8\n", new Array(16).fill(0)));
    assert.deepEqual(box({ type: "image", x: 5, y: 6, pbm: b64 }), { x: 5, y: 6, w: 16, h: 8 });
    assert.deepEqual(box({ type: "image", pbm: b64, scale: 3, border: 1, padding: 2 }), { x: 0, y: 0, w: 54, h: 30 });
    assert.deepEqual(box({ type: "image", pbm: b64, w: 100 }), { x: 0, y: 0, w: 100, h: 8 });
    assert.equal(intrinsicSize({ type: "image", asset: "logo.pbm" }).known, false);   // unknown: a placeholder
    assert.deepEqual(box({ type: "image", asset: "logo.pbm" }), { x: 0, y: 0, w: 32, h: 32 });
  });

  it("boxes a line around its ends, whichever way it runs", () => {
    const down = resolveBox({ type: "line", x1: 10, y1: 5, x2: 50, y2: 25 });
    assert.deepEqual({ x: down.x, y: down.y, w: down.w, h: down.h }, { x: 10, y: 5, w: 41, h: 21 });
    const up = resolveBox({ type: "line", x1: 50, y1: 25, x2: 10, y2: 5 });
    assert.deepEqual({ x: up.x, y: up.y, w: up.w, h: up.h }, { x: 10, y: 5, w: 41, h: 21 });
    const edge = resolveBox({ type: "line", x1: 0, y1: -1, x2: -1, y2: -1 });
    assert.deepEqual([edge.line.x1, edge.line.y1, edge.line.x2, edge.line.y2], [0, 121, 249, 121]);
    assert.equal(resolveBox({ type: "line", x1: 0, y1: 10, x2: 20, y2: 10, thickness: 5 }).h, 5);
  });

  it("copes with half-typed values", () => {
    assert.deepEqual(box({ type: "rect", x: "12", w: "wide", h: NaN }), { x: 0, y: 0, w: 250, h: 122 });
  });
});

describe("editing helpers", () => {
  it("moves things and stays in bounds", () => {
    const a = ["a", "b", "c"];
    assert.equal(move(a, 1, -1), 0);
    assert.deepEqual(a, ["b", "a", "c"]);
    assert.equal(move(a, 0, -1), 0);
    assert.equal(move(a, 2, 1), 2);
    assert.equal(move(a, 0, 1), 1);
    assert.deepEqual(a, ["a", "b", "c"]);
  });

  it("makes a text screen into a layout", () => {
    const layout = textScreenToLayout({ name: "n", type: "TEXT", config: { text: "hi", max_size: 12 }, duration: 20 });
    assert.deepEqual(layout, { name: "n", duration: 20, type: "LAYOUT", config: { elements: [{ type: "text", text: "hi", max_size: 12 }] } });
    const same = { type: "LAYOUT", config: { elements: [] } };
    assert.equal(textScreenToLayout(same), same);
  });

  it("gives every new element type something to start from", () => {
    for (const type of ["text", "image", "rect", "line"]) assert.equal(newElement(type).type, type);
    assert.throws(() => newElement("blob"));
  });

  it("hands out different colors", () => {
    const next = colorPicker(() => 0.25);
    const colors = new Set(Array.from({ length: 12 }, next));
    assert.equal(colors.size, 12);
  });

  it("warns about things the Pi will refuse", () => {
    assert.deepEqual(elementWarnings({ type: "text", text: "hi" }), []);
    assert.deepEqual(elementWarnings({ type: "text", text: "" }), []);
    assert.equal(elementWarnings({ type: "text" }).length, 1);
    assert.equal(elementWarnings({ type: "text", source: { url: "http://a/b" } }).length, 0);
    assert.equal(elementWarnings({ type: "text", source: { url: "" } }).length, 1);
    assert.equal(elementWarnings({ type: "image" }).length, 1);
    assert.equal(elementWarnings({ type: "image", asset: "a.pbm", pbm: "xx" }).length, 1);
    assert.equal(elementWarnings({ type: "image", source: { url: "https://h/x" } }).length, 0);
    const program = { screens: [{ name: "A", type: "LAYOUT", config: { elements: [{ type: "image" }] } }, { type: "TEXT", config: { text: "x" } }] };
    assert.deepEqual(programWarnings(program).map((w) => [w.screen, w.element]), [[0, 0]]);
  });
});

describe("field input", () => {
  const def = (kind, extra = {}) => ({ key: "k", kind, ...extra });

  it("turns typing into values, and empty into unset", () => {
    assert.equal(parseInput(def("int"), ""), undefined);
    assert.equal(parseInput(def("int"), "-4"), -4);
    assert.equal(parseInput(def("int"), "3.5"), 3.5);
    assert.equal(parseInput(def("int"), "abc"), "abc");            // kept so the Pi can say what is wrong
    assert.equal(parseInput(def("dim"), "FILL"), "fill");
    assert.equal(parseInput(def("dim"), " 40 "), 40);
    assert.equal(parseInput(def("size"), "fit"), "fit");
    assert.equal(parseInput(def("size"), "16"), 16);
    assert.equal(parseInput(def("bool"), "true"), true);
    assert.equal(parseInput(def("bool"), "false"), false);
    assert.equal(parseInput(def("bool"), ""), undefined);
    assert.equal(parseInput(def("enum"), ""), undefined);
    assert.equal(parseInput(def("enum"), "left"), "left");
    assert.equal(parseInput(def("string"), ""), undefined);
    assert.equal(parseInput(def("text"), ""), undefined);
    assert.equal(parseInput(def("text", { keepEmpty: true }), ""), "");
  });

  it("covers every element type, and the keys are unique within each", () => {
    for (const [type, spec] of Object.entries(FIELDS)) {
      const keys = [...spec.position, ...spec.content, ...spec.style].map((f) => f.key);
      assert.equal(new Set(keys).size, keys.length, type);
    }
  });
});

describe("log", () => {
  it("keeps lines, tells listeners, and caps its size", () => {
    const log = new LogStore(() => new Date("2026-01-01T12:34:56.789Z"));
    let changes = 0;
    log.onChange(() => changes++);
    log.add("hello");
    log.add("oops", "error");
    assert.equal(changes, 2);
    assert.equal(log.toText(), "[12:34:56.789] hello\n[12:34:56.789] error: oops");
    for (let i = 0; i < 1500; i++) log.add(`line ${i}`);
    assert.equal(log.lines.length, 1000);
    assert.equal(log.lines.at(-1).message, "line 1499");
    log.clear();
    assert.equal(log.lines.length, 0);
  });
});

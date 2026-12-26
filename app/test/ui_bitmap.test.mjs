import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Bitmap, decodePbm, drawLine, encodePbm } from "../js/ui/bitmap.js";
import { parsePbm } from "../js/ui/pbm.js";

const fromRows = (rows) => {
  const b = new Bitmap(rows[0].length, rows.length);
  rows.forEach((row, y) => [...row].forEach((c, x) => b.set(x, y, c === "#")));
  return b;
};
const toRows = (b) => Array.from({ length: b.height }, (_, y) => Array.from({ length: b.width }, (_, x) => (b.get(x, y) ? "#" : ".")).join(""));
const ascii = (text) => new TextEncoder().encode(text);

describe("PBM encode and decode", () => {
  it("round-trips, including widths that are not a multiple of 8", () => {
    for (const rows of [["#.#", ".#."], ["#.......#", ".#.....#.", "..#...#.."], ["#".repeat(16), ".".repeat(16)], ["#"]]) {
      const bitmap = fromRows(rows);
      const bytes = encodePbm(bitmap);
      assert.deepEqual(parsePbm(bytes), { format: "P4", width: bitmap.width, height: bitmap.height });
      assert.deepEqual(toRows(decodePbm(bytes)), rows);
    }
  });

  it("writes the P4 the driver reads: rows padded to whole bytes, most significant bit first", () => {
    const bytes = encodePbm(fromRows(["#.#", ".#."]));
    assert.equal(new TextDecoder().decode(bytes.slice(0, 7)), "P4\n3 2\n");
    assert.deepEqual([...bytes.slice(7)], [0b10100000, 0b01000000]);
  });

  it("reads P1, with or without spaces and with comments", () => {
    assert.deepEqual(toRows(decodePbm(ascii("P1\n# hand made\n3 2\n101\n0 1 0\n"))), ["#.#", ".#."]);
    assert.deepEqual(toRows(decodePbm(ascii("P1 3 2 1 0 1 0 1 0"))), ["#.#", ".#."]);
  });

  it("refuses damaged files with something to show the user", () => {
    for (const bad of ["", "P6\n1 1\n", "P4\n8 8\n\u0001", "P1\n2 2\n1 1 1\n", "P1\n2 1\n1 2\n", "P4\n0 3\n"]) {
      assert.throws(() => decodePbm(ascii(bad)), Error, JSON.stringify(bad));
    }
  });
});

describe("Bitmap", () => {
  it("ignores cells off the edge", () => {
    const b = new Bitmap(3, 2);
    b.set(-1, 0, 1); b.set(3, 0, 1); b.set(0, 2, 1);
    assert.deepEqual(toRows(b), ["...", "..."]);
    assert.equal(b.get(9, 9), 0);
  });

  it("resizes keeping the top-left, padding with white", () => {
    const b = fromRows(["##", "##"]);
    assert.deepEqual(toRows(b.resized(3, 3)), ["##.", "##.", "..."]);
    assert.deepEqual(toRows(b.resized(1, 1)), ["#"]);
    assert.deepEqual(toRows(b), ["##", "##"]);   // the original is untouched
  });

  it("inverts, clears, clones and compares", () => {
    const b = fromRows(["#.", ".#"]);
    const copy = b.clone();
    b.invert();
    assert.deepEqual(toRows(b), [".#", "#."]);
    assert.ok(!b.equals(copy));
    b.invert();
    assert.ok(b.equals(copy));
    b.clear();
    assert.deepEqual(toRows(b), ["..", ".."]);
  });
});

describe("drawLine", () => {
  it("draws without gaps in any direction", () => {
    const b = new Bitmap(6, 6);
    drawLine(b, 0, 0, 5, 5, 1);
    assert.deepEqual(toRows(b), ["#.....", ".#....", "..#...", "...#..", "....#.", ".....#"]);
    const flat = new Bitmap(6, 3);
    drawLine(flat, 5, 1, 0, 1, 1);
    assert.deepEqual(toRows(flat), ["......", "######", "......"]);
    const steep = new Bitmap(3, 6);
    drawLine(steep, 1, 5, 1, 0, 1);
    assert.equal(steep.data.reduce((a, v) => a + v, 0), 6);
  });

  it("draws one cell for a click, and erases with 0", () => {
    const b = fromRows(["###"]);
    assert.deepEqual(drawLine(b, 1, 0, 1, 0, 0), [[1, 0]]);
    assert.deepEqual(toRows(b), ["#.#"]);
  });

  it("clips at the edges and says which cells it set", () => {
    const b = new Bitmap(4, 1);
    const touched = drawLine(b, -3, 0, 6, 0, 1);
    assert.deepEqual(toRows(b), ["####"]);
    assert.equal(touched.length, 4);
  });
});

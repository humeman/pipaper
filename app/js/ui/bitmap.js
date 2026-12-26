// A 1-bit image you can draw on, and its conversion to and from PBM files. No DOM, so it is tested in Node.
// 1 is black, like PBM.

import { readHeader } from "./pbm.js";

/** The editor won't open anything bigger than this on a side (the display is 250 x 122). */
export const MAX_EDIT_SIZE = 512;

export class Bitmap {
  /** @param {Uint8Array} [data] width * height cells, row by row, 0 or 1 */
  constructor(width, height, data = new Uint8Array(width * height)) {
    this.width = width;
    this.height = height;
    this.data = data;
  }

  inside(x, y) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x, y) {
    return this.inside(x, y) ? this.data[y * this.width + x] : 0;
  }

  /** Out of range is ignored, so a stroke can run off the edge. */
  set(x, y, value) {
    if (this.inside(x, y)) this.data[y * this.width + x] = value ? 1 : 0;
  }

  clone() {
    return new Bitmap(this.width, this.height, this.data.slice());
  }

  clear() {
    this.data.fill(0);
  }

  invert() {
    for (let i = 0; i < this.data.length; i++) this.data[i] ^= 1;
  }

  /** A new bitmap of another size, keeping what overlaps at the top-left; anything new is white. */
  resized(width, height) {
    const out = new Bitmap(width, height);
    for (let y = 0; y < Math.min(height, this.height); y++) {
      for (let x = 0; x < Math.min(width, this.width); x++) out.data[y * width + x] = this.data[y * this.width + x];
    }
    return out;
  }

  equals(other) {
    return this.width === other.width && this.height === other.height && this.data.every((v, i) => v === other.data[i]);
  }
}

/**
 * Draw a straight line of cells (Bresenham), so a fast drag leaves no gaps.
 * @returns {Array<[number, number]>} the cells inside the bitmap that were set
 */
export function drawLine(bitmap, x0, y0, x1, y1, value) {
  const touched = [];
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  for (;;) {
    if (bitmap.inside(x, y)) {
      bitmap.set(x, y, value);
      touched.push([x, y]);
    }
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
  return touched;
}

/**
 * Read the pixels of a P1 or P4 file.
 * @throws {Error} with a message fit to show the user
 */
export function decodePbm(bytes) {
  const { format, width, height, offset } = readHeader(bytes);
  const bitmap = new Bitmap(width, height);

  if (format === "P4") {
    const rowBytes = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        bitmap.data[y * width + x] = (bytes[offset + y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
      }
    }
    return bitmap;
  }

  // P1: a '0' or '1' per pixel, with or without spaces between, and '#' comments
  let i = offset;
  for (let n = 0; n < width * height; n++) {
    for (;;) {
      if (i >= bytes.length) throw new Error("the PBM's pixel data is truncated");
      if (bytes[i] === 0x23) while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      else if (bytes[i] === 0x20 || (bytes[i] >= 0x09 && bytes[i] <= 0x0d)) i++;
      else break;
    }
    if (bytes[i] !== 0x30 && bytes[i] !== 0x31) throw new Error("the PBM's pixel data has something other than 0 and 1");
    bitmap.data[n] = bytes[i] - 0x30;
    i++;
  }
  return bitmap;
}

/** A binary (P4) PBM file. */
export function encodePbm(bitmap) {
  const { width, height } = bitmap;
  const header = new TextEncoder().encode(`P4\n${width} ${height}\n`);
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(header.length + rowBytes * height);
  out.set(header);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (bitmap.data[y * width + x]) out[header.length + y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

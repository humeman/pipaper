// Just enough PBM handling for the editor: read the size out of a file (to draw its box and to refuse
// things that aren't PBMs), and move bytes to and from base64, which is how images sit in the config.
// The Pi validates properly; this is a courtesy so mistakes show up before Send.

const MAX_DIMENSION = 4096;
const MAX_PIXELS = 1 << 20;

export function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text) {
  try {
    const binary = atob(text);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const isSpace = (b) => b === 0x20 || (b >= 0x09 && b <= 0x0d);

/**
 * Read a P1 or P4 header.
 * @param {Uint8Array} bytes the whole file
 * @returns {{ format: "P1" | "P4", width: number, height: number, offset: number }} offset: where the pixels start
 * @throws {Error} with a message fit to show the user
 */
export function readHeader(bytes) {
  const magic = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0);
  if ((magic !== "P1" && magic !== "P4") || !isSpace(bytes[2])) {
    throw new Error("not a PBM file (it should start with P1 or P4)");
  }

  let i = 2;
  const skip = () => {
    while (i < bytes.length) {
      if (bytes[i] === 0x23) while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;   // # comment
      else if (isSpace(bytes[i])) i++;
      else break;
    }
  };
  const int = () => {
    skip();
    const start = i;
    while (i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39) i++;
    if (i === start) throw new Error("the PBM header is damaged");
    return Number(String.fromCharCode(...bytes.subarray(start, i)));
  };

  const width = int();
  const height = int();
  if (!(width > 0 && height > 0) || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
    throw new Error(`the PBM is ${width}x${height}, which is out of range`);
  }
  if (!isSpace(bytes[i])) throw new Error("the PBM header is damaged");
  i++;

  if (magic === "P4" && bytes.length - i < Math.ceil(width / 8) * height) throw new Error("the PBM's pixel data is truncated");
  return { format: magic, width, height, offset: i };
}

/** Like readHeader, without the offset. */
export function parsePbm(bytes) {
  const { format, width, height } = readHeader(bytes);
  return { format, width, height };
}

/** Size of a base64 PBM, or null if it can't be read. */
export function pbmSizeOf(base64) {
  const bytes = typeof base64 === "string" ? fromBase64(base64) : null;
  if (!bytes) return null;
  try {
    const { width, height } = parsePbm(bytes);
    return { width, height };
  } catch {
    return null;
  }
}

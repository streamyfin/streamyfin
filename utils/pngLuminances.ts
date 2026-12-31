import { unzlibSync } from "fflate";
import { relativeLuminance } from "@/utils/remotePlayer/remoteTint";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TRUECOLOR = 2;
const TRUECOLOR_ALPHA = 6;

/** Below this alpha, 0 to 255, a pixel is the logo's edge or its shadow. */
const SOLID_ALPHA = 128;

const paeth = (left: number, up: number, corner: number) => {
  const estimate = left + up - corner;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toCorner = Math.abs(estimate - corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
};

/** What a row's filter took off each byte, to be added back. */
const predicted = (
  filter: number,
  left: number,
  up: number,
  corner: number,
): number => {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  if (filter === 4) return paeth(left, up, corner);
  return 0;
};

export interface LuminanceMap {
  /** Pixels in a row. */
  width: number;
  /** WCAG luminance, 0 to 1, row by row. Null where the image is see-through. */
  luminances: (number | null)[];
}

/**
 * How light every pixel of a PNG is, and where. Null for a PNG the server did
 * not write itself (a palette, 16 bits, interlaced) and for anything else.
 */
export const pngLuminanceMap = (file: Uint8Array): LuminanceMap | null => {
  if (SIGNATURE.some((byte, at) => file[at] !== byte)) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let channels = 0;
  for (let at = SIGNATURE.length; at + 12 <= file.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const data = at + 8;
    if (data + length > file.length) return null;
    if (type === "IHDR") {
      width = view.getUint32(data);
      height = view.getUint32(data + 4);
      const [depth, color, , , interlaced] = file.subarray(data + 8, data + 13);
      if (depth !== 8 || interlaced) return null;
      if (color === TRUECOLOR_ALPHA) channels = 4;
      else if (color === TRUECOLOR) channels = 3;
      else return null;
    } else if (type === "IDAT") {
      parts.push(file.subarray(data, data + length));
    } else if (type === "IEND") break;
    at = data + length + 4;
  }
  const stride = width * channels;
  if (!stride || !height || !parts.length) return null;

  const packed = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let end = 0;
  for (const part of parts) {
    packed.set(part, end);
    end += part.length;
  }
  const rows = unzlibSync(packed);
  if (rows.length < (stride + 1) * height) return null;

  const luminances: (number | null)[] = [];
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = rows[start];
    const row = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const hasLeft = x >= channels;
      row[x] =
        rows[start + 1 + x] +
        predicted(
          filter,
          hasLeft ? row[x - channels] : 0,
          above[x],
          hasLeft ? above[x - channels] : 0,
        );
    }
    for (let x = 0; x < stride; x += channels) {
      luminances.push(
        channels === 4 && row[x + 3] < SOLID_ALPHA
          ? null
          : relativeLuminance([
              row[x] / 255,
              row[x + 1] / 255,
              row[x + 2] / 255,
            ]),
      );
    }
    above = row;
  }
  return { width, luminances };
};

/**
 * WCAG luminance of every solid pixel of a PNG. The color library names an
 * image's main colors and no more, which can't tell a gold logo with a dark
 * outline from one that is all dark.
 */
export const pngLuminances = (file: Uint8Array): number[] | null =>
  pngLuminanceMap(file)?.luminances.filter((value) => value !== null) ?? null;

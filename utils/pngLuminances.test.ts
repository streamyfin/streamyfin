import { zlibSync } from "fflate";
import { pngLuminanceMap, pngLuminances } from "./pngLuminances";
import { luminanceOf } from "./remotePlayer/remoteTint";

const chunk = (type: string, data: Uint8Array | number[]) => {
  const out = new Uint8Array(data.length + 12);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  );
  out.set(data, 8);
  return out;
};

const png = (
  width: number,
  rows: number[][],
  { color = 6, depth = 8, interlaced = 0 } = {},
) => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, rows.length);
  header.set([depth, color, 0, 0, interlaced], 8);
  const packed = zlibSync(Uint8Array.from(rows.flat()));
  return Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk("IHDR", header),
    // Split, as a server may.
    ...chunk("IDAT", packed.subarray(0, 5)),
    ...chunk("IDAT", packed.subarray(5)),
    ...chunk("IEND", []),
  ]);
};

const RED = luminanceOf("#C80000");

describe("pngLuminances", () => {
  test("leaves out what is see-through", () => {
    const file = png(2, [[0, 200, 0, 0, 255, 255, 255, 255, 20]]);
    expect(pngLuminances(file)).toEqual([RED]);
  });

  test("keeps the place of what is see-through in the map", () => {
    const file = png(2, [[0, 200, 0, 0, 255, 255, 255, 255, 20]]);
    expect(pngLuminanceMap(file)).toEqual({
      width: 2,
      luminances: [RED, null],
    });
  });

  // Two red pixels a row, written the five ways a row can be.
  test("undoes every row filter", () => {
    const file = png(2, [
      [0, 200, 0, 0, 255, 200, 0, 0, 255],
      [1, 200, 0, 0, 255, 0, 0, 0, 0],
      [2, 0, 0, 0, 0, 0, 0, 0, 0],
      [3, 100, 0, 0, 128, 0, 0, 0, 0],
      [4, 0, 0, 0, 0, 0, 0, 0, 0],
    ]);
    expect(pngLuminances(file)).toEqual(Array(10).fill(RED));
  });

  test("reads one without transparency", () => {
    const file = png(1, [[0, 200, 0, 0]], { color: 2 });
    expect(pngLuminances(file)).toEqual([RED]);
  });

  test("gives up on a palette, an interlaced one, a cut one and no PNG", () => {
    const row = [[0, 200, 0, 0, 255]];
    expect(pngLuminances(png(1, row, { color: 3 }))).toBeNull();
    expect(pngLuminances(png(1, row, { interlaced: 1 }))).toBeNull();
    expect(pngLuminances(png(1, row).subarray(0, 48))).toBeNull();
    expect(pngLuminances(Uint8Array.from([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

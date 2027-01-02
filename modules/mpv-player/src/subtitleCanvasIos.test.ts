import { readFileSync } from "node:fs";
import { join } from "node:path";

const renderer = readFileSync(
  join(__dirname, "../ios/MPVLayerRenderer.swift"),
  "utf8",
);

// Since MPVKit 1.1.1-av2 an anamorphic picture has its real shape: a 720x480
// DVD flagged 16:9 is drawn 853x480, and w and h still say 720x480.
test("the text is laid out on the picture as drawn, not on its stored pixels", () => {
  const read = [...renderer.matchAll(/"video-out-params\/(\w+)"/g)];

  expect(read.map((match) => match[1])).toEqual(["dw", "dh"]);
});

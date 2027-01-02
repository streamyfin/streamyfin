import { readFileSync } from "node:fs";
import { join } from "node:path";

const renderer = readFileSync(
  join(__dirname, "../ios/MPVLayerRenderer.swift"),
  "utf8",
);
const showLastFrameCover =
  renderer
    .split("private func showLastFrameCover() {", 2)[1]
    ?.split("\n    }", 1)[0]
    .replace(/\/\/.*/g, "") ?? "";

// Without it Core Animation brings an HDR frame down to SDR, and the brightness
// jumps as the cover comes off the video.
test("the last frame cover is shown in the video layer's dynamic range", () => {
  expect(showLastFrameCover).toMatch(
    /if #available\(iOS 17\.0, \*\) \{\s*cover\.wantsExtendedDynamicRangeContent = displayLayer\.wantsExtendedDynamicRangeContent\s*\}/,
  );
});

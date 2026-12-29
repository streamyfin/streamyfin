import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PLAYER_PANEL_MARGIN,
  PLAYER_PANEL_RADIUS,
  PLAYER_PANEL_SLIDE_MS,
  PLAYER_PANEL_WIDTH,
} from "./PlayerPanel";

const swift = readFileSync(
  join(
    __dirname,
    "../modules/mpv-player/ios/NativePlayer/PlayerConstants.swift",
  ),
  "utf8",
);

// The page gives up what the native panel takes: nothing but this test keeps the two in step.
test.each([
  ["panelWidth", PLAYER_PANEL_WIDTH],
  ["panelMargin", PLAYER_PANEL_MARGIN],
  ["panelRadius", PLAYER_PANEL_RADIUS],
  ["panelSlideMs", PLAYER_PANEL_SLIDE_MS],
])("%s is the one of constants/PlayerPanel.ts", (name, value) => {
  const declared = swift.match(new RegExp(`let ${name}: Double = ([\\d.]+)`));
  expect(Number(declared?.[1])).toBe(value);
});

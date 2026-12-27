import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PLAY_ON_BEAT_MAX_MS,
  PLAY_ON_LOAD_TIMEOUT_MS,
  PLAY_ON_SEEK_HOLD_MS,
  PLAY_ON_SEEK_SETTLE_SECONDS,
} from "./PlayOn";

const MODULE = path.resolve(__dirname, "../modules/mpv-player");
const KOTLIN =
  "android/src/main/java/expo/modules/mpvplayer/nativeplayer/PlayerConstants.kt";
const SWIFT = "ios/Cast/PlayOnEngine.swift";

const declared = (file: string, pattern: RegExp): number => {
  const match = readFileSync(path.join(MODULE, file), "utf8").match(pattern);
  if (!match) throw new Error(`${file} declares no ${pattern}`);
  return Number(match[1].replaceAll("_", ""));
};

test("the native engines hold a sought position as the controller does", () => {
  expect([
    declared(KOTLIN, /PLAY_ON_SEEK_SETTLE_SEC = ([\d_.]+)/),
    declared(SWIFT, /seekSettleSec: Double = ([\d_.]+)/),
  ]).toEqual([PLAY_ON_SEEK_SETTLE_SECONDS, PLAY_ON_SEEK_SETTLE_SECONDS]);
  expect([
    declared(KOTLIN, /PLAY_ON_SEEK_HOLD_MS = ([\d_]+)L/),
    declared(SWIFT, /seekHoldMs: Double = ([\d_.]+)/),
  ]).toEqual([PLAY_ON_SEEK_HOLD_MS, PLAY_ON_SEEK_HOLD_MS]);
});

// Native gives up on its own past its bound, and would say that nothing started.
test("a play is answered before the native engines give up on it", () => {
  const bounds = [
    declared(KOTLIN, /PLAY_ON_LOAD_TIMEOUT_MS = ([\d_]+)L/),
    declared(SWIFT, /loadTimeoutMs: Double = ([\d_.]+)/),
  ];
  for (const bound of bounds)
    expect(PLAY_ON_LOAD_TIMEOUT_MS + PLAY_ON_BEAT_MAX_MS).toBeLessThan(bound);
});

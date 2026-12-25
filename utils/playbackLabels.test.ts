import type { TFunction } from "i18next";
import { Platform } from "react-native";
import MpvPlayerModule from "@/modules/mpv-player/src/MpvPlayerModule";
import { buildPlaybackLabels, sendPlaybackLabels } from "./playbackLabels";

jest.mock("@/modules/mpv-player/src/MpvPlayerModule", () => ({
  __esModule: true,
  default: { setPlaybackLabels: jest.fn() },
}));

const t = ((key: string, values?: { seconds: string }) =>
  values ? `${key} ${values.seconds}` : key) as unknown as TFunction;

const setOS = (OS: string) =>
  Object.defineProperty(Platform, "OS", { value: OS, configurable: true });

afterEach(() => setOS("ios"));

test("gives Android its texts, with the place of the seconds left open", () => {
  setOS("android");
  sendPlaybackLabels(t);

  expect(MpvPlayerModule.setPlaybackLabels).toHaveBeenCalledWith(
    expect.objectContaining({
      pause: "syncplay.pause",
      previousTrack: "music.previous_track",
      nextTrack: "music.next_track",
      skipBackSeconds: "audiobooks.skip_back_seconds %SECONDS%",
    }),
  );
  expect(Object.values(buildPlaybackLabels(t)).filter((text) => !text)).toEqual(
    [],
  );
});

test("sends iOS nothing, which has no such function", () => {
  setOS("ios");
  sendPlaybackLabels(t);
  expect(MpvPlayerModule.setPlaybackLabels).not.toHaveBeenCalled();
});

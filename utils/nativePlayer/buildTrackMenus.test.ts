import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client";
import type { Jellyfin12MediaStream } from "@/utils/jellyfin/trackLabel";
import { buildTrackMenus } from "./buildNativePlayerConfig";

// Settings pull in the auth provider and the router; no menu label reads them.

// Track resolution belongs to the config build, not to the menus, and loading
// it starts the logger (MMKV, and a Sentry timer that keeps Jest alive). So
// does the bitrate the stream is asked at.
jest.mock("./resolveTrackIndexes", () => ({}));
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => ({}));

const menus = (streams: Jellyfin12MediaStream[]) =>
  buildTrackMenus({
    mediaSource: { MediaStreams: streams } as MediaSourceInfo,
    audioIndex: 1,
    subtitleIndex: -1,
    offline: false,
    downloadedItem: null,
    offLabel: "None",
    originalLabel: "Original",
    qualityLabel: (bitrate: { key: string }) =>
      bitrate.key === "Auto" ? "Auto" : bitrate.key,
    bitrateValue: "max",
  });

describe("buildTrackMenus", () => {
  test("hands the native chrome an audio label with the original track marked", () => {
    // The native menus render the label as is, so the tag has to be in it.
    const { audio } = menus([
      { Type: "Audio", Index: 1, DisplayTitle: "English - AAC" },
      {
        Type: "Audio",
        Index: 2,
        DisplayTitle: "Japanese - AAC",
        IsOriginal: true,
      },
    ]);
    expect(audio.map((a) => a.label)).toEqual([
      "English - AAC",
      "Japanese - AAC - Original",
    ]);
  });

  test("does not repeat the tag a Jellyfin 12 DisplayTitle already carries", () => {
    const { audio } = menus([
      {
        Type: "Audio",
        Index: 1,
        DisplayTitle: "Japanese - AAC - Stereo - Original",
        LocalizedOriginal: "Original",
        IsOriginal: true,
      },
    ]);
    expect(audio[0].label).toBe("Japanese - AAC - Stereo - Original");
  });

  test("falls back to the resolved language name when DisplayTitle is empty", () => {
    // `??` used to keep an empty DisplayTitle, leaving a blank row.
    const { audio, subtitles } = menus([
      {
        Type: "Audio",
        Index: 1,
        DisplayTitle: "",
        Language: "jpn",
        LocalizedLanguage: "Japanese",
      },
      { Type: "Subtitle", Index: 2, Language: "swe" },
    ]);
    expect(audio[0].label).toBe("Japanese");
    expect(subtitles.map((s) => s.label)).toEqual(["None", "swe"]);
  });

  test("switches between the PGS files of a transcoded download with no reload", () => {
    // The download keeps its TranscodingUrl, so the native player sees a
    // transcode. PGS saved as .sup files are not in the pixels: picking one,
    // or "None" while one is on, must not ask the server for a new stream.
    // A PGS track an older download burned in still needs one.
    const pgs = (Index: number, extra: Jellyfin12MediaStream = {}) => ({
      Type: "Subtitle" as const,
      Index,
      Codec: "PGSSUB",
      IsTextSubtitleStream: false,
      ...extra,
    });
    const build = (streams: Jellyfin12MediaStream[]) =>
      buildTrackMenus({
        mediaSource: {
          MediaStreams: streams,
          TranscodingUrl: "/videos/x/master.mp4",
        } as MediaSourceInfo,
        audioIndex: 1,
        subtitleIndex: 2,
        offline: true,
        downloadedItem: null,
        offLabel: "None",
        originalLabel: "Original",
        qualityLabel: () => "",
        bitrateValue: "max",
      }).subtitles.map((s) => [s.jellyfinIndex, s.requiresReload]);

    const file = (Index: number) =>
      pgs(Index, {
        DeliveryMethod: "External",
        DeliveryUrl: `file:///docs/show_subtitle_${Index}.sup`,
      });
    expect(build([file(2), file(3)])).toEqual([
      [-1, false],
      [2, false],
      [3, false],
    ]);
    expect(build([pgs(2, { DeliveryMethod: "Encode" }), file(3)])).toEqual([
      [-1, true],
      [2, true],
      [3, true],
    ]);
    // The picked file failed to download and keeps its server URL. It is
    // selected at start, so a reload flag here would make every switch away
    // from it ask the server for a new stream, offline.
    const failed = pgs(2, {
      DeliveryMethod: "External",
      DeliveryUrl: "/Videos/x/x/Subtitles/2/0/Stream.pgssub",
    });
    expect(build([failed, file(3)])).toEqual([
      [-1, false],
      [2, false],
      [3, false],
    ]);
  });

  // The spec mocked the table to nothing, so the quality menu was never
  // checked against the real one.
  test("offers Auto, then Max and every cap, the quality playing marked", () => {
    const quality = menus([]).quality ?? [];
    expect(quality.map((entry) => entry.label)).toEqual([
      "Auto",
      "Max",
      "8 Mb/s",
      "4 Mb/s",
      "2 Mb/s",
      "1 Mb/s",
      "500 Kb/s",
      "250 Kb/s",
    ]);
    expect(quality.filter((entry) => entry.selected)).toEqual([
      expect.objectContaining({ label: "Max", jellyfinIndex: -1 }),
    ]);
    expect(quality[0].jellyfinIndex).toBe(-2);
    expect(quality.every((entry) => entry.requiresReload)).toBe(true);
  });
});

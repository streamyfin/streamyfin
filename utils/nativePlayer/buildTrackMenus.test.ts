import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client";
import type { DownloadedItem } from "@/providers/Downloads/types";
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
    burnedInLabel: (subtitle: string) => `${subtitle} (burned in)`,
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

  test("shows the subtitle a transcoded download burned in as its only row, as the JS player does", () => {
    // The download keeps its transcode URL, so the stream reads as a
    // transcode; the menu listed "None" and every track instead, each a
    // reload of the same file.
    const { subtitles } = buildTrackMenus({
      mediaSource: {
        TranscodingUrl: "/Videos/item-1/stream.mp4",
        MediaStreams: [
          {
            Type: "Subtitle",
            Index: 3,
            IsTextSubtitleStream: false,
            DisplayTitle: "English - PGSSUB",
            DeliveryMethod: "Encode",
          },
          {
            Type: "Subtitle",
            Index: 4,
            IsTextSubtitleStream: true,
            DisplayTitle: "English - SUBRIP",
            DeliveryMethod: "External",
            DeliveryUrl: "file:///downloads/item-1.srt",
          },
        ],
      } as MediaSourceInfo,
      audioIndex: 1,
      subtitleIndex: 3,
      offline: true,
      downloadedItem: {
        userData: { isTranscoded: true, subtitleStreamIndex: 3 },
      } as DownloadedItem,
      offLabel: "None",
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => `${subtitle} (burned in)`,
      qualityLabel: (bitrate: { key: string }) => bitrate.key,
      bitrateValue: "max",
    });
    expect(subtitles).toEqual([
      {
        label: "English - PGSSUB (burned in)",
        jellyfinIndex: 3,
        selected: true,
        requiresReload: false,
      },
    ]);
  });

  test("lists only the subtitles a download holds", () => {
    // The server's .sup was not downloaded with the original file: the row
    // was listed, and picking it reopened the file with no subtitle.
    const { subtitles } = buildTrackMenus({
      mediaSource: {
        MediaStreams: [
          {
            Type: "Subtitle",
            Index: 2,
            IsExternal: true,
            IsTextSubtitleStream: false,
            DisplayTitle: "English - PGSSUB - External",
            DeliveryMethod: "Encode",
          },
          {
            Type: "Subtitle",
            Index: 6,
            IsTextSubtitleStream: true,
            DisplayTitle: "Chinese - SUBRIP",
            DeliveryMethod: "Embed",
          },
        ],
      } as MediaSourceInfo,
      audioIndex: 1,
      subtitleIndex: 6,
      offline: true,
      downloadedItem: {
        userData: { isTranscoded: false, subtitleStreamIndex: 6 },
      } as DownloadedItem,
      offLabel: "None",
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => `${subtitle} (burned in)`,
      qualityLabel: (bitrate: { key: string }) => bitrate.key,
      bitrateValue: "max",
    });
    expect(subtitles.map((s) => s.label)).toEqual(["None", "Chinese - SUBRIP"]);
  });
});

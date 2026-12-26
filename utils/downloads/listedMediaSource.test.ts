import type {
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import type { Settings } from "@/utils/atoms/settings";
import { getDefaultPlaySettings } from "@/utils/jellyfin/getDefaultPlaySettings";
import { listedMediaSource } from "./listedMediaSource";

const sub = (Index: number, extra: object): MediaStream => ({
  Type: "Subtitle",
  Index,
  Language: "fra",
  ...extra,
});
/** In the file, and the one a release flags as its default. */
const forced = sub(3, {
  DeliveryMethod: "Embed",
  IsForced: true,
  IsDefault: true,
});
/** A .sup next to the video on the server, which the download did not take. */
const fullOnTheServer = sub(2, { IsExternal: true, DeliveryMethod: "Encode" });
const fullInTheFile = sub(4, { DeliveryMethod: "Embed" });

const download = (
  subtitles: MediaStream[],
  {
    defaultSubtitle,
    ...userData
  }: Partial<DownloadedItem["userData"]> & { defaultSubtitle?: number } = {},
) => ({
  mediaSource: {
    Id: "source-1",
    DefaultSubtitleStreamIndex: defaultSubtitle,
    MediaStreams: [
      { Type: "Video", Index: 0 },
      { Type: "Audio", Index: 1, Language: "eng" },
      ...subtitles,
    ],
  } as MediaSourceInfo,
  userData: {
    audioStreamIndex: 1,
    subtitleStreamIndex: -1,
    isTranscoded: false,
    ...userData,
  },
});

/** The subtitle the app chooses for the download by itself. */
const chosen = (
  from: ReturnType<typeof download>,
  subtitleMode: "Always" | "Default" = "Always",
) =>
  getDefaultPlaySettings(
    { Id: "movie-1", Type: "Movie", MediaSources: [listedMediaSource(from)] },
    {
      subtitleMode,
      defaultSubtitleLanguage: { ThreeLetterISOLanguageName: "fra" },
    } as Settings,
  ).subtitleIndex;

describe("the subtitle chosen for a download", () => {
  test("is the full one it holds, not the forced default", () => {
    expect(chosen(download([fullOnTheServer, forced, fullInTheFile]))).toBe(4);
  });

  test("is the forced one when the full one is not on the device", () => {
    expect(chosen(download([fullOnTheServer, forced]))).toBe(3);
  });

  // Nothing takes a burned-in subtitle off the picture: another one would show over it.
  test("is the one burned into it, whatever else it has", () => {
    const burned = sub(3, {
      DeliveryMethod: "Encode",
      IsTextSubtitleStream: false,
      IsForced: true,
    });
    const file = sub(4, {
      DeliveryMethod: "External",
      DeliveryUrl: "file:///downloads/movie-1.fra.srt",
    });
    expect(
      chosen(
        download([burned, file], {
          isTranscoded: true,
          subtitleStreamIndex: 3,
        }),
      ),
    ).toBe(3);
  });

  test("is none when the server's default is not on the device", () => {
    expect(
      chosen(download([fullOnTheServer], { defaultSubtitle: 2 }), "Default"),
    ).toBe(-1);
  });
});

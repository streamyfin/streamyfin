import type { MediaStream } from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { adjacentDownloadTracks } from "./adjacentDownloadTracks";

const STREAMS: MediaStream[] = [
  { Type: "Audio", Index: 1, Language: "eng" },
  { Type: "Audio", Index: 2, Language: "ger" },
  { Type: "Subtitle", Index: 3, Language: "swe" },
];
const mediaSource = { Id: "source-1", MediaStreams: STREAMS };

/** Made in German with Swedish subtitles, unless told otherwise. */
const download = (
  userData: Partial<DownloadedItem["userData"]> = {},
): DownloadedItem =>
  ({
    mediaSource,
    userData: {
      audioStreamIndex: 2,
      subtitleStreamIndex: 3,
      isTranscoded: false,
      ...userData,
    },
  }) as DownloadedItem;

/** What the next episode resolves to when it knows nothing of the download. */
const defaults = {
  audioIndex: 1,
  subtitleIndex: SUBTITLES_OFF,
  mediaSource,
  carried: { audio: false, subtitle: false },
};

test("goes on in the languages the download was made in", () => {
  expect(adjacentDownloadTracks(download(), defaults)).toEqual({
    audioIndex: 2,
    subtitleIndex: 3,
  });
});

test("keeps what carries over from the episode before it", () => {
  expect(
    adjacentDownloadTracks(download(), {
      ...defaults,
      carried: { audio: true, subtitle: true },
    }),
  ).toEqual({ audioIndex: 1, subtitleIndex: SUBTITLES_OFF });
});

// The episode before it fell back to English; this file holds German alone.
test("names the one audio track of a transcoded file, whatever carries over", () => {
  expect(
    adjacentDownloadTracks(download({ isTranscoded: true }), {
      ...defaults,
      carried: { audio: true, subtitle: true },
    }).audioIndex,
  ).toBe(2);
});

test("leaves out a recorded subtitle whose file never arrived", () => {
  expect(
    adjacentDownloadTracks(download({ subtitleStreamIndex: 9 }), defaults)
      .subtitleIndex,
  ).toBe(SUBTITLES_OFF);
});

test("takes what was resolved online, and from a record too old to name any", () => {
  const { audioIndex, subtitleIndex } = defaults;
  expect(adjacentDownloadTracks(undefined, defaults)).toEqual({
    audioIndex,
    subtitleIndex,
  });
  expect(
    adjacentDownloadTracks(download({ isTranscoded: undefined }), defaults),
  ).toEqual({ audioIndex, subtitleIndex });
});

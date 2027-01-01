import type { MediaStream } from "@jellyfin/sdk/lib/generated-client/models";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { clearMmkv } from "@/test-utils/mmkv";
import { rememberSeriesTrack } from "@/utils/seriesTrackMemory";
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
    item: { Id: "episode-1", SeriesId: "series-1" },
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

describe("after an episode that lacks the languages picked", () => {
  const picked = download({
    pickedTracks: { audio: true, subtitle: true, at: Date.UTC(2026, 11, 29) },
  });
  beforeEach(() => clearMmkv());
  afterEach(() => jest.useRealTimers());
  /** English without subtitles, all it had, and what it resolves the next to. */
  const leaving = {
    download: download({ audioStreamIndex: 1, subtitleStreamIndex: -1 }),
    audioIndex: 1,
    subtitleIndex: SUBTITLES_OFF,
  };
  const carriedOver = {
    ...defaults,
    carried: { audio: true, subtitle: true },
  };

  test("goes back to them", () => {
    expect(adjacentDownloadTracks(picked, carriedOver, leaving)).toEqual({
      audioIndex: 2,
      subtitleIndex: 3,
    });
  });

  test("carries over the tracks the viewer changed to", () => {
    const changed = { ...leaving, download: picked };
    expect(adjacentDownloadTracks(picked, carriedOver, changed)).toEqual({
      audioIndex: 1,
      subtitleIndex: SUBTITLES_OFF,
    });
  });

  // What is on goes on: a download made meanwhile does not switch it.
  test("carries them over from the episode being left, a later download or not", () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 11, 28) });
    rememberSeriesTrack("series-1", { audioLang: "eng", subtitleLang: "off" });
    expect(
      adjacentDownloadTracks(picked, carriedOver, {
        ...leaving,
        download: download(),
      }),
    ).toEqual({ audioIndex: 1, subtitleIndex: SUBTITLES_OFF });
  });

  // CodeRabbit on #2958: English picked in one episode, carried through one
  // that has nothing else, came out German in the third.
  test.each([
    ["since the download keeps", Date.UTC(2026, 11, 30), 1, SUBTITLES_OFF],
    ["before the download does not keep", Date.UTC(2026, 11, 28), 2, 3],
  ])(
    "a choice made in the player %s its place",
    (_, at, audioIndex, subtitleIndex) => {
      jest.useFakeTimers({ now: at });
      rememberSeriesTrack("series-1", {
        audioLang: "eng",
        subtitleLang: "off",
      });
      expect(adjacentDownloadTracks(picked, carriedOver, leaving)).toEqual({
        audioIndex,
        subtitleIndex,
      });
    },
  );

  // CodeRabbit on #2958: the two shared one time, so turning subtitles off made
  // an old audio choice newer than the download.
  test("a choice of subtitles says nothing about the audio", () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 11, 28) });
    rememberSeriesTrack("series-1", { audioLang: "eng" });
    jest.setSystemTime(Date.UTC(2026, 11, 30));
    rememberSeriesTrack("series-1", { subtitleLang: "off" });
    expect(adjacentDownloadTracks(picked, carriedOver, leaving)).toEqual({
      audioIndex: 2,
      subtitleIndex: SUBTITLES_OFF,
    });
  });

  // One set of defaults can differ from the next: what plays carries over.
  test("carries over as ever when nothing was picked for the download", () => {
    expect(adjacentDownloadTracks(download(), carriedOver, leaving)).toEqual({
      audioIndex: 1,
      subtitleIndex: SUBTITLES_OFF,
    });
  });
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

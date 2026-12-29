import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { carryTracksToVersion } from "./tracksOnVersion";

const stream = (
  Type: "Audio" | "Subtitle",
  Index: number,
  Language: string,
): MediaStream => ({ Type, Index, Language, DisplayTitle: Language });

const A: MediaSourceInfo = {
  Id: "a",
  DefaultAudioStreamIndex: 1,
  MediaStreams: [
    stream("Audio", 1, "eng"),
    stream("Audio", 2, "ger"),
    stream("Subtitle", 3, "swe"),
  ],
};
const B: MediaSourceInfo = {
  Id: "b",
  DefaultAudioStreamIndex: 4,
  DefaultSubtitleStreamIndex: 6,
  MediaStreams: [
    stream("Audio", 4, "eng"),
    stream("Audio", 5, "ger"),
    stream("Subtitle", 6, "eng"),
    stream("Subtitle", 7, "swe"),
  ],
};
const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Type: "Movie",
  MediaSources: [A, B],
};
const carry = (audioIndex: number, subtitleIndex: number, to = B) =>
  carryTracksToVersion(MOVIE, to, {} as never, {
    mediaSource: A,
    audioIndex,
    subtitleIndex,
  });

describe("carryTracksToVersion", () => {
  test("what was picked is found again under the version's own indexes", () => {
    expect(carry(2, 3)).toEqual({ audioIndex: 5, subtitleIndex: 7 });
  });

  test("without a pick the version plays its own defaults", () => {
    expect(carry(1, SUBTITLES_OFF)).toEqual({
      audioIndex: 4,
      subtitleIndex: 6,
    });
  });

  test("a version without the track plays its default", () => {
    const only: MediaSourceInfo = {
      Id: "c",
      DefaultAudioStreamIndex: 8,
      MediaStreams: [stream("Audio", 8, "fre")],
    };
    expect(carry(2, 3, only)).toEqual({
      audioIndex: 8,
      subtitleIndex: SUBTITLES_OFF,
    });
  });
});

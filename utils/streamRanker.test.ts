import type {
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  AudioStreamRanker,
  StreamRanker,
  SubtitleStreamRanker,
} from "./streamRanker";

const video: MediaStream = { Type: "Video", Index: 0 };
const subtitle = (Index: number, Language: string): MediaStream => ({
  Type: "Subtitle",
  Index,
  Language,
  Codec: "subrip",
  DisplayTitle: `${Language} - SUBRIP`,
});
const audio = (
  Index: number,
  Language: string,
  Codec: string,
  DisplayTitle: string,
): MediaStream => ({ Type: "Audio", Index, Language, Codec, DisplayTitle });

const rank = (
  ranker: StreamRanker,
  prevIndex: number,
  prevSource: MediaSourceInfo,
  streams: MediaStream[],
) => {
  const result: { index?: number; matched: boolean } = { matched: false };
  const options: Record<string, unknown> = { matched: false };
  ranker.rankStream(prevIndex, prevSource, streams, options);
  result.matched = options.matched === true;
  result.index = (options.DefaultSubtitleStreamIndex ??
    options.DefaultAudioStreamIndex) as number | undefined;
  return result;
};

describe("StreamRanker", () => {
  // A library that keeps text subtitles only drops the image track and leaves
  // its Index unused, so a stream's Index is not its place in the list.
  const gapped: MediaSourceInfo = {
    MediaStreams: [
      video,
      audio(1, "eng", "aac", "English - AAC"),
      subtitle(3, "eng"),
      subtitle(4, "fre"),
    ],
  };
  const next = [
    video,
    audio(1, "eng", "aac", "English - AAC"),
    subtitle(2, "eng"),
    subtitle(3, "fre"),
  ];

  test("finds the previous track by its Index, not by its place in the list", () => {
    const ranker = new StreamRanker(new SubtitleStreamRanker());

    expect(rank(ranker, 3, gapped, next)).toEqual({ index: 2, matched: true });
    expect(rank(ranker, 4, gapped, next)).toEqual({ index: 3, matched: true });
  });
});

describe("SubtitleStreamRanker", () => {
  const sub = (Index: number, over: Partial<MediaStream>): MediaStream => ({
    Type: "Subtitle",
    Index,
    Language: "eng",
    Codec: "subrip",
    DisplayTitle: `Track ${Index}`,
    ...over,
  });
  const pick = (picked: MediaStream, ...streams: MediaStream[]) =>
    rank(
      new StreamRanker(new SubtitleStreamRanker()),
      picked.Index as number,
      { MediaStreams: [video, picked] },
      [video, ...streams],
    ).index;

  // Codec and position together weighed as much as the mode, so the forced
  // track, listed first, replaced the full one.
  test.each([["eng"], ["und"], [undefined]])(
    "keeps full subtitles over a forced track of the same codec and place (%s)",
    (Language) => {
      expect(
        pick(
          sub(3, { Language }),
          sub(7, { Language, IsForced: true }),
          sub(8, { Language, Codec: "ass" }),
        ),
      ).toBe(8);
    },
  );

  test("keeps the mode over the codec, the place and the title", () => {
    const DisplayTitle = "English";
    expect(
      pick(
        sub(3, { DisplayTitle }),
        sub(7, { DisplayTitle, IsHearingImpaired: true }),
        sub(8, { Codec: "ass" }),
      ),
    ).toBe(8);
  });

  test("keeps the mode when the files tag the language differently", () => {
    expect(
      pick(
        sub(3, {}),
        sub(7, { Language: "en", IsHearingImpaired: true }),
        sub(8, { Language: "en", Codec: "ass" }),
      ),
    ).toBe(8);
  });

  test("takes hearing impaired subtitles over forced ones without a full track", () => {
    expect(
      pick(
        sub(3, {}),
        sub(7, { IsForced: true }),
        sub(8, { IsHearingImpaired: true, Codec: "ass" }),
      ),
    ).toBe(8);
  });

  test("takes the other mode when the language has no other track", () => {
    expect(
      pick(
        sub(3, {}),
        sub(7, { Language: "fre" }),
        sub(8, { IsForced: true, Codec: "ass" }),
      ),
    ).toBe(8);
  });

  test("does not let the mode bring in a language the pick did not have", () => {
    expect(
      pick(
        sub(3, { Language: undefined }),
        sub(7, { Language: undefined, IsHearingImpaired: true }),
        sub(8, { Language: "fre", Codec: "ass" }),
      ),
    ).toBe(7);
  });
});

describe("AudioStreamRanker", () => {
  const encode: MediaSourceInfo = {
    MediaStreams: [
      video,
      audio(1, "eng", "aac", "English - AAC - Stereo"),
      audio(2, "fre", "aac", "French - AAC - Stereo"),
    ],
  };

  // A remux of the same film: other codec, other title, French first. The
  // language alone scored 2, under the threshold of 3, so the pick was lost.
  test("keeps the language on a track encoded differently", () => {
    const remux = [
      video,
      audio(1, "fre", "truehd", "French - TRUEHD - 7.1"),
      audio(2, "eng", "truehd", "English - TRUEHD - 7.1"),
    ];

    expect(
      rank(new StreamRanker(new AudioStreamRanker()), 2, encode, remux),
    ).toEqual({ index: 1, matched: true });
  });

  test("does not take another language for the one picked", () => {
    const englishAndGerman = [
      video,
      audio(1, "eng", "aac", "English - AAC - Stereo"),
      audio(2, "ger", "aac", "German - AAC - Stereo"),
    ];

    expect(
      rank(
        new StreamRanker(new AudioStreamRanker()),
        2,
        encode,
        englishAndGerman,
      ).matched,
    ).toBe(false);
  });

  // Codec, title and place together outweighed the language.
  test("keeps the language over a track that looks the same otherwise", () => {
    const german: MediaSourceInfo = {
      MediaStreams: [video, audio(2, "ger", "aac", "Stereo")],
    };
    const both = [
      video,
      audio(1, "eng", "aac", "Stereo"),
      audio(2, "ger", "flac", "Deutsch"),
    ];

    expect(
      rank(new StreamRanker(new AudioStreamRanker()), 2, german, both),
    ).toEqual({ index: 2, matched: true });
  });

  // The same language, tagged "swe" in one file and "sv" in the other.
  test("keeps the language on a track tagged with its other code", () => {
    const swedish: MediaSourceInfo = {
      MediaStreams: [video, audio(2, "swe", "aac", "Swedish - AAC")],
    };
    const other = [
      video,
      audio(1, "eng", "truehd", "English - TRUEHD"),
      audio(2, "sv", "truehd", "Svenska - TRUEHD"),
    ];

    expect(
      rank(new StreamRanker(new AudioStreamRanker()), 2, swedish, other),
    ).toEqual({ index: 2, matched: true });
  });

  test("prefers the same variant of the language to a bare tag", () => {
    const brazilian: MediaSourceInfo = {
      MediaStreams: [video, audio(1, "pt-BR", "aac", "Brazilian - AAC")],
    };
    const both = [
      video,
      audio(1, "por", "aac", "Portuguese - AAC"),
      audio(2, "pt-BR", "truehd", "Brazilian - TRUEHD"),
    ];

    expect(
      rank(new StreamRanker(new AudioStreamRanker()), 1, brazilian, both),
    ).toEqual({ index: 2, matched: true });
  });
});

describe("SubtitleStreamRanker", () => {
  test("keeps a forced track forced when its language has another code", () => {
    const forced = { ...subtitle(1, "swe"), IsForced: true };
    const other = [
      video,
      { ...subtitle(1, "sv"), DisplayTitle: "Svenska" },
      { ...subtitle(2, "sv"), DisplayTitle: "Tvingad", IsForced: true },
    ];

    expect(
      rank(
        new StreamRanker(new SubtitleStreamRanker()),
        1,
        { MediaStreams: [video, forced] },
        other,
      ),
    ).toEqual({ index: 2, matched: true });
  });

  // Codec, title and place together outweighed being forced.
  test.each([
    ["forced", true, 1, 2],
    ["regular", false, 2, 1],
  ])(
    "keeps a %s track so when the other one looks closer",
    (_mode, IsForced, prevIndex, index) => {
      const swedish = (Index: number, Language: string, forced: boolean) => ({
        ...subtitle(Index, Language),
        IsForced: forced,
        DisplayTitle: forced === IsForced ? "Other title" : "Swedish",
      });
      const picked = {
        ...subtitle(prevIndex, "swe"),
        IsForced,
        DisplayTitle: "Swedish",
      };
      // Its place in the list is that of the other kind in the next file.
      const before =
        prevIndex === 1 ? [video, picked] : [video, subtitle(1, "eng"), picked];

      expect(
        rank(
          new StreamRanker(new SubtitleStreamRanker()),
          prevIndex,
          { MediaStreams: before },
          [video, swedish(1, "sv", false), swedish(2, "swe", true)],
        ),
      ).toEqual({ index, matched: true });
    },
  );
});

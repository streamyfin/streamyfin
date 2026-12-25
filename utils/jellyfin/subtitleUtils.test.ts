import type {
  MediaSourceInfo,
  MediaStream,
  SubtitleDeliveryMethod,
} from "@jellyfin/sdk/lib/generated-client";
import { PLAYER_AUDIO_INDEX_BASE } from "@/constants/Playback";
import {
  applyMpvSubtitleSelection,
  compareTracksForMenu,
  getExternalSubtitleUrl,
  getMpvAudioId,
  isExternalSubtitle,
  langEq,
  listedSubtitleIndex,
  type PlayerAudioTrack,
  type PlayerSubtitleTrack,
  pickAutoSubtitleTrack,
  playerAudioRowIndex,
  requiresStreamRestart,
  resolveAudioSwitch,
  resolveSubtitleTrack,
  sameSubtitleTrack,
  serverAudioIndex,
  sourceListingSubtitle,
  withPlayerAudioTracks,
} from "@/utils/jellyfin/subtitleUtils";

// String-enum values as typed literals — avoids a runtime SDK import (see subtitleUtils.ts).
const External = "External" as SubtitleDeliveryMethod;
const Embed = "Embed" as SubtitleDeliveryMethod;
const Encode = "Encode" as SubtitleDeliveryMethod;
const Hls = "Hls" as SubtitleDeliveryMethod;

// --- fixtures --------------------------------------------------------------

const sub = (o: Partial<MediaStream> & { Index: number }): MediaStream =>
  ({ Type: "Subtitle", ...o }) as MediaStream;

const ext = (Index: number, o: Partial<MediaStream> = {}): MediaStream =>
  sub({
    Index,
    DeliveryMethod: External,
    IsExternal: true,
    DeliveryUrl: `/sub/${Index}.srt`,
    ...o,
  });

const emb = (Index: number, o: Partial<MediaStream> = {}): MediaStream =>
  sub({ Index, DeliveryMethod: Embed, ...o });

const track = (o: PlayerSubtitleTrack): PlayerSubtitleTrack => o;

// Mirror direct-player.tsx online URL builder.
const urlBuilder =
  (base: string) =>
  (s: MediaStream): string | undefined =>
    s.DeliveryUrl ? `${base}${s.DeliveryUrl}` : undefined;

const resolve = (
  streams: MediaStream[],
  index: number | undefined,
  player: PlayerSubtitleTrack[],
  getExpectedExternalUrl = urlBuilder("http://srv"),
  isTranscoding = true,
) =>
  resolveSubtitleTrack({
    subtitleStreams: streams,
    jellyfinSubtitleIndex: index,
    playerTracks: player,
    getExpectedExternalUrl,
    isTranscoding,
  });

// --- tests -----------------------------------------------------------------

describe("isExternalSubtitle", () => {
  test("true for External delivery or the IsExternal flag, not a bare DeliveryUrl", () => {
    expect(isExternalSubtitle(ext(0))).toBe(true);
    expect(isExternalSubtitle(sub({ Index: 1, IsExternal: true }))).toBe(true);
    expect(isExternalSubtitle(emb(2))).toBe(false);
    // A DeliveryUrl alone (e.g. an Hls-delivered sub) is NOT a sub-added sidecar.
    expect(isExternalSubtitle(sub({ Index: 3, DeliveryUrl: "/x.srt" }))).toBe(
      false,
    );
  });

  test("a sidecar re-delivered by the server (Hls/Encode) is NOT external", () => {
    // IsExternal only wins while no device-specific delivery method is assigned;
    // once the server picks Hls (inside the stream) or Encode (burned), the
    // track is not a sub-added sidecar and must not use the external path.
    expect(
      isExternalSubtitle(
        sub({ Index: 0, IsExternal: true, DeliveryMethod: Hls }),
      ),
    ).toBe(false);
    expect(
      isExternalSubtitle(
        sub({ Index: 0, IsExternal: true, DeliveryMethod: Encode }),
      ),
    ).toBe(false);
  });
});

describe("resolveSubtitleTrack — disable / notFound", () => {
  test("index -1 or undefined disables", () => {
    expect(resolve([], -1, [])).toEqual({ kind: "disable" });
    expect(resolve([], undefined, [])).toEqual({ kind: "disable" });
  });

  test("index not present returns notFound", () => {
    expect(resolve([emb(0)], 99, [track({ id: 1 })])).toEqual({
      kind: "notFound",
    });
  });
});

describe("resolveSubtitleTrack — hidden embedded (#954)", () => {
  // Server hides embedded subs: MediaStreams lists only the 3 externals,
  // but mpv still demuxes the 3 embedded from the file → externals get ids 4,5,6.
  const streams = [
    ext(0, { Language: "por" }),
    ext(1, { Language: "eng" }),
    ext(2, { Language: "eng", Title: "SDH" }),
  ];
  const player = [
    track({ id: 1, external: false, language: "eng", title: "CC" }),
    track({ id: 2, external: false, language: "spa" }),
    track({ id: 3, external: false, language: "fre" }),
    track({ id: 4, external: true, externalFilename: "http://srv/sub/0.srt" }),
    track({ id: 5, external: true, externalFilename: "http://srv/sub/1.srt" }),
    track({ id: 6, external: true, externalFilename: "http://srv/sub/2.srt" }),
  ];

  test("each external maps to the right player id by filename (not 1,2,3)", () => {
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 4 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 5 });
    expect(resolve(streams, 2, player)).toEqual({ kind: "select", trackId: 6 });
  });

  test("falls back to external ordinal when filenames are unavailable", () => {
    const noNames = player.map((t) =>
      t.external ? { ...t, externalFilename: undefined } : t,
    );
    expect(resolve(streams, 1, noNames)).toEqual({
      kind: "select",
      trackId: 5,
    });
  });
});

describe("resolveSubtitleTrack — external/embed reversal (non-hidden)", () => {
  // Jellyfin lists externals first; mpv lists embedded first then externals.
  const streams = [
    ext(0, { Language: "eng" }),
    emb(1, { Language: "spa" }),
    emb(2, { Language: "fre" }),
  ];
  const player = [
    track({ id: 1, external: false, language: "spa" }),
    track({ id: 2, external: false, language: "fre" }),
    track({ id: 3, external: true, externalFilename: "http://srv/sub/0.srt" }),
  ];

  test("external resolves by filename, embedded by language", () => {
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 3 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 1 });
    expect(resolve(streams, 2, player)).toEqual({ kind: "select", trackId: 2 });
  });
});

describe("resolveSubtitleTrack — external without DeliveryUrl (#1763 CodeRabbit)", () => {
  // Middle external has no DeliveryUrl → never loaded into the player.
  const streams = [
    ext(0, { Language: "eng", DeliveryUrl: "/sub/a.srt" }),
    sub({ Index: 1, DeliveryMethod: External, IsExternal: true }),
    ext(2, { Language: "fre", DeliveryUrl: "/sub/c.srt" }),
  ];
  const player = [
    track({ id: 4, external: true, externalFilename: "http://srv/sub/a.srt" }),
    track({ id: 5, external: true, externalFilename: "http://srv/sub/c.srt" }),
  ];

  test("loaded externals still map correctly despite the gap", () => {
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 4 });
    expect(resolve(streams, 2, player)).toEqual({ kind: "select", trackId: 5 });
  });

  test("selecting the unloaded external returns notFound", () => {
    expect(resolve(streams, 1, player)).toEqual({ kind: "notFound" });
  });
});

describe("resolveSubtitleTrack — embedded matching", () => {
  test("unique language match wins even when player order differs (not positional)", () => {
    const streams = [emb(0, { Language: "eng" }), emb(1, { Language: "jpn" })];
    // Player lists them in the OPPOSITE order — a positional map would mis-pick.
    const player = [
      track({ id: 1, external: false, language: "jpn" }),
      track({ id: 2, external: false, language: "eng" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 }); // eng
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 1 }); // jpn
  });

  test("same-language tracks with no distinguishing title fall back to ordinal among matches", () => {
    const streams = [emb(0, { Language: "eng" }), emb(1, { Language: "eng" })];
    // Both eng, no title → identity can't disambiguate → ordinal among matches.
    const player = [
      track({ id: 5, external: false, language: "eng" }),
      track({ id: 6, external: false, language: "eng" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 5 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 6 });
  });

  test("falls back to embedded ordinal when no language/title info", () => {
    const streams = [emb(0), emb(1)];
    const player = [
      track({ id: 1, external: false }),
      track({ id: 2, external: false }),
    ];
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 2 });
  });
});

describe("compareTracksForMenu — jellyfin-web order", () => {
  test("externals sort after embedded despite lower Index", () => {
    const sorted = [
      ext(0, { Language: "eng" }),
      emb(7, { Language: "fra" }),
    ].sort(compareTracksForMenu);
    expect(sorted.map((s) => s.Index)).toEqual([7, 0]);
  });

  test("forced then default float to the top within a group", () => {
    const sorted = [
      emb(2, { Language: "eng" }),
      emb(1, { Language: "eng", IsDefault: true }),
      emb(0, { Language: "eng", IsForced: true }),
    ].sort(compareTracksForMenu);
    expect(sorted.map((s) => s.Index)).toEqual([0, 1, 2]);
  });

  test("full Okiku order: embedded first, externals last by Index", () => {
    const streams = [
      ext(0, { Language: "eng" }),
      ext(1, { Language: "eng" }),
      ext(2, { Language: "fra" }),
      ext(3, { Language: "fra" }),
      emb(7, { Language: "fra", Title: "French" }),
    ];
    expect([...streams].sort(compareTracksForMenu).map((s) => s.Index)).toEqual(
      [7, 0, 1, 2, 3],
    );
  });
});

describe("resolveSubtitleTrack — same-identity group ordinal (duplicate languages)", () => {
  // [jpn, eng, eng] with no titles: the eng group starts at embedded position 1,
  // so the group ordinal (not the global one) must drive the pick.
  const streams = [
    emb(0, { Language: "jpn" }),
    emb(1, { Language: "eng" }),
    emb(2, { Language: "eng" }),
  ];
  const playerTracks = [
    track({ id: 1, language: "jpn" }),
    track({ id: 2, language: "eng" }),
    track({ id: 3, language: "eng" }),
  ];

  test("first eng selects the first matching player track", () => {
    expect(resolve(streams, 1, playerTracks)).toEqual({
      kind: "select",
      trackId: 2,
    });
  });

  test("second eng selects the second matching player track", () => {
    expect(resolve(streams, 2, playerTracks)).toEqual({
      kind: "select",
      trackId: 3,
    });
  });
});

describe("resolveSubtitleTrack — server-burned (Encode) streams", () => {
  const burned = emb(2, {
    DeliveryMethod: Encode,
    IsTextSubtitleStream: false,
    Codec: "pgssub",
  });

  test("selecting a burned-in sub returns burnedIn (a stream refresh, not a track)", () => {
    expect(resolve([burned, emb(3)], 2, [track({ id: 1 })])).toEqual({
      kind: "burnedIn",
    });
  });

  test("while transcoding, burned-in streams do not shift the embedded ordinal", () => {
    // Player only demuxes the two untagged text subs; the burned PGS is pixels.
    const streams = [burned, emb(3), emb(4)];
    const playerTracks = [track({ id: 1 }), track({ id: 2 })];
    expect(resolve(streams, 3, playerTracks)).toEqual({
      kind: "select",
      trackId: 1,
    });
    expect(resolve([burned, emb(3)], 3, [track({ id: 1 })])).toEqual({
      kind: "select",
      trackId: 1,
    });
  });
  // Direct play hands the player the whole file: it demuxes the PGS the
  // profile marks Encode like any other track, so the PGS keeps its place.
  test("in direct play, a burned-in stream still in the file keeps its ordinal", () => {
    const forcedPgs = emb(2, {
      DeliveryMethod: Encode,
      IsTextSubtitleStream: false,
      Codec: "pgssub",
      Language: "eng",
    });
    const streams = [
      forcedPgs,
      emb(3, { Language: "eng" }),
      emb(4, { Language: "fre" }),
    ];
    const playerTracks = [
      track({ id: 1, language: "eng" }),
      track({ id: 2, language: "eng" }),
      track({ id: 3, language: "fre" }),
    ];
    const directPlay = (
      s: MediaStream[],
      i: number,
      t: PlayerSubtitleTrack[],
    ) => resolve(s, i, t, urlBuilder("http://srv"), false);
    expect(directPlay(streams, 3, playerTracks)).toEqual({
      kind: "select",
      trackId: 2,
    });
    const untagged = [burned, emb(3), emb(4)];
    const untaggedTracks = [
      track({ id: 1 }),
      track({ id: 2 }),
      track({ id: 3 }),
    ];
    expect(directPlay(untagged, 3, untaggedTracks)).toEqual({
      kind: "select",
      trackId: 2,
    });
    expect(directPlay(untagged, 4, untaggedTracks)).toEqual({
      kind: "select",
      trackId: 3,
    });
  });
  // A burned-in sidecar (.sup next to the video) is not in the file either.
  test("in direct play, a burned-in external sidecar does not shift the ordinal", () => {
    const supSidecar = sub({
      Index: 2,
      IsExternal: true,
      DeliveryMethod: Encode,
      IsTextSubtitleStream: false,
      Language: "eng",
    });
    const streams = [
      supSidecar,
      emb(3, { Language: "eng" }),
      emb(4, { Language: "eng" }),
    ];
    const playerTracks = [
      track({ id: 1, language: "eng" }),
      track({ id: 2, language: "eng" }),
    ];
    expect(
      resolve(streams, 3, playerTracks, urlBuilder("http://srv"), false),
    ).toEqual({
      kind: "select",
      trackId: 1,
    });
  });
});

// A library that hides embedded image subtitles drops them from MediaStreams,
// but the player still finds them in the file.
describe("resolveSubtitleTrack — image tracks the library hides", () => {
  const text = (Index: number) =>
    emb(Index, {
      Codec: "subrip",
      Language: "eng",
      IsTextSubtitleStream: true,
    });
  const image = (Index: number) =>
    emb(Index, { Language: "eng", IsTextSubtitleStream: false });

  test.each([
    ["ExoPlayer", "application/pgs", "application/x-subrip"],
    ["mpv", "hdmv_pgs_subtitle", "subrip"],
  ])("a text pick skips them (%s)", (_, pgs, srt) => {
    const playerTracks = [
      track({ id: 1, language: "eng", codec: pgs }),
      track({ id: 2, language: "eng", codec: srt }),
      track({ id: 3, language: "eng", codec: srt }),
    ];
    const pick = (index: number) =>
      resolve(
        [text(3), text(4)],
        index,
        playerTracks,
        urlBuilder("http://srv"),
        false,
      );
    expect(pick(3)).toEqual({ kind: "select", trackId: 2 });
    expect(pick(4)).toEqual({ kind: "select", trackId: 3 });
  });

  test("an image pick counts image tracks only", () => {
    const playerTracks = [
      track({ id: 1, language: "eng", codec: "subrip" }),
      track({ id: 2, language: "eng", codec: "hdmv_pgs_subtitle" }),
      track({ id: 3, language: "eng", codec: "dvd_subtitle" }),
    ];
    expect(
      resolve(
        [text(2), image(3), image(4)],
        4,
        playerTracks,
        urlBuilder("http://srv"),
        false,
      ),
    ).toEqual({ kind: "select", trackId: 3 });
  });

  test("one track without a codec keeps the plain order", () => {
    const playerTracks = [
      track({ id: 1, language: "eng", codec: "hdmv_pgs_subtitle" }),
      track({ id: 2, language: "eng" }),
    ];
    expect(
      resolve(
        [image(2), text(3)],
        3,
        playerTracks,
        urlBuilder("http://srv"),
        false,
      ),
    ).toEqual({ kind: "select", trackId: 2 });
  });
});

describe("resolveSubtitleTrack — a text track the source does not count as the file does", () => {
  // One Matroska file as ExoPlayer lists it, WebVTT or ASS first. ffmpeg has no
  // codec for S_TEXT/WEBVTT, so Jellyfin leaves it out of the source.
  test.each<[string, string, Partial<MediaStream> | null]>([
    [
      "WebVTT without a codec",
      "text/vtt",
      { IsTextSubtitleStream: false, DeliveryMethod: Encode },
    ],
    ["WebVTT of an unknown codec", "text/vtt", { Codec: "unknown" }],
    [
      "WebVTT fetched as a sidecar",
      "text/vtt",
      { Codec: "webvtt", DeliveryMethod: External },
    ],
    ["WebVTT left out", "text/vtt", null],
    ["ASS left out", "text/x-ssa", null],
  ])("%s does not shift the SubRip tracks", (_, firstCodec, first) => {
    const srt = (Index: number) =>
      emb(Index, { Codec: "subrip", Language: "eng" });
    const streams = [
      ...(first ? [emb(2, { Language: "eng", ...first })] : []),
      srt(3),
      srt(4),
    ];
    const playerTracks = [
      track({ id: 1, language: "en", codec: firstCodec }),
      track({ id: 2, language: "en", codec: "application/x-subrip" }),
      track({ id: 3, language: "en", codec: "application/x-subrip" }),
    ];
    const pick = (index: number) =>
      resolve(streams, index, playerTracks, urlBuilder("http://srv"), false);
    expect(pick(3)).toEqual({ kind: "select", trackId: 2 });
    expect(pick(4)).toEqual({ kind: "select", trackId: 3 });
  });

  test("a WebVTT of an unknown codec can still be picked", () => {
    const streams = [
      emb(2, { Codec: "unknown", Language: "eng" }),
      emb(3, { Codec: "subrip", Language: "eng" }),
    ];
    const playerTracks = [
      track({ id: 1, language: "en", codec: "text/vtt" }),
      track({ id: 2, language: "en", codec: "application/x-subrip" }),
    ];
    expect(resolve(streams, 2, playerTracks, undefined, false)).toEqual({
      kind: "select",
      trackId: 1,
    });
  });

  // Closed captions are text the server lists nowhere, in a format of their own.
  test.each([
    ["ExoPlayer", "application/cea-608", "text/vtt", "application/x-subrip"],
    ["mpv", "eia_608", "webvtt", "subrip"],
  ])(
    "closed captions are not taken for a WebVTT of an unknown codec (%s)",
    (_, captions, vtt, srt) => {
      const playerTracks = [
        track({ id: 1, language: "en", codec: vtt }),
        track({ id: 2, language: "en", codec: srt }),
        track({ id: 3, codec: captions }),
      ];
      const pick = (Codec: string | undefined) =>
        resolve(
          [
            emb(2, { Codec, Language: "eng", IsTextSubtitleStream: true }),
            emb(3, { Codec: "subrip", Language: "eng" }),
          ],
          2,
          playerTracks,
          undefined,
          false,
        );
      expect(pick("unknown")).toEqual({ kind: "select", trackId: 1 });
      expect(pick(undefined)).toEqual({ kind: "select", trackId: 1 });
    },
  );

  test("a transcode's WebVTT renditions still match SubRip streams", () => {
    const streams = [3, 4].map((Index) =>
      emb(Index, { Codec: "subrip", Language: "eng", DeliveryMethod: Hls }),
    );
    const playerTracks = [
      track({ id: 1, codec: "application/cea-608" }),
      track({ id: 2, language: "en", codec: "text/vtt" }),
      track({ id: 3, language: "en", codec: "text/vtt" }),
    ];
    expect(resolve(streams, 4, playerTracks)).toEqual({
      kind: "select",
      trackId: 3,
    });
  });
});

describe("resolveSubtitleTrack — Hls-delivered sidecar goes through the embedded path", () => {
  test("resolves by identity against the player's in-stream track", () => {
    const hlsSidecar = sub({
      Index: 0,
      IsExternal: true,
      DeliveryMethod: Hls,
      DeliveryUrl: "/videos/x/subs/0.vtt",
      Language: "fre",
    });
    const r = resolve([hlsSidecar, emb(1, { Language: "eng" })], 0, [
      track({ id: 1, language: "fre" }),
      track({ id: 2, language: "eng" }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 1 });
  });

  // HLS renditions can appear as external tracks without a DeliveryUrl.
  const hls = (Language: string, Title?: string) =>
    sub({ Index: 3, IsExternal: true, DeliveryMethod: Hls, Language, Title });

  test("matches the rendition by language when the engine lists it as external", () => {
    const r = resolve([hls("eng")], 3, [
      track({ id: 1, external: false, language: "spa" }),
      track({
        id: 2,
        external: true,
        externalFilename: "http://srv/videos/x/subs.m3u8",
        language: "eng",
      }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 2 });
  });

  test("ignores a language match belonging to a separate commentary file", () => {
    const commentary = ext(4, { Language: "eng", Title: "Commentary" });
    const r = resolve([hls("eng", "Full"), commentary], 3, [
      track({ id: 1, external: false }),
      track({
        id: 2,
        external: true,
        externalFilename: "http://srv/sub/4.srt",
        language: "eng",
      }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 1 });
  });

  test("ambiguous language falls through to the embedded ordinal", () => {
    const r = resolve([hls("eng")], 3, [
      track({ id: 1, external: false, language: "eng" }),
      track({ id: 2, external: true, language: "eng" }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 1 });
  });

  test("keeps a title-only embedded match when an untitled external track matches the language", () => {
    const r = resolve([hls("eng", "Full")], 3, [
      track({ id: 1, external: false, title: "Full" }),
      track({ id: 2, external: true, language: "eng" }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 1 });
  });

  // A closer language tag must not beat a title that matches: the target is
  // the full pt-BR caption, not the forced one.
  test("a conflicting title is not selected by a closer language tag", () => {
    const r = resolve([hls("pt-BR", "Full")], 3, [
      track({ id: 1, external: false, language: "por", title: "Full" }),
      track({ id: 2, external: false, language: "pt-BR", title: "Forced" }),
    ]);
    expect(r).toEqual({ kind: "select", trackId: 1 });
  });
});

describe("applyMpvSubtitleSelection — direct play", () => {
  test("selects the text track behind a burned-in PGS the player demuxed", async () => {
    let selected: number | undefined;
    await applyMpvSubtitleSelection(
      {
        getSubtitleTracks: async () => [
          { id: 1, lang: "eng" },
          { id: 2, lang: "eng" },
        ],
        setSubtitleTrack: (id: number) => {
          selected = id;
        },
        disableSubtitles: () => {},
      },
      {
        subtitleStreams: [
          emb(2, {
            DeliveryMethod: Encode,
            IsTextSubtitleStream: false,
            Language: "eng",
          }),
          emb(3, { Language: "eng" }),
        ],
        jellyfinSubtitleIndex: 3,
        isTranscoding: false,
      },
    );
    expect(selected).toBe(2);
  });
});

describe("applyMpvSubtitleSelection — short-circuits", () => {
  test("disable (-1) never reads the player track list", async () => {
    let enumerated = false;
    let disabled = false;
    const r = await applyMpvSubtitleSelection(
      {
        getSubtitleTracks: async () => {
          enumerated = true;
          return [];
        },
        setSubtitleTrack: () => {},
        disableSubtitles: () => {
          disabled = true;
        },
      },
      { subtitleStreams: [], jellyfinSubtitleIndex: -1, isTranscoding: false },
    );
    expect(r).toEqual({ kind: "disable" });
    expect(disabled).toBe(true);
    expect(enumerated).toBe(false);
  });

  test("burned-in target returns without touching the player", async () => {
    let enumerated = false;
    const r = await applyMpvSubtitleSelection(
      {
        getSubtitleTracks: async () => {
          enumerated = true;
          return [];
        },
        setSubtitleTrack: () => {},
        disableSubtitles: () => {},
      },
      {
        subtitleStreams: [
          emb(2, { DeliveryMethod: Encode, IsTextSubtitleStream: false }),
        ],
        jellyfinSubtitleIndex: 2,
        isTranscoding: false,
      },
    );
    expect(r).toEqual({ kind: "burnedIn" });
    expect(enumerated).toBe(false);
  });
});

describe("getExternalSubtitleUrl — server contract (MediaInfoHelper)", () => {
  test("server-relative DeliveryUrl gets the basePath prefix", () => {
    expect(
      getExternalSubtitleUrl(ext(0, { DeliveryUrl: "/sub/0.srt" }), {
        offline: false,
        basePath: "http://srv",
      }),
    ).toBe("http://srv/sub/0.srt");
  });

  test("IsExternalUrl means DeliveryUrl is already absolute — no prefix", () => {
    expect(
      getExternalSubtitleUrl(
        ext(0, {
          DeliveryUrl: "https://cdn.example/sub.srt",
          IsExternalUrl: true,
        }),
        { offline: false, basePath: "http://srv" },
      ),
    ).toBe("https://cdn.example/sub.srt");
  });

  test("offline returns the stored local path as-is", () => {
    expect(
      getExternalSubtitleUrl(ext(0, { DeliveryUrl: "file:///subs/0.srt" }), {
        offline: true,
        basePath: "http://srv",
      }),
    ).toBe("file:///subs/0.srt");
  });

  test("a local file:// DeliveryUrl is never prefixed with the basePath", () => {
    // The online prefetch rewrites DeliveryUrl onto a cache file while the
    // session stays online; re-deriving the load URL from it afterwards must
    // not concatenate server and path into a garbage host.
    expect(
      getExternalSubtitleUrl(
        ext(0, { DeliveryUrl: "file:///cache/subtitles/0.srt" }),
        { offline: false, basePath: "https://jf.example" },
      ),
    ).toBe("file:///cache/subtitles/0.srt");
  });

  test("no DeliveryUrl or no basePath online → undefined", () => {
    expect(
      getExternalSubtitleUrl(sub({ Index: 0, IsExternal: true }), {
        offline: false,
        basePath: "http://srv",
      }),
    ).toBeUndefined();
    expect(
      getExternalSubtitleUrl(ext(0), { offline: false, basePath: undefined }),
    ).toBeUndefined();
  });
});

describe("resolveSubtitleTrack — language tag variants (ISO 639-1 / 639-2 B-T / IETF)", () => {
  test("Jellyfin 639-2/B matches mpv 639-2/T and 639-1 tags", () => {
    // Server says "ger" (639-2/B); muxers can surface "deu" (/T) or "de" (639-1).
    const streams = [emb(0, { Language: "ger" }), emb(1, { Language: "fre" })];
    const playerT = [
      track({ id: 1, language: "deu" }),
      track({ id: 2, language: "fra" }),
    ];
    expect(resolve(streams, 0, playerT)).toEqual({
      kind: "select",
      trackId: 1,
    });
    expect(resolve(streams, 1, playerT)).toEqual({
      kind: "select",
      trackId: 2,
    });

    const player1 = [
      track({ id: 1, language: "de" }),
      track({ id: 2, language: "fr" }),
    ];
    expect(resolve(streams, 0, player1)).toEqual({
      kind: "select",
      trackId: 1,
    });
  });

  test("a regional IETF tag matches the bare code of its language", () => {
    const streams = [emb(0, { Language: "eng" }), emb(1, { Language: "spa" })];
    const player = [
      track({ id: 1, language: "en-US" }),
      track({ id: 2, language: "es-419" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 1 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 2 });
  });

  test("different languages still never match ('ger' vs 'gre')", () => {
    const streams = [emb(0, { Language: "ger" })];
    const player = [
      track({ id: 1, language: "gre" }),
      track({ id: 2, language: "ger" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
  });
});

describe("langEq — region and script variants", () => {
  // Regression: tags were cut down to their primary subtag before comparing, so
  // two variants of one language counted as the same language.
  test.each([
    ["pt-BR", "pt-PT"],
    ["zh-Hans", "zh-Hant"],
    ["zh-CN", "zh-TW"],
    ["zh-Hans", "zh-TW"],
    ["es-419", "es-ES"],
    ["sr-Latn", "sr-Cyrl"],
  ])("%s and %s are different", (a, b) => {
    expect(langEq(a, b)).toBe(false);
    expect(langEq(b, a)).toBe(false);
  });

  // A bare code says nothing about the variant, so it has to keep matching all
  // of them: the server reports the legacy 639-2 tag ("por") for a track mpv
  // reads as "pt-BR" from the same file's LanguageIETF element.
  test.each([
    ["pt-BR", "por"],
    ["en-US", "eng"],
    ["zh-Hant", "chi"],
    ["zh-Hans", "zho"],
    ["sr-Latn", "sr-RS"],
  ])("%s still matches %s, which leaves the variant open", (a, b) => {
    expect(langEq(a, b)).toBe(true);
    expect(langEq(b, a)).toBe(true);
  });

  test.each([
    ["PT-br", "pt-BR"],
    ["pt_BR", "pt-BR"],
    ["zh-Hans-CN", "zh-CN"],
    ["zh-TW", "zh-Hant"],
    ["zh-cmn-Hant", "zh-Hant"],
    ["en-US-x-sdh", "en-US"],
  ])("%s and %s are two spellings of one variant", (a, b) => {
    expect(langEq(a, b)).toBe(true);
  });

  test("a missing tag never matches", () => {
    expect(langEq("pt-BR", null)).toBe(false);
    expect(langEq(undefined, "pt-BR")).toBe(false);
    expect(langEq("", "")).toBe(false);
  });
});

describe("langEq — variant subtags", () => {
  // Regression: variant subtags were dropped while parsing, so two orthographies
  // or dialects of one language counted as the same track.
  test.each([
    ["de-1901", "de-1996"],
    ["el-monoton", "el-polyton"],
    ["sr-Latn-ekavsk", "sr-Latn-ijekavsk"],
    ["zh-Latn-pinyin", "zh-Latn-wadegile"],
    ["de-CH-1901", "de-CH-1996"],
  ])("%s and %s are different", (a, b) => {
    expect(langEq(a, b)).toBe(false);
    expect(langEq(b, a)).toBe(false);
  });

  // Same rule as script and region: a tag that names no variant leaves it open.
  // A tag naming fewer variants is the wider one, so it still covers the
  // narrower ("sl-rozaj" is Resian, "sl-rozaj-biske" one dialect of it).
  test.each([
    ["ca-valencia", "cat"],
    ["ca-valencia", "ca-ES"],
    ["de-CH-1901", "de-CH"],
    ["sl-rozaj", "sl-rozaj-biske"],
  ])("%s still matches %s, which leaves the variant open", (a, b) => {
    expect(langEq(a, b)).toBe(true);
    expect(langEq(b, a)).toBe(true);
  });

  test.each([
    ["CA-Valencia", "ca_valencia"],
    ["ca-ES-valencia", "ca-valencia"],
    ["de-1996-u-co-phonebk", "de-1996"],
    ["sl-rozaj-biske", "sl-biske-rozaj"],
  ])("%s and %s are two spellings of one variant", (a, b) => {
    expect(langEq(a, b)).toBe(true);
  });

  test("a private-use subtag is not read as a variant", () => {
    // "forced" and "commentary" have the shape of a variant, but after "x" they
    // are free text and say nothing about the language.
    expect(langEq("en-US-x-forced", "en-US-x-commentary")).toBe(true);
  });
});

describe("resolveSubtitleTrack — several variants of one language", () => {
  test("tells two orthographies of one language apart", () => {
    const streams = [emb(0, { Language: "de-1996" })];
    const player = [
      track({ id: 1, language: "de-1901" }),
      track({ id: 2, language: "de-1996" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
  });

  test("a track carrying the variant asked for beats one that names none", () => {
    const streams = [emb(0, { Language: "ca-valencia" })];
    const player = [
      track({ id: 1, language: "ca" }),
      track({ id: 2, language: "ca-valencia" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
  });

  test("picks the variant asked for when the player also carries one the server hides", () => {
    // The library hides the European track, so it is gone from MediaStreams but
    // still in the file. With both reduced to "pt" the group ordinal picked the
    // first Portuguese track in the container, which is the wrong one.
    const streams = [emb(0, { Language: "pt-BR" })];
    const player = [
      track({ id: 1, language: "pt-PT" }),
      track({ id: 2, language: "pt-BR" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
  });

  test("tells Simplified from Traditional Chinese whichever way they are spelled", () => {
    const streams = [
      emb(0, { Language: "zh-Hant" }),
      emb(1, { Language: "zh-Hans" }),
    ];
    const player = [
      track({ id: 1, language: "zh-CN" }),
      track({ id: 2, language: "zh-TW" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 1 });
  });

  test("a track tagged exactly like the stream beats one that only shares the language", () => {
    // "por" is compatible with both player tracks, "pt-BR" with both as well:
    // without preferring the exact tag this falls through to the ordinal, and
    // the player lists them the other way round.
    const streams = [
      emb(0, { Language: "pt-BR" }),
      emb(1, { Language: "por" }),
    ];
    const player = [
      track({ id: 1, language: "por" }),
      track({ id: 2, language: "pt-BR" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 2 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 1 });
  });

  test("duplicates of one variant keep their own ordinal, not the language's", () => {
    const streams = [
      emb(0, { Language: "por" }),
      emb(1, { Language: "pt-BR" }),
      emb(2, { Language: "pt-BR" }),
    ];
    const player = [
      track({ id: 1, language: "por" }),
      track({ id: 2, language: "pt-BR" }),
      track({ id: 3, language: "pt-BR" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 1 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 2 });
    expect(resolve(streams, 2, player)).toEqual({ kind: "select", trackId: 3 });
  });

  test("a server that only reports the bare code still resolves by position", () => {
    const streams = [emb(0, { Language: "por" }), emb(1, { Language: "por" })];
    const player = [
      track({ id: 1, language: "pt-PT" }),
      track({ id: 2, language: "pt-BR" }),
    ];
    expect(resolve(streams, 0, player)).toEqual({ kind: "select", trackId: 1 });
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 2 });
  });

  test("a variant the player reports for none of its tracks keeps the position among the bare ones", () => {
    // The stream that carries a variant competes for the same player tracks as
    // the bare ones, so it still counts towards their ordinal.
    const streams = [
      emb(0, { Language: "pt-BR" }),
      emb(1, { Language: "por" }),
      emb(2, { Language: "por" }),
    ];
    const player = [
      track({ id: 1, language: "por" }),
      track({ id: 2, language: "por" }),
      track({ id: 3, language: "por" }),
    ];
    expect(resolve(streams, 1, player)).toEqual({ kind: "select", trackId: 2 });
    expect(resolve(streams, 2, player)).toEqual({ kind: "select", trackId: 3 });
  });
});

describe("compareTracksForMenu — stable order across play methods (8 Mile live find)", () => {
  test("transcode re-delivery (SRT→External, PGS→Encode) must not reshuffle the menu", () => {
    // In-file order: srt(1) srt(2) pgs(3) pgs(4), plus a real sidecar ext(0).
    const directPlay = [
      ext(0, { Language: "eng" }),
      emb(1, { Language: "fre" }),
      emb(2, { Language: "eng" }),
      emb(3, { Language: "fre", IsTextSubtitleStream: false }),
      emb(4, { Language: "eng", IsTextSubtitleStream: false }),
    ];
    // Same file while transcoding: server re-delivers embedded text as External
    // (extracted) and burns image subs (Encode). IsExternal stays a FILE property.
    const transcoding = [
      ext(0, { Language: "eng" }),
      emb(1, { Language: "fre", DeliveryMethod: External, DeliveryUrl: "/x1" }),
      emb(2, { Language: "eng", DeliveryMethod: External, DeliveryUrl: "/x2" }),
      emb(3, {
        Language: "fre",
        IsTextSubtitleStream: false,
        DeliveryMethod: Encode,
      }),
      emb(4, {
        Language: "eng",
        IsTextSubtitleStream: false,
        DeliveryMethod: Encode,
      }),
    ];
    const order = (streams: MediaStream[]) =>
      [...streams].sort(compareTracksForMenu).map((s) => s.Index);
    expect(order(directPlay)).toEqual([1, 2, 3, 4, 0]);
    expect(order(transcoding)).toEqual(order(directPlay));
  });
});

// --- automatic selection while muted ---------------------------------------

describe("requiresStreamRestart", () => {
  test("burned-in subtitles always require a restart", () => {
    expect(
      requiresStreamRestart(sub({ Index: 0, DeliveryMethod: Encode }), {
        isTranscoding: false,
      }),
    ).toBe(true);
  });

  test("image-based subtitles require a restart only while transcoding", () => {
    const pgs = emb(0, { IsTextSubtitleStream: false });
    expect(requiresStreamRestart(pgs, { isTranscoding: true })).toBe(true);
    expect(requiresStreamRestart(pgs, { isTranscoding: false })).toBe(false);
  });

  test("text subtitles never require a restart", () => {
    expect(requiresStreamRestart(emb(0), { isTranscoding: true })).toBe(false);
  });

  // The native player's subtitle prefetch left it out of the session: only a
  // renegotiation, which reloads the stream, brings it back.
  test("a sidecar without a URL requires a restart", () => {
    const leftOut = sub({ Index: 3, DeliveryMethod: External });
    expect(requiresStreamRestart(leftOut, { isTranscoding: false })).toBe(true);
    expect(
      requiresStreamRestart(
        sub({
          Index: 3,
          DeliveryMethod: External,
          DeliveryUrl: "file:///cache/subtitles/a.srt",
        }),
        { isTranscoding: false },
      ),
    ).toBe(false);
  });
});

describe("pickAutoSubtitleTrack", () => {
  const base = { isTranscoding: false, allowStreamRestart: false };

  // Picking it would renegotiate the stream on a volume press.
  test("passes over a sidecar the subtitle prefetch left out", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        preferredLanguage: "eng",
        subtitleStreams: [
          sub({ Index: 2, Language: "eng", DeliveryMethod: External }),
          emb(3, { Language: "fre" }),
        ],
      }).index,
    ).toBe(3);
  });

  test("prefers the user's subtitle language over everything else", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "eng" }),
          emb(1, { Language: "fra" }),
        ],
        preferredLanguage: "fre",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("falls back to a track matching the audio language", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "spa" }),
          emb(1, { Language: "eng" }),
        ],
        preferredLanguage: "fra",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("falls back to the first non-forced track", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "spa", IsForced: true }),
          emb(1, { Language: "spa" }),
        ],
        preferredLanguage: "fra",
        audioLanguage: "jpn",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("never picks a forced track for a language match", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "fra", IsForced: true }),
          emb(1, { Language: "eng" }),
        ],
        preferredLanguage: "fre",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("uses a forced track when nothing else exists", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [emb(3, { Language: "spa", IsForced: true })],
        preferredLanguage: "fra",
        audioLanguage: "jpn",
      }),
    ).toMatchObject({ index: 3, reason: null });
  });

  test("reports none when the media has no subtitle stream", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [],
        preferredLanguage: "fra",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: null, reason: "none" });
  });

  test("reports restart-required when every track needs a re-process", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        isTranscoding: true,
        subtitleStreams: [emb(0, { IsTextSubtitleStream: false })],
        preferredLanguage: "eng",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: null, reason: "restart-required" });
  });

  test("accepts a restart-requiring track when the caller allows it", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        isTranscoding: true,
        allowStreamRestart: true,
        subtitleStreams: [emb(0, { IsTextSubtitleStream: false })],
        preferredLanguage: "eng",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 0, reason: null });
  });

  test("keeps image-based tracks eligible during direct play", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [emb(2, { IsTextSubtitleStream: false })],
        preferredLanguage: "eng",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 2, reason: null });
  });

  test("ignores non-subtitle streams handed in by mistake", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          { Index: 0, Type: "Audio", Language: "eng" } as MediaStream,
        ],
        preferredLanguage: "eng",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: null, reason: "none" });
  });

  test("picks the variant asked for, not the first track of that language", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "pt-PT" }),
          emb(1, { Language: "pt-BR" }),
        ],
        preferredLanguage: "pt-BR",
        audioLanguage: "eng",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("matches the variant of the audio that is playing", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "zh-Hans" }),
          emb(1, { Language: "zh-Hant" }),
        ],
        preferredLanguage: "fra",
        audioLanguage: "zh-TW",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("prefers the track tagged exactly as asked over one that only shares the language", () => {
    const subtitleStreams = [
      emb(0, { Language: "pt-BR" }),
      emb(1, { Language: "por" }),
    ];
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams,
        preferredLanguage: "por",
      }),
    ).toMatchObject({ index: 1, reason: null });
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [...subtitleStreams].reverse(),
        preferredLanguage: "pt-BR",
      }),
    ).toMatchObject({ index: 0, reason: null });
  });

  test("a bare preference still accepts a track that names a variant", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "eng" }),
          emb(1, { Language: "pt-BR" }),
        ],
        preferredLanguage: "por",
      }),
    ).toMatchObject({ index: 1, reason: null });
  });

  test("returns the identity of the picked track, not just its index", () => {
    expect(
      pickAutoSubtitleTrack({
        ...base,
        subtitleStreams: [
          emb(0, { Language: "eng" }),
          emb(1, { Language: "fra", IsForced: true }),
          emb(2, { Language: "fra" }),
        ],
        preferredLanguage: "fra",
        audioLanguage: "eng",
      }),
    ).toEqual({
      index: 2,
      track: { language: "fra", isForced: false },
      reason: null,
    });
  });
});

describe("sameSubtitleTrack", () => {
  test("another variant of the language is not the carried-over track", () => {
    expect(
      sameSubtitleTrack(
        { language: "pt-BR", isForced: false },
        { language: "pt-PT", isForced: false },
      ),
    ).toBe(false);
  });

  test("another orthography of the language is not the carried-over track", () => {
    expect(
      sameSubtitleTrack(
        { language: "sr-Latn-ekavsk", isForced: false },
        { language: "sr-Latn-ijekavsk", isForced: false },
      ),
    ).toBe(false);
  });

  test("the same variant is, however the tag is spelled", () => {
    expect(
      sameSubtitleTrack(
        { language: "pt-BR", isForced: false },
        { language: "pt-br", isForced: false },
      ),
    ).toBe(true);
  });
});

describe("getMpvAudioId", () => {
  // mpv numbers only the file's own audio tracks: the app never loads an
  // external audio file, which Jellyfin lists ahead of them. Counting it
  // made "2012" play its AC-3 track when TrueHD was selected.
  it("skips external audio streams mpv never loads", () => {
    const mediaSource = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Codec: "eac3", IsExternal: true },
        { Type: "Video", Index: 2, Codec: "hevc" },
        { Type: "Audio", Index: 3, Codec: "truehd" },
        { Type: "Audio", Index: 4, Codec: "ac3" },
      ] as MediaStream[],
    };
    expect(getMpvAudioId(mediaSource, 3, false)).toBe(1);
    expect(getMpvAudioId(mediaSource, 4, false)).toBe(2);
    expect(getMpvAudioId(mediaSource, 1, false)).toBeUndefined();
  });
});

describe("resolveAudioSwitch", () => {
  const streams = [
    { Type: "Audio", Index: 1, Codec: "eac3", IsExternal: true },
    { Type: "Video", Index: 2, Codec: "hevc" },
    { Type: "Audio", Index: 3, Codec: "truehd" },
    { Type: "Audio", Index: 4, Codec: "ac3" },
  ] as MediaStream[];

  it("switches mpv's own track for an embedded stream played directly", () => {
    expect(resolveAudioSwitch({ MediaStreams: streams }, 4)).toEqual({
      reload: false,
      mpvId: 2,
    });
  });

  // The direct stream is the file alone: the server has to mux the external
  // audio file in, as it does any track on a transcode.
  it("reloads the stream for an external stream or on a transcode", () => {
    expect(resolveAudioSwitch({ MediaStreams: streams }, 1)).toEqual({
      reload: true,
    });
    expect(
      resolveAudioSwitch(
        { MediaStreams: streams, TranscodingUrl: "/master.m3u8" },
        4,
      ),
    ).toEqual({ reload: true });
  });
});

// A forced original leaves out of its source what it cannot draw.
describe("a pick the source does not list", () => {
  const source = (Id: string, indexes: number[]): MediaSourceInfo => ({
    Id,
    MediaStreams: indexes.map((Index) => sub({ Index })),
  });
  const item = { MediaSources: [source("source-1", [2, 3])] };

  test("is off, unlike off and a sidecar, which have no stream to list", () => {
    const streams = source("source-1", [3]).MediaStreams;

    expect(listedSubtitleIndex(streams, 2)).toBe(-1);
    expect(listedSubtitleIndex(streams, 3)).toBe(3);
    expect(listedSubtitleIndex(streams, -1)).toBe(-1);
    expect(listedSubtitleIndex(streams, -100)).toBe(-100);
    // Nothing is known about the source: the pick is not called off.
    expect(listedSubtitleIndex(undefined, 2)).toBe(2);
  });

  test("is carried from the item's own version of the source", () => {
    const played = source("source-1", [3]);
    // A source the item does not have, a tuner's say, stays the one.
    const tuner = source("tuner-1", []);

    expect(sourceListingSubtitle(item, played, 2)).toBe(item.MediaSources[0]);
    expect(sourceListingSubtitle(item, played, 3)).toBe(played);
    expect(sourceListingSubtitle(item, played, undefined)).toBe(played);
    expect(sourceListingSubtitle(item, tuner, 2)).toBe(tuner);
  });
});

describe("withPlayerAudioTracks", () => {
  // A Jellyfin-compatible server that describes a remote file from its name
  // (AIOStreams serving a Real-Debrid link) lists one audio stream for a MULTi
  // release that carries three. The player reads the file and finds all three.
  const named = {
    MediaStreams: [
      { Type: "Video", Index: 0, Codec: "hevc" },
      { Type: "Audio", Index: 0, DisplayTitle: "French DDP 5.1" },
      { Type: "Subtitle", Index: 0, DisplayTitle: "French" },
    ] as MediaStream[],
  };
  const played = [
    {
      id: 1,
      title: "ENG VO : DDP 5.1",
      lang: "eng",
      codec: "eac3",
      channels: 6,
    },
    {
      id: 2,
      title: "FR VFF : DDP 5.1",
      lang: "fre",
      codec: "eac3",
      channels: 6,
    },
    {
      id: 3,
      title: "FR VFQ : DDP 5.1",
      lang: "fre",
      codec: "eac3",
      channels: 6,
    },
  ];

  // ExoPlayer reports an untagged track with an empty language tag.
  it("keeps the server's language for a track whose tag is empty", () => {
    const listed = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "fre", DisplayTitle: "French" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(listed, [
      { lang: "" },
      { lang: "eng" },
    ]);
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.map((s) => s.Language)).toEqual(["fre", "eng"]);
  });

  it("treats a blank language tag as no tag, for placement and labels", () => {
    const listed = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "fre", DisplayTitle: "French" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(listed, [
      { lang: "eng" },
      { lang: " " },
    ]);
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.map((s) => [s.Index, s.Language, s.DisplayTitle])).toEqual([
      [PLAYER_AUDIO_INDEX_BASE, "eng", "eng"],
      [1, "fre", "French"],
    ]);
  });

  it("lists every track the player found, in the player's order", () => {
    const merged = withPlayerAudioTracks(named, played);
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.map((s) => s.DisplayTitle)).toEqual([
      "ENG VO : DDP 5.1",
      "FR VFF : DDP 5.1",
      "FR VFQ : DDP 5.1",
    ]);
    expect(audio.map((s) => s.Language)).toEqual(["eng", "fre", "fre"]);
    // The listed stream keeps its index, so the session's current selection
    // still points at a row; the others get indexes no stream uses, and the
    // same ones once the server has gained a stream (a downloaded subtitle),
    // so a selection carried across a re-negotiation still names its track.
    expect(audio[0].Index).toBe(0);
    expect(new Set(audio.map((s) => s.Index)).size).toBe(3);
    const grown = {
      MediaStreams: [
        ...named.MediaStreams,
        { Type: "Subtitle", Index: 1001, DisplayTitle: "English" },
      ] as MediaStream[],
    };
    expect(
      withPlayerAudioTracks(grown, played)
        .MediaStreams?.filter((s) => s.Type === "Audio")
        .map((s) => s.Index),
    ).toEqual(audio.map((s) => s.Index));
    // Each row selects its own mpv track.
    expect(audio.map((s) => getMpvAudioId(merged, s.Index, false))).toEqual([
      1, 2, 3,
    ]);
    // Video and subtitles are untouched.
    expect(merged.MediaStreams?.filter((s) => s.Type !== "Audio")).toEqual(
      named.MediaStreams.filter((s) => s.Type !== "Audio"),
    );
  });

  // The server's one row says "French" because the file name does; the file
  // opens on English. A preference that picked that row should play French.
  it("keeps a listed stream's index on the player track of its language", () => {
    const tagged = {
      MediaStreams: [
        { Type: "Video", Index: 0 },
        { Type: "Audio", Index: 1, Language: "fre", DisplayTitle: "French" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(tagged, played);
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.map((s) => s.Language)).toEqual(["eng", "fre", "fre"]);
    expect(audio.map((s) => s.Index)).toEqual([
      PLAYER_AUDIO_INDEX_BASE,
      1,
      PLAYER_AUDIO_INDEX_BASE + 2,
    ]);
    expect(getMpvAudioId(merged, 1, false)).toBe(2);
  });

  it("keeps two listed streams of one language in position over an untagged first track", () => {
    const twice = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "eng" },
        { Type: "Audio", Index: 2, Language: "eng" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(twice, [
      {},
      { lang: "eng" },
      { lang: "fre" },
    ]);
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([1, 2, PLAYER_AUDIO_INDEX_BASE + 2]);
  });

  it("puts a listed regional variant on the track that names it, not the bare language", () => {
    const brazil = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "pt-BR" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(brazil, [
      { lang: "pt" },
      { lang: "pt-BR" },
    ]);
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([PLAYER_AUDIO_INDEX_BASE, 1]);
  });

  it("gives an exact regional match its track before a bare language at its own position", () => {
    const portuguese = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "pt" },
        { Type: "Audio", Index: 2, Language: "pt-BR" },
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(portuguese, [
      { lang: "pt-BR" },
      { lang: "eng" },
      { lang: "pt-PT" },
    ]);
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([2, PLAYER_AUDIO_INDEX_BASE + 1, 1]);
  });

  it("falls back to the language when a track has no title", () => {
    const merged = withPlayerAudioTracks(named, [{ lang: "eng" }, {}]);
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.DisplayTitle,
      ),
    ).toEqual(["eng", undefined]);
  });

  it("keeps the server's list when it already names every track", () => {
    expect(withPlayerAudioTracks(named, played.slice(0, 1))).toBe(named);
    expect(withPlayerAudioTracks(named, [])).toBe(named);
  });

  // A transcode carries only the track the server encoded: the player's single
  // track says nothing about the file.
  it("keeps the server's list on a transcode", () => {
    const transcoded = { ...named, TranscodingUrl: "/master.m3u8" };
    expect(withPlayerAudioTracks(transcoded, played)).toBe(transcoded);
  });

  it("keeps external audio streams out of the player's positions", () => {
    const withExternal = {
      MediaStreams: [
        { Type: "Audio", Index: 5, IsExternal: true },
        ...named.MediaStreams,
      ] as MediaStream[],
    };
    const merged = withPlayerAudioTracks(withExternal, played);
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.filter((s) => s.IsExternal).map((s) => s.Index)).toEqual([5]);
    expect(audio.filter((s) => !s.IsExternal)).toHaveLength(3);
    expect(getMpvAudioId(merged, 5, false)).toBeUndefined();
  });

  // A re-negotiated stream is asked for with the current audio index; one the
  // server never listed would make it pick a stream of its own.
  it("keeps a track only the player found out of what the server is asked for", () => {
    const merged = withPlayerAudioTracks(named, played);
    const [listed, ...playerOnly] =
      merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(serverAudioIndex(listed.Index)).toBe(listed.Index);
    expect(playerOnly).toHaveLength(2);
    for (const s of playerOnly) {
      expect(serverAudioIndex(s.Index)).toBeUndefined();
    }
    expect(serverAudioIndex(7)).toBe(7);
  });

  // The server lists English since the selection was made (it probed the
  // file meanwhile): the file's second track is English's listed row now.
  it("moves a track only the player found onto the row the server now lists it under", () => {
    const tracks = [{ lang: "fre" }, { lang: "eng" }, { lang: "ger" }];
    const merged = withPlayerAudioTracks(
      {
        MediaStreams: [
          { Type: "Audio", Index: 1, Language: "fre" },
          { Type: "Audio", Index: 2, Language: "eng" },
        ] as MediaStream[],
      },
      tracks,
    );
    expect(playerAudioRowIndex(merged, PLAYER_AUDIO_INDEX_BASE + 1, 3)).toBe(2);
    expect(playerAudioRowIndex(merged, PLAYER_AUDIO_INDEX_BASE + 2, 3)).toBe(
      PLAYER_AUDIO_INDEX_BASE + 2,
    );
    expect(playerAudioRowIndex(merged, 1, 3)).toBe(1);
    expect(playerAudioRowIndex(merged, PLAYER_AUDIO_INDEX_BASE + 5, 3)).toBe(
      PLAYER_AUDIO_INDEX_BASE + 5,
    );
    // A server that lists them all now leaves nothing to merge, in the file's
    // order.
    const probed = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "eng" },
        { Type: "Audio", Index: 3, Language: "ger" },
      ] as MediaStream[],
    };
    expect(withPlayerAudioTracks(probed, tracks)).toBe(probed);
    expect(playerAudioRowIndex(probed, PLAYER_AUDIO_INDEX_BASE + 1, 3)).toBe(2);
    // An external audio file is none of the file's tracks.
    const withExternal = withPlayerAudioTracks(
      {
        MediaStreams: [
          { Type: "Audio", Index: 5, IsExternal: true },
          { Type: "Audio", Index: 1, Language: "fre" },
          { Type: "Audio", Index: 2, Language: "eng" },
        ] as MediaStream[],
      },
      tracks,
    );
    expect(
      playerAudioRowIndex(withExternal, PLAYER_AUDIO_INDEX_BASE + 1, 3),
    ).toBe(2);
  });

  // The server's own list holds French and German for a file whose second
  // track is English: its second row says nothing of the file's second track.
  it("leaves a track only the player found alone on a list that misses some of the file's", () => {
    const listed = {
      MediaStreams: [
        { Type: "Audio", Index: 1, Language: "fre" },
        { Type: "Audio", Index: 2, Language: "ger" },
      ] as MediaStream[],
    };
    expect(playerAudioRowIndex(listed, PLAYER_AUDIO_INDEX_BASE + 1, 3)).toBe(
      PLAYER_AUDIO_INDEX_BASE + 1,
    );
    // The player's tracks are not known yet.
    expect(playerAudioRowIndex(listed, PLAYER_AUDIO_INDEX_BASE + 1, 0)).toBe(
      PLAYER_AUDIO_INDEX_BASE + 1,
    );
    expect(playerAudioRowIndex(undefined, PLAYER_AUDIO_INDEX_BASE + 1, 3)).toBe(
      PLAYER_AUDIO_INDEX_BASE + 1,
    );
  });

  // The stream's own position went to another stream by language: it moves
  // to the first free track rather than out of the list.
  it("moves a listed stream whose position another took to the first free track", () => {
    const merged = withPlayerAudioTracks(
      {
        MediaStreams: [
          { Type: "Audio", Index: 1 },
          { Type: "Audio", Index: 2, Language: "fre" },
        ] as MediaStream[],
      },
      [{ lang: "fre" }, { lang: "eng" }, { lang: "ger" }],
    );
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([2, 1, PLAYER_AUDIO_INDEX_BASE + 2]);
  });

  it("places a listed stream on the track of its language however loosely the tags agree", () => {
    const merged = withPlayerAudioTracks(
      { MediaStreams: [{ Type: "Audio", Index: 1, Language: "sr" }] },
      [{ lang: "eng" }, { lang: "sr-Latn-RS-ekavsk" }],
    );
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([PLAYER_AUDIO_INDEX_BASE, 1]);
  });

  // The untagged track is more likely the French one than a track that says
  // it is English.
  it("puts a listed stream no tag matches on an untagged track before one tagged otherwise", () => {
    const merged = withPlayerAudioTracks(
      { MediaStreams: [{ Type: "Audio", Index: 1, Language: "fre" }] },
      [{ lang: "eng" }, {}],
    );
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map((s) => [
        s.Index,
        s.Language,
      ]),
    ).toEqual([
      [PLAYER_AUDIO_INDEX_BASE, "eng"],
      [1, "fre"],
    ]);
  });

  it("keeps a listed stream no tag matches at its position when every free track names a language", () => {
    const merged = withPlayerAudioTracks(
      { MediaStreams: [{ Type: "Audio", Index: 1, Language: "fre" }] },
      [{ lang: "eng" }, { lang: "ger" }],
    );
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map(
        (s) => s.Index,
      ),
    ).toEqual([1, PLAYER_AUDIO_INDEX_BASE + 1]);
  });

  it("keeps the listed stream's language on a track the player only titled", () => {
    const merged = withPlayerAudioTracks(
      { MediaStreams: [{ Type: "Audio", Index: 1, Language: "fre" }] },
      [{ title: "Stereo" }, { lang: "eng" }],
    );
    expect(
      merged.MediaStreams?.filter((s) => s.Type === "Audio").map((s) => [
        s.Index,
        s.Language,
        s.DisplayTitle,
      ]),
    ).toEqual([
      [1, "fre", "Stereo"],
      [PLAYER_AUDIO_INDEX_BASE + 1, "eng", "eng"],
    ]);
  });

  // A default index that names no merged row (an external stream) leaves
  // the first track the default, as before the merge.
  it("marks the first track default when the default index names no merged row", () => {
    const merged = withPlayerAudioTracks(
      {
        DefaultAudioStreamIndex: 5,
        MediaStreams: [
          { Type: "Audio", Index: 5, IsExternal: true },
          { Type: "Audio", Index: 1 },
        ],
      },
      played,
    );
    expect(
      merged.MediaStreams?.filter((s) => s.IsDefault).map((s) => s.Index),
    ).toEqual([1]);
  });

  // With no list at all the merge still numbers every track from the base:
  // none of those is the server's.
  it("keeps a track only the player found out of what a server with no list is asked for", () => {
    const empty = { MediaStreams: [] as MediaStream[] };
    const audio =
      withPlayerAudioTracks(empty, played).MediaStreams?.filter(
        (s) => s.Type === "Audio",
      ) ?? [];
    expect(audio).toHaveLength(3);
    for (const s of audio) {
      expect(serverAudioIndex(s.Index)).toBeUndefined();
    }
  });

  // An untagged file says nothing about its tracks; the server's guess is
  // the only description of the track its stream was placed on.
  it("describes an untagged track with the listed stream placed on it", () => {
    const merged = withPlayerAudioTracks(
      {
        MediaStreams: [
          { Type: "Audio", Index: 1, Language: "fre", DisplayTitle: "French" },
        ] as MediaStream[],
      },
      [{}, {}],
    );
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.map((s) => [s.Index, s.Language, s.DisplayTitle])).toEqual([
      [1, "fre", "French"],
      [PLAYER_AUDIO_INDEX_BASE + 1, undefined, undefined],
    ]);
  });

  // The source keeps the server's DefaultAudioStreamIndex; the row marked
  // default has to be that one, wherever the merge placed it.
  it("marks as default the row the source's default index names", () => {
    const merged = withPlayerAudioTracks(
      {
        DefaultAudioStreamIndex: 1,
        MediaStreams: [
          { Type: "Audio", Index: 1, Language: "fre", IsDefault: true },
        ] as MediaStream[],
      },
      played,
    );
    const audio = merged.MediaStreams?.filter((s) => s.Type === "Audio") ?? [];
    expect(audio.filter((s) => s.IsDefault).map((s) => s.Index)).toEqual([1]);
  });

  // mpv drops an "und" tag, so the track of such a stream is the one at its
  // position; an untagged track elsewhere is often a commentary.
  it.each(["und", "mis", "mul", "zxx"])(
    "keeps a listed stream tagged %s at its own position",
    (Language) => {
      const merged = withPlayerAudioTracks(
        { MediaStreams: [{ Type: "Audio", Index: 1, Language }] },
        [{ lang: "fre" }, { title: "Commentary" }],
      );
      expect(
        merged.MediaStreams?.filter((s) => s.Type === "Audio").map((s) => [
          s.Index,
          s.Language,
        ]),
      ).toEqual([
        [1, "fre"],
        [PLAYER_AUDIO_INDEX_BASE + 1, undefined],
      ]);
    },
  );

  // The next episode's track is found by the server's own code for the
  // language, and mpv can read "fr" where the server says "fre".
  it("keeps the server's code for a track of the listed stream's language", () => {
    const merged = withPlayerAudioTracks(
      { MediaStreams: [{ Type: "Audio", Index: 1, Language: "fre" }] },
      [{ lang: "fr" }, { lang: "eng" }],
    );
    expect(merged.MediaStreams?.map((s) => s.Language)).toEqual(["fre", "eng"]);
  });

  const labels = (found: PlayerAudioTrack[]) =>
    withPlayerAudioTracks({ MediaStreams: [] }, found).MediaStreams?.map(
      (s) => s.DisplayTitle,
    );

  it("tells apart tracks that share a title, and leaves the others alone", () => {
    expect(
      labels([
        { title: "DTS 5.1", lang: "eng", codec: "dts", channels: 6 },
        { title: "DTS 5.1", lang: "fre", codec: "dts", channels: 6 },
        { title: "VFQ", lang: "fre", codec: "dts", channels: 6 },
      ]),
    ).toEqual([
      "DTS 5.1 - eng - 6 ch - Default",
      "DTS 5.1 - fre - 6 ch",
      "VFQ",
    ]);
  });

  it("names a track with no title and no language by its format", () => {
    expect(labels([{ lang: "eng" }, { codec: "eac3", channels: 6 }])).toEqual([
      "eng",
      "Dolby Digital+ - 6 ch",
    ]);
  });
});

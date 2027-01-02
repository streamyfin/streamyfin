import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { bodyContaining, makeApi } from "@/test-utils/jellyfinApi";
import { isExpectedError } from "@/utils/errors";
import type { PlayerType } from "../../profiles/native";
import { getSubtitleProfiles } from "../../profiles/subtitles";
import { getDownloadStreamUrl, getStreamUrl } from "./getStreamUrl";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

describe("getStreamUrl", () => {
  test("direct play URL carries the source container and the ApiKey", async () => {
    const api = makeApi();
    api.mock
      .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [{ Id: "media-1", Container: "mkv" }],
      });

    const result = await getStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const url = new URL(result!.url!);
    expect(url.searchParams.get("container")).toBe("mkv");
    expect(url.searchParams.get("ApiKey")).toBe("SECRET_TOKEN");
  });

  // The server embeds any text track it could convert as soon as one text format
  // is embedded, but a direct play converts nothing: ExoPlayer skips WebVTT and
  // plain text tracks of a Matroska file, and the pick finds no track.
  describe("text tracks ExoPlayer cannot read in the file", () => {
    const streamsFor = async (
      target: "exoplayer" | "mpv",
      source: Record<string, unknown> = {},
    ) => {
      const api = makeApi();
      const embedded = (Index: number, Codec: string) => ({
        Type: "Subtitle",
        Index,
        Codec,
        IsExternal: false,
        IsTextSubtitleStream: true,
        DeliveryMethod: "Embed",
      });
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, {
          MediaSources: [
            {
              Id: "media-1",
              Container: "mkv",
              MediaStreams: [
                { Type: "Video", Index: 0, Codec: "h264" },
                embedded(1, "subrip"),
                embedded(2, "webvtt"),
                embedded(3, "text"),
              ],
              ...source,
            },
          ],
        });
      const result = await getStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        startTimeTicks: 0,
        deviceProfile: { SubtitleProfiles: getSubtitleProfiles({ target }) },
        player: target,
      });
      return result!.mediaSource!.MediaStreams!.map((s) => [
        s.DeliveryMethod,
        s.DeliveryUrl,
      ]);
    };

    test("come as sidecars, SubRip stays in the file", async () => {
      const sidecar = (index: number) =>
        `/Videos/item-1/media-1/Subtitles/${index}/0/Stream.srt?ApiKey=SECRET_TOKEN`;
      expect(await streamsFor("exoplayer")).toEqual([
        [undefined, undefined],
        ["Embed", undefined],
        ["External", sidecar(2)],
        ["External", sidecar(3)],
      ]);
    });

    test("stay in the file for mpv, which reads them", async () => {
      expect((await streamsFor("mpv")).map(([method]) => method)).toEqual([
        undefined,
        "Embed",
        "Embed",
        "Embed",
      ]);
    });
  });

  // The server labels an MP4's text track with a file in its own format, and
  // answers 400 to it.
  describe("a transcode's MOV_TEXT subtitles", () => {
    const transcoded = {
      Id: "media-1",
      TranscodingUrl: "/videos/item-1/master.m3u8?ApiKey=SECRET_TOKEN",
      MediaStreams: [
        { Type: "Video", Index: 0, Codec: "hevc" },
        ...["mov_text", "subrip", "ass"].map((Codec, i) => ({
          Type: "Subtitle",
          Index: i + 1,
          Codec,
          DeliveryMethod: "External",
          DeliveryUrl: `/Videos/item-1/media-1/Subtitles/${i + 1}/0/Stream.${Codec}?ApiKey=SECRET_TOKEN`,
        })),
      ],
    };
    const negotiate = {
      play: (api: ReturnType<typeof makeApi>) =>
        getStreamUrl({
          api,
          item: { Id: "item-1", Type: "Movie" },
          userId: "user-1",
          startTimeTicks: 0,
          deviceProfile: {
            SubtitleProfiles: getSubtitleProfiles({ target: "mpv" }),
          },
          player: "mpv",
        }),
      download: (api: ReturnType<typeof makeApi>) =>
        getDownloadStreamUrl({
          api,
          item: { Id: "item-1", Type: "Movie" },
          userId: "user-1",
        }),
    };

    test.each(["play", "download"] as const)(
      "are asked for as SubRip to %s, the others as they are",
      async (use) => {
        const api = makeApi();
        api.mock
          .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
          .reply(200, { MediaSources: [transcoded] });

        const result = await negotiate[use](api);

        const file = (index: number, format: string) =>
          `/Videos/item-1/media-1/Subtitles/${index}/0/Stream.${format}?ApiKey=SECRET_TOKEN`;
        expect(
          result!.mediaSource!.MediaStreams!.map((s) => s.DeliveryUrl),
        ).toEqual([
          undefined,
          file(1, "srt"),
          file(2, "subrip"),
          file(3, "ass"),
        ]);
      },
    );

    // Only this server is known to write SubRip for the track.
    test.each(["play", "download"] as const)(
      "keep the address another server gave them to %s",
      async (use) => {
        const DeliveryUrl = "https://subs.example.com/1/Stream.mov_text";
        const api = makeApi();
        api.mock
          .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
          .reply(200, {
            MediaSources: [
              {
                ...transcoded,
                MediaStreams: [
                  {
                    Type: "Subtitle",
                    Index: 1,
                    Codec: "mov_text",
                    DeliveryMethod: "External",
                    IsExternalUrl: true,
                    DeliveryUrl,
                  },
                ],
              },
            ],
          });

        const result = await negotiate[use](api);

        expect(result!.mediaSource!.MediaStreams![0].DeliveryUrl).toBe(
          DeliveryUrl,
        );
      },
    );
  });

  // A release build's console goes to logcat, where a user copying their logs
  // into an issue would hand out the session's token with the stream URL.
  test("logs the stream URL without its ApiKey", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const api = makeApi();
    api.mock
      .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [{ Id: "media-1", Container: "mkv" }],
      });

    await getStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const logged = log.mock.calls.flat().join(" ");
    log.mockRestore();
    expect(logged).toContain("/Videos/item-1/stream");
    expect(logged).not.toContain("SECRET_TOKEN");
  });

  // An external stream's Path can carry the provider's credentials in its
  // userinfo or its path, where redactCredentials does not look.
  test("does not log a remote stream's URL", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const api = makeApi();
    const path =
      "http://iptv-user:iptv-pass@iptv.example.com/live/iptv-user/iptv-pass/42.ts";
    api.mock
      .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [
          { Id: "media-1", IsRemote: true, Protocol: "Http", Path: path },
        ],
      });

    const result = await getStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const logged = log.mock.calls.flat().join(" ");
    log.mockRestore();
    expect(result?.url).toBe(path);
    expect(logged).not.toContain("iptv-pass");
  });

  // #1693: Live TV loaded forever. Without the opened live stream's id,
  // Jellyfin answers the direct play request with a 400.
  test("live TV direct play URL carries the opened live stream", async () => {
    const api = makeApi();
    api.mock.onPost(/\/Items\/channel-1\/PlaybackInfo/).reply(200, {
      PlaySessionId: "session-1",
      MediaSources: [
        { Id: "native-1", Container: "ts", LiveStreamId: "live-1" },
      ],
    });

    const result = await getStreamUrl({
      api,
      item: { Id: "program-1", Type: "Program", ChannelId: "channel-1" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const url = new URL(result!.url!);
    expect(url.pathname).toBe("/Videos/channel-1/stream");
    expect(url.searchParams.get("liveStreamId")).toBe("live-1");
    expect(url.searchParams.get("playSessionId")).toBe("session-1");
  });

  // #1693 again, from the TV channel grid: it opens a channel itself, not one
  // of its programs, so its stream is opened by the general PlaybackInfo
  // request.
  test("a channel opened directly carries its opened live stream too", async () => {
    const api = makeApi();
    api.mock.onPost(/\/Items\/channel-1\/PlaybackInfo/).reply(200, {
      PlaySessionId: "session-1",
      MediaSources: [
        { Id: "native-1", Container: "ts", LiveStreamId: "live-1" },
      ],
    });

    const result = await getStreamUrl({
      api,
      item: { Id: "channel-1", Type: "TvChannel" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const url = new URL(result!.url!);
    expect(url.pathname).toBe("/Videos/channel-1/stream");
    expect(url.searchParams.get("liveStreamId")).toBe("live-1");
  });

  // The channel's own page names its static source, whose id is the channel's.
  // The server matches none of its tuner sources to it: NoCompatibleStream on
  // 10.11, 12 and 13, and the channel never played from the phone. A tuner
  // source it handed out is one it knows: a change of audio track or quality
  // asks for it again, and a remote Play may name it.
  test.each([
    ["from its page does not name its static source", "channel-1", undefined],
    ["with its tuner source names that source", "native-1", "native-1"],
  ])("a channel played %s", async (_, mediaSourceId, named) => {
    const api = makeApi();
    let asked: unknown;
    api.mock.onPost(/\/Items\/channel-1\/PlaybackInfo/).reply((config) => {
      asked = JSON.parse(config.data).MediaSourceId;
      return asked === "channel-1"
        ? [200, { ErrorCode: "NoCompatibleStream" }]
        : [
            200,
            {
              PlaySessionId: "session-1",
              MediaSources: [
                { Id: "native-1", Container: "ts", LiveStreamId: "live-1" },
              ],
            },
          ];
    });

    const result = await getStreamUrl({
      api,
      item: { Id: "channel-1", Type: "TvChannel" },
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
      mediaSourceId,
    });

    expect(asked).toBe(named);
    expect(new URL(result!.url!).searchParams.get("liveStreamId")).toBe(
      "live-1",
    );
  });

  // Track 0 is normally the video. A server that takes the request at its word
  // builds a stream with no sound, so an unknown track is left for it to choose.
  test.each([
    ["a movie", { Id: "item-1", Type: "Movie" as const }],
    ["a channel", { Id: "item-1", Type: "TvChannel" as const }],
    [
      "a live TV program",
      { Id: "program-1", Type: "Program" as const, ChannelId: "item-1" },
    ],
  ])("asks for no audio track of %s when none is known", async (_, item) => {
    const api = makeApi({
      PlaySessionId: "session-1",
      MediaSources: [{ Id: "media-1", Container: "mkv" }],
    });

    const result = await getStreamUrl({
      api,
      item,
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {},
      player: "mpv",
    });

    const request = api.mock.history.post[0]!;
    expect(JSON.parse(request.data)).not.toHaveProperty("AudioStreamIndex");
    expect(request.url).not.toMatch(/audioStreamIndex/i);
    expect(new URL(result!.url!).searchParams.get("audioStreamIndex")).toBe("");
  });

  // REACT-NATIVE-54 / REACT-NATIVE-5H: Jellyfin answers PlaybackInfo with a
  // 400 for an item that has no stream. Seen in production for a Book opened
  // from a home row (Android) and for a Season opened on Apple TV, each one
  // a Sentry event although nothing in the app had failed.
  test.each(["Book", "Season"] as const)(
    "refuses a %s as an expected outcome, without asking the server",
    async (type) => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(400);

      const error = await getStreamUrl({
        api,
        item: { Id: "item-1", Type: type },
        userId: "user-1",
        startTimeTicks: 0,
        deviceProfile: {},
        player: "mpv",
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(isExpectedError(error)).toBe(true);
      expect(api.mock.history.post).toHaveLength(0);
    },
  );

  // An account that may not transcode: the server planned a transcode it cannot offer, so the
  // answer has neither direct play nor a TranscodingUrl and the app plays the original file,
  // while every subtitle is still labelled for that planned transcode.
  describe("plays the original file of a transcode the server cannot offer", () => {
    const answerFor = (supportsDirectPlay: boolean) => ({
      PlaySessionId: "session-1",
      MediaSources: [
        {
          Id: "media-1",
          Container: "mkv",
          SupportsDirectPlay: supportsDirectPlay,
          MediaStreams: [
            { Type: "Video", Index: 0 },
            {
              Type: "Subtitle",
              Index: 2,
              Codec: "subrip",
              IsExternal: false,
              DeliveryMethod: "External",
              DeliveryUrl: "/Videos/item-1/media-1/Subtitles/2/0/Stream.subrip",
            },
            {
              Type: "Subtitle",
              Index: 3,
              Codec: "PGSSUB",
              IsExternal: false,
              DeliveryMethod: "Encode",
            },
            {
              Type: "Subtitle",
              Index: 4,
              Codec: "subrip",
              IsExternal: true,
              DeliveryMethod: "External",
              DeliveryUrl: "/Videos/item-1/media-1/Subtitles/4/0/Stream.subrip",
            },
            {
              Type: "Subtitle",
              Index: 5,
              Codec: "PGSSUB",
              IsExternal: true,
              DeliveryMethod: "Encode",
            },
          ],
        },
      ],
    });

    const subtitlesPlayed = async (
      supportsDirectPlay: boolean,
      player: PlayerType,
      subtitleProfiles = getSubtitleProfiles({ target: player }),
    ) => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, answerFor(supportsDirectPlay));
      const result = await getStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        startTimeTicks: 0,
        mediaSourceId: "media-1",
        subtitleStreamIndex: 3,
        deviceProfile: { SubtitleProfiles: subtitleProfiles },
        player,
      });
      return result!.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      ).map((s) => [s.Index, s.DeliveryMethod, s.DeliveryUrl ?? null]);
    };

    const asLabelled = [
      [2, "External", "/Videos/item-1/media-1/Subtitles/2/0/Stream.subrip"],
      [3, "Encode", null],
      [4, "External", "/Videos/item-1/media-1/Subtitles/4/0/Stream.subrip"],
      [5, "Encode", null],
    ];

    test("reads every subtitle inside the file from it, as direct play does", async () => {
      expect(await subtitlesPlayed(false, "mpv")).toEqual([
        [2, "Embed", null],
        [3, "Embed", null],
        [4, "External", "/Videos/item-1/media-1/Subtitles/4/0/Stream.subrip"],
        [5, "Encode", null],
      ]);
    });

    test("keeps the server's labels for ExoPlayer, whatever its profile reads from the container", async () => {
      expect(await subtitlesPlayed(false, "exoplayer")).toEqual(asLabelled);
      // A profile that reads text subtitles from Matroska still leaves its
      // labels to the server.
      expect(
        await subtitlesPlayed(false, "exoplayer", [
          { Format: "subrip", Method: "Embed", Container: "mkv" },
          ...getSubtitleProfiles({ target: "exoplayer" }),
        ]),
      ).toEqual(asLabelled);
    });

    test("keeps the server's labels of a direct play answer", async () => {
      expect(await subtitlesPlayed(true, "mpv")).toEqual(asLabelled);
    });
  });
});

describe("getStreamUrl forcing the original file", () => {
  const TRANSCODING = [{ Type: "Video" as const, Container: "ts" }];

  const ITEMS = [
    { Id: "item-1", Type: "Movie" as const },
    // A live programme is negotiated by a request of its own.
    { Id: "program-1", Type: "Program" as const, ChannelId: "channel-1" },
  ];

  // As the server labels a file it would direct play, with two picture
  // subtitles to be burned in: one inside the file, in a format the profile
  // does not name, and a .sup kept next to it.
  const STREAMS = [
    { Index: 0, Type: "Video" },
    { Index: 1, Type: "Subtitle", DeliveryMethod: "External" },
    { Index: 2, Type: "Subtitle", Codec: "DVBSUB", DeliveryMethod: "Encode" },
    {
      Index: 3,
      Type: "Subtitle",
      Codec: "PGSSUB",
      IsExternal: true,
      DeliveryMethod: "Encode",
    },
  ];
  const AS_LABELLED = [
    [1, "External"],
    [2, "Encode"],
    [3, "Encode"],
  ];

  const negotiate = async (
    item: (typeof ITEMS)[number],
    forceOriginal: boolean,
    {
      player = "mpv",
      transcodingUrl,
      streams = STREAMS,
    }: {
      player?: PlayerType;
      transcodingUrl?: string;
      streams?: Record<string, unknown>[];
    } = {},
  ) => {
    const api = makeApi();
    api.mock.onPost(/\/PlaybackInfo/).reply(200, {
      PlaySessionId: "session-1",
      MediaSources: [
        {
          Id: "media-1",
          Container: "mkv",
          SupportsDirectPlay: !transcodingUrl,
          TranscodingUrl: transcodingUrl,
          MediaStreams: streams,
        },
      ],
    });
    const result = await getStreamUrl({
      api,
      item,
      userId: "user-1",
      startTimeTicks: 0,
      deviceProfile: {
        TranscodingProfiles: TRANSCODING,
        SubtitleProfiles: getSubtitleProfiles({ target: player }),
      },
      player,
      forceOriginal,
    });
    const body = JSON.parse(api.mock.history.post[0].data);
    return {
      profiles: body.DeviceProfile.TranscodingProfiles,
      subtitles: result!.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      ).map((s) => [s.Index, s.DeliveryMethod]),
    };
  };

  test.each(ITEMS)(
    "asks for a $Type with no transcoding profile",
    async (item) => {
      expect((await negotiate(item, true)).profiles).toEqual([]);
      expect((await negotiate(item, false)).profiles).toEqual(TRANSCODING);
    },
  );

  // No transcode is coming to draw a picture subtitle into the video: mpv reads
  // the one inside the file (2) from it, and the .sup (3) cannot be shown.
  test.each(ITEMS)("lists what mpv can draw of a $Type", async (item) => {
    expect((await negotiate(item, true)).subtitles).toEqual([
      [1, "Embed"],
      [2, "Embed"],
    ]);
    expect((await negotiate(item, false)).subtitles).toEqual(AS_LABELLED);
  });

  test("lists no picture subtitle for ExoPlayer", async () => {
    const { subtitles } = await negotiate(ITEMS[0], true, {
      player: "exoplayer",
    });

    expect(subtitles).toEqual([[1, "External"]]);
  });

  // ExoPlayer reads SubRip from the file and fetches the other text formats the
  // server converts. ASS comes labelled to be burned in, which nothing will do.
  test("lists for ExoPlayer the text subtitles it reads or fetches", async () => {
    const text = (Index: number, Codec: string, DeliveryMethod: string) => ({
      Type: "Subtitle",
      Index,
      Codec,
      DeliveryMethod,
    });

    const { subtitles } = await negotiate(ITEMS[0], true, {
      player: "exoplayer",
      streams: [
        text(1, "subrip", "Embed"),
        text(2, "mov_text", "Embed"),
        text(3, "ass", "Encode"),
      ],
    });

    expect(subtitles).toEqual([
      [1, "Embed"],
      [2, "External"],
    ]);
  });

  // A server policy can hand out a TranscodingUrl all the same.
  test("keeps them when a transcode comes after all", async () => {
    const { subtitles } = await negotiate(ITEMS[0], true, {
      transcodingUrl: "/videos/item-1/master.m3u8",
    });

    expect(subtitles).toEqual(AS_LABELLED);
  });
});

describe("getDownloadStreamUrl", () => {
  const MAX = { key: "Max", value: undefined };
  const LIMITED = { key: "4mbps", value: 4_000_000 };

  const download = async (
    api: ReturnType<typeof makeApi>,
    quality: { key: string; value: number | undefined },
  ) => {
    const result = await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      mediaSourceId: "media-1",
      maxStreamingBitrate: quality.value,
      audioStreamIndex: 0,
      subtitleStreamIndex: 0,
    });
    return new URL(result!.url!);
  };

  test("asks for no audio track when none is known", async () => {
    const api = makeApi({ MediaSources: [{ Id: "media-1" }] });

    await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
    });

    expect(JSON.parse(api.mock.history.post[0].data)).not.toHaveProperty(
      "AudioStreamIndex",
    );
  });

  test("returns null when the server offers no media source", async () => {
    const api = makeApi();
    api.mock
      .onPost(
        "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
        bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
      )
      .reply(200, { PlaySessionId: "session-1", MediaSources: [] });

    const result = await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      audioStreamIndex: 0,
      subtitleStreamIndex: -1,
    });

    expect(result).toBeNull();
  });

  describe("the server says the player can play the original (no TranscodingUrl)", () => {
    const playerCanPlayTheOriginal = {
      PlaySessionId: "session-1",
      MediaSources: [{ Id: "media-1" }],
    };

    test("downloads the original file when the user picks Max quality", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, playerCanPlayTheOriginal);

      const url = await download(api, MAX);

      expect(url.pathname).toBe("/Items/media-1/Download");
    });

    test("downloads the original file when the source already fits under the user's limited quality", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({
            DeviceProfile: { Name: "1. MPV Download" },
            MaxStreamingBitrate: 4_000_000,
          }),
        )
        .reply(200, playerCanPlayTheOriginal);

      const url = await download(api, LIMITED);

      expect(url.pathname).toBe("/Items/media-1/Download");
    });

    test("imposes no bitrate cap of its own when the user picks Max quality", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, playerCanPlayTheOriginal);

      await download(api, MAX);

      const negotiatedCaps = api.mock.history.post.map((request) => {
        const profile = JSON.parse(request.data).DeviceProfile;
        return {
          MaxStreamingBitrate: profile.MaxStreamingBitrate,
          MaxStaticBitrate: profile.MaxStaticBitrate,
        };
      });
      expect(negotiatedCaps).toEqual([
        { MaxStreamingBitrate: 999_999_999, MaxStaticBitrate: 999_999_999 },
      ]);
    });

    test("authenticates the URL with the ApiKey query parameter", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, playerCanPlayTheOriginal);

      const url = await download(api, MAX);

      expect(url.searchParams.get("ApiKey")).toBe("SECRET_TOKEN");
    });
  });

  // A direct play answer already labels the subtitles of the file it plays; only the labels of a
  // planned transcode are rewritten.
  test("keeps the server's labels of an original file it may direct play", async () => {
    const api = makeApi();
    api.mock
      .onPost(
        "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
        bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
      )
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [
          {
            Id: "media-1",
            SupportsDirectPlay: true,
            MediaStreams: [
              { Type: "Video", Index: 0 },
              {
                Type: "Subtitle",
                Index: 3,
                Codec: "dvbsub",
                IsExternal: false,
                DeliveryMethod: "Encode",
              },
            ],
          },
        ],
      });

    const result = await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      mediaSourceId: "media-1",
      audioStreamIndex: 0,
      subtitleStreamIndex: -1,
    });

    expect(
      result!.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      ).map((s) => [s.Index, s.DeliveryMethod]),
    ).toEqual([[3, "Encode"]]);
  });

  // With no transcode on offer (an account that may not transcode, a quality below the source),
  // the server labels the subtitles for the transcode it planned, and the app downloads the
  // original file instead: every embedded subtitle is in that file, and only files kept next to
  // the source are fetched as files.
  test("describes the subtitles of the original file it downloads", async () => {
    const api = makeApi();
    api.mock
      .onPost(
        "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
        bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
      )
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [
          {
            Id: "media-1",
            SupportsDirectPlay: false,
            MediaStreams: [
              { Type: "Video", Index: 0 },
              {
                Type: "Subtitle",
                Index: 2,
                Codec: "subrip",
                IsExternal: false,
                DeliveryMethod: "External",
                DeliveryUrl:
                  "/Videos/item-1/media-1/Subtitles/2/0/Stream.subrip",
              },
              {
                Type: "Subtitle",
                Index: 3,
                Codec: "PGSSUB",
                IsExternal: false,
                DeliveryMethod: "Encode",
              },
              {
                Type: "Subtitle",
                Index: 4,
                Codec: "dvdsub",
                IsExternal: false,
                DeliveryMethod: "Encode",
              },
              {
                Type: "Subtitle",
                Index: 5,
                Codec: "subrip",
                IsExternal: true,
                DeliveryMethod: "External",
                DeliveryUrl:
                  "/Videos/item-1/media-1/Subtitles/5/0/Stream.subrip",
              },
              {
                Type: "Subtitle",
                Index: 6,
                Codec: "PGSSUB",
                IsExternal: true,
                DeliveryMethod: "Encode",
              },
            ],
          },
        ],
      });

    const result = await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      mediaSourceId: "media-1",
      audioStreamIndex: 0,
      subtitleStreamIndex: 3,
    });

    expect(new URL(result!.url!).pathname).toBe("/Items/media-1/Download");
    expect(
      result!.mediaSource?.MediaStreams?.filter(
        (s) => s.Type === "Subtitle",
      ).map((s) => [s.Index, s.DeliveryMethod, s.DeliveryUrl ?? null]),
    ).toEqual([
      [2, "Embed", null],
      [3, "Embed", null],
      [4, "Embed", null],
      [5, "External", "/Videos/item-1/media-1/Subtitles/5/0/Stream.subrip"],
      [6, "Encode", null],
    ]);
  });

  describe("the server says the original needs transcoding (TranscodingUrl present)", () => {
    const downloadGetsAProgressiveMp4 = {
      PlaySessionId: "session-1",
      MediaSources: [
        {
          Id: "media-1",
          TranscodingUrl:
            "/videos/media-1/stream.mp4?DeviceId=device-1&PlaySessionId=session-1",
        },
      ],
    };

    test("downloads the progressive mp4 when the source exceeds the user's limited quality", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({
            DeviceProfile: { Name: "1. MPV Download" },
            MaxStreamingBitrate: 4_000_000,
          }),
        )
        .reply(200, downloadGetsAProgressiveMp4);

      const url = await download(api, LIMITED);

      expect(url.href).toBe(
        "https://jellyfin.example.com/videos/media-1/stream.mp4?DeviceId=device-1&PlaySessionId=session-1",
      );
    });

    test("downloads the TranscodingUrl exactly as the server sent it, even when the user picks no subtitle (streaming rewrites SubtitleMethod, downloads must not)", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, {
          PlaySessionId: "session-1",
          MediaSources: [
            {
              Id: "media-1",
              TranscodingUrl:
                "/videos/media-1/stream.mp4?DeviceId=device-1&SubtitleMethod=Encode&PlaySessionId=session-1",
            },
          ],
        });

      const result = await getDownloadStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        mediaSourceId: "media-1",
        audioStreamIndex: 0,
        subtitleStreamIndex: -1,
      });

      expect(result?.url).toBe(
        "https://jellyfin.example.com/videos/media-1/stream.mp4?DeviceId=device-1&SubtitleMethod=Encode&PlaySessionId=session-1",
      );
    });

    test("downloads the progressive mp4 even when the user picks Max quality (transcode forced by burn-in, codecs or server policy)", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, downloadGetsAProgressiveMp4);

      const url = await download(api, MAX);

      expect(url.href).toBe(
        "https://jellyfin.example.com/videos/media-1/stream.mp4?DeviceId=device-1&PlaySessionId=session-1",
      );
    });
  });
});

describe("a converted film resumed partway", () => {
  const SERVER = "https://jellyfin.example.com";
  const TRANSCODE = "/videos/item-1/master.m3u8?ApiKey=SECRET_TOKEN";
  const LOCAL = "file:///cache/resume-playlist/session-1/master.m3u8";

  const urlFor = async ({
    os = "android" as "android" | "ios",
    player = "mpv" as PlayerType,
    startTimeTicks = 40_000_000,
    transcodingUrl = TRANSCODE as string | null,
    segments = `#EXT-X-TARGETDURATION:3\n${"#EXTINF:3,\n0.ts\n".repeat(20)}`,
  } = {}) => {
    stubReactNative({ OS: os });
    const api = makeApi();
    api.mock.onPost(/\/PlaybackInfo/).reply(200, {
      PlaySessionId: "session-1",
      MediaSources: [
        { Id: "media-1", Container: "mkv", TranscodingUrl: transcodingUrl },
      ],
    });
    api.mock
      .onGet(/master\.m3u8/)
      .reply(200, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8\n");
    api.mock
      .onGet(/main\.m3u8/)
      .reply(
        200,
        `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n${segments}#EXT-X-ENDLIST\n`,
      );
    api.mock.onGet(/\.(ts|mp4)$/).reply(206, "G");
    const result = await getStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      startTimeTicks,
      deviceProfile: {},
      player,
    });
    return {
      url: result!.url,
      serverUrl: result!.serverUrl,
      asked: api.mock.history.get.length,
      lastAsked: api.mock.history.get.at(-1)?.url,
    };
  };

  afterEach(() => {
    stubReactNative();
    setJellyfinHeaders();
  });

  // Android may clear the local playlist from the cache: the player then goes
  // back to the server's.
  test("opens on a local playlist that starts at the resume point, the server's kept beside it", async () => {
    expect(await urlFor()).toMatchObject({
      url: LOCAL,
      serverUrl: `${SERVER}${TRANSCODE}`,
    });
  });

  test("keeps the server's playlist when the user set custom headers for it", async () => {
    setJellyfinHeaders({ "X-Proxy-Key": "value" }, SERVER);
    expect(await urlFor()).toEqual({
      url: `${SERVER}${TRANSCODE}`,
      asked: 0,
    });
  });

  // iOS and Apple TV ship an FFmpeg that seeks to the wrong place in such a
  // playlist, and ExoPlayer starts at the right segment by itself.
  test.each([
    ["on iOS", { os: "ios" as const }],
    ["with ExoPlayer", { player: "exoplayer" as const }],
    ["from the start", { startTimeTicks: 0 }],
  ])("keeps the server's playlist %s", async (_, options) => {
    expect(await urlFor(options)).toEqual({
      url: `${SERVER}${TRANSCODE}`,
      asked: 0,
    });
  });

  test("asks nothing more for a film played without conversion or as one file", async () => {
    expect((await urlFor({ transcodingUrl: null })).asked).toBe(0);
    expect(
      (await urlFor({ transcodingUrl: "/videos/item-1/stream.mp4?a=1" })).asked,
    ).toBe(0);
  });

  // The players open at the whole second before the resume point, which can lie
  // in the segment before: asked for after the later one, it would make the
  // server convert twice.
  test.each([
    [129.2, 3.003, 42],
    [129.129, 3.003, 42],
    [130.6, 3.003, 43],
    [132.132, 3.003, 43],
    [300, 3, 99],
  ])(
    "resumed at %s s in MP4 segments of %s s, asks for segment %s first",
    async (seconds, length, segment) => {
      const list = Array.from(
        { length: 120 },
        (_, n) => `#EXTINF:${length},\n${n}.mp4\n`,
      );
      const { lastAsked } = await urlFor({
        startTimeTicks: Math.round(seconds * 10_000_000),
        segments: `#EXT-X-MAP:URI="-1.mp4"\n${list.join("")}`,
      });
      expect(lastAsked).toBe(`${SERVER}/videos/item-1/${segment}.mp4`);
    },
  );
});

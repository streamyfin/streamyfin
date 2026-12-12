import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import type { DownloadMode } from "@/constants/Downloads";
import { bodyContaining, makeApi } from "@/test-utils/jellyfinApi";
import { isExpectedError } from "@/utils/errors";
import { getDownloadStreamUrl, getStreamUrl } from "./getStreamUrl";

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
    });

    const url = new URL(result!.url!);
    expect(url.searchParams.get("container")).toBe("mkv");
    expect(url.searchParams.get("ApiKey")).toBe("SECRET_TOKEN");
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
      mediaSourceId,
    });

    expect(asked).toBe(named);
    expect(new URL(result!.url!).searchParams.get("liveStreamId")).toBe(
      "live-1",
    );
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
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(isExpectedError(error)).toBe(true);
      expect(api.mock.history.post).toHaveLength(0);
    },
  );
});

describe("getDownloadStreamUrl", () => {
  const MAX = { key: "Max", value: undefined };
  const LIMITED = { key: "4mbps", value: 4_000_000 };

  const download = async (
    api: ReturnType<typeof makeApi>,
    quality: { key: string; value: number | undefined },
    mode: DownloadMode = "transcode",
  ) => {
    const result = await getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      mediaSourceId: "media-1",
      maxStreamingBitrate: quality.value,
      audioStreamIndex: 0,
      subtitleStreamIndex: 0,
      mode,
    });
    return new URL(result!.url!);
  };

  describe("an original download", () => {
    const serverWouldTranscode = {
      PlaySessionId: "session-1",
      MediaSources: [
        {
          Id: "media-1",
          TranscodingUrl: "/videos/media-1/stream.mp4?PlaySessionId=session-1",
          MediaStreams: [
            { Index: 0, Type: "Video" },
            { Index: 1, Type: "Subtitle", DeliveryMethod: "Encode" },
            {
              Index: 2,
              Type: "Subtitle",
              DeliveryMethod: "External",
              IsExternal: false,
            },
            {
              Index: 3,
              Type: "Subtitle",
              DeliveryMethod: "Encode",
              IsExternal: true,
            },
            {
              Index: 4,
              Type: "Subtitle",
              DeliveryMethod: "External",
              IsExternal: true,
            },
          ],
        },
      ],
    };

    test("downloads the file itself even when the server would transcode it", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, serverWouldTranscode);

      const url = await download(api, MAX, "original");

      expect(url.pathname).toBe("/Items/media-1/Download");
    });

    // The offline player reads a transcoding URL as a transcoded file, with one
    // audio track and an image subtitle burned in. The file has all of them.
    test("keeps the downloaded source free of the transcode it did not use", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, serverWouldTranscode);

      const result = await getDownloadStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        mediaSourceId: "media-1",
        subtitleStreamIndex: 1,
        mode: "original",
      });

      expect(result?.mediaSource?.TranscodingUrl).toBeFalsy();
      expect(result?.mediaSource?.MediaStreams?.[1].DeliveryMethod).toBe(
        "Embed",
      );
    });

    // It is neither in the file nor downloaded, so offline it could only be
    // offered as a track that does nothing.
    test("leaves out an image subtitle stored next to the file", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, serverWouldTranscode);

      const result = await getDownloadStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        mediaSourceId: "media-1",
        mode: "original",
      });

      expect(result?.mediaSource?.MediaStreams?.map((s) => s.Index)).toEqual([
        0, 1, 2, 4,
      ]);
    });

    // The download profile asks for text subtitles as sidecars, so the server
    // marks the file's own ones External. Counted as sidecars, they shifted the
    // player's mapping of the file's other tracks.
    test("counts a text subtitle in the file as one of its tracks", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, serverWouldTranscode);

      const result = await getDownloadStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        mediaSourceId: "media-1",
        mode: "original",
      });

      expect(
        result?.mediaSource?.MediaStreams?.map((s) => s.DeliveryMethod),
      ).toEqual([undefined, "Embed", "Embed", "External"]);
    });

    test("leaves direct play to the server", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, serverWouldTranscode);

      await download(api, MAX, "original");

      const body = JSON.parse(api.mock.history.post[0].data);
      expect(body.enableDirectPlay).toBeUndefined();
      expect(body.enableDirectStream).toBeUndefined();
    });
  });

  test("a transcoded download asks the server to transcode even a file it could send as it is", async () => {
    const api = makeApi();
    api.mock
      .onPost(
        "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
        bodyContaining({ EnableDirectPlay: false, EnableDirectStream: false }),
      )
      .reply(200, {
        PlaySessionId: "session-1",
        MediaSources: [
          {
            Id: "media-1",
            TranscodingUrl:
              "/videos/media-1/stream.mp4?PlaySessionId=session-1",
          },
        ],
      });

    const url = await download(api, MAX, "transcode");

    expect(url.pathname).toBe("/videos/media-1/stream.mp4");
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
      mode: "original",
    });

    expect(result).toBeNull();
  });

  describe("the server says the player can play the original (no TranscodingUrl)", () => {
    const playerCanPlayTheOriginal = {
      PlaySessionId: "session-1",
      MediaSources: [{ Id: "media-1" }],
    };

    // The original would ignore the quality, codec and burn-in that were picked.
    test("turns down a transcode the server will not make", async () => {
      const api = makeApi();
      api.mock
        .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
        .reply(200, playerCanPlayTheOriginal);

      const result = await getDownloadStreamUrl({
        api,
        item: { Id: "item-1", Type: "Movie" },
        userId: "user-1",
        mediaSourceId: "media-1",
        mode: "transcode",
      });

      expect(result).toBeNull();
    });

    test("downloads the original file when the user picks Max quality", async () => {
      const api = makeApi();
      api.mock
        .onPost(
          "https://jellyfin.example.com/Items/item-1/PlaybackInfo",
          bodyContaining({ DeviceProfile: { Name: "1. MPV Download" } }),
        )
        .reply(200, playerCanPlayTheOriginal);

      const url = await download(api, MAX, "original");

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

      const url = await download(api, LIMITED, "original");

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

      await download(api, MAX, "original");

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

      const url = await download(api, MAX, "original");

      expect(url.searchParams.get("ApiKey")).toBe("SECRET_TOKEN");
    });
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
        mode: "transcode",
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

describe("getDownloadStreamUrl, burning in a subtitle", () => {
  const transcodeWith = (subtitleDelivery: string) => ({
    PlaySessionId: "session-1",
    MediaSources: [
      {
        Id: "media-1",
        TranscodingUrl: "/videos/media-1/stream.mp4?PlaySessionId=session-1",
        MediaStreams: [
          { Index: 0, Type: "Video" },
          { Index: 2, Type: "Subtitle", DeliveryMethod: subtitleDelivery },
          { Index: 3, Type: "Subtitle", DeliveryMethod: "External" },
        ],
      },
    ],
  });

  const transcodeAskingFor = async (
    response: ReturnType<typeof transcodeWith>,
    subtitleStreamIndex: number,
  ) => {
    const api = makeApi();
    api.mock
      .onPost("https://jellyfin.example.com/Items/item-1/PlaybackInfo")
      .reply(200, response);
    return getDownloadStreamUrl({
      api,
      item: { Id: "item-1", Type: "Movie" },
      userId: "user-1",
      mediaSourceId: "media-1",
      subtitleStreamIndex,
      mode: "transcode",
    });
  };

  // The server sends a text subtitle as a file of its own; a player that
  // reads no sidecar files needs it in the picture.
  test("burns in a text subtitle the server would send as a file", async () => {
    const result = await transcodeAskingFor(transcodeWith("External"), 2);

    const url = new URL(result!.url!);
    expect(url.searchParams.get("SubtitleStreamIndex")).toBe("2");
    expect(url.searchParams.get("SubtitleMethod")).toBe("Encode");
    expect(url.searchParams.get("PlaySessionId")).toBe("session-1");
  });

  // The burned-in one is in the picture, so another would only cover it.
  test("keeps only the burned-in text subtitle, so no other is downloaded", async () => {
    const result = await transcodeAskingFor(transcodeWith("External"), 2);

    expect(
      result?.mediaSource?.MediaStreams?.map((s) => [
        s.Index,
        s.DeliveryMethod,
      ]),
    ).toEqual([
      [0, undefined],
      [2, "Encode"],
    ]);
  });

  test("leaves an image subtitle the server already burns in as it sent it", async () => {
    const result = await transcodeAskingFor(transcodeWith("Encode"), 2);

    expect(result?.url).toBe(
      "https://jellyfin.example.com/videos/media-1/stream.mp4?PlaySessionId=session-1",
    );
  });

  test("keeps only the burned-in image subtitle, so no other is downloaded", async () => {
    const result = await transcodeAskingFor(transcodeWith("Encode"), 2);

    expect(result?.mediaSource?.MediaStreams?.map((s) => s.Index)).toEqual([
      0, 2,
    ]);
  });

  // An image subtitle the server would burn in only if asked is not in the file.
  test("keeps only the subtitles downloaded as files when none is burned in", async () => {
    const result = await transcodeAskingFor(transcodeWith("Encode"), -1);

    expect(result?.mediaSource?.MediaStreams?.map((s) => s.Index)).toEqual([
      0, 3,
    ]);
  });
});

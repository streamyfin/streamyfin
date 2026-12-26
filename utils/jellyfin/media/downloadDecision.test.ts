import { bodyContaining, makeApi } from "@/test-utils/jellyfinApi";
import { getDownloadDecision } from "./downloadDecision";
import {
  type DownloadRequestParams,
  getDownloadStreamUrl,
} from "./getStreamUrl";

const PLAYBACK_INFO = "https://jellyfin.example.com/Items/item-1/PlaybackInfo";

const paramsFor = (api: ReturnType<typeof makeApi>): DownloadRequestParams => ({
  api,
  item: { Id: "item-1", Type: "Movie" },
  userId: "user-1",
  mediaSourceId: "media-1",
  audioStreamIndex: 1,
  subtitleStreamIndex: 3,
  maxStreamingBitrate: 4_000_000,
  audioMode: "stereo",
});

describe("getDownloadDecision", () => {
  // The preview is only worth showing if it is the download's own answer.
  it("sends the download's own PlaybackInfo request, opening no live stream", async () => {
    const api = makeApi();
    api.mock
      .onPost(PLAYBACK_INFO)
      .reply(200, { MediaSources: [{ Id: "media-1" }] });

    await getDownloadStreamUrl(paramsFor(api));
    await getDownloadDecision(paramsFor(api));

    expect(api.mock.history.post).toHaveLength(2);
    const [download, check] = api.mock.history.post.map((request) =>
      JSON.parse(request.data),
    );
    // The check downloads nothing, so a source that needs opening would be
    // opened on the server and never closed.
    expect(check).toEqual({ ...download, AutoOpenLiveStream: false });
    expect(download.AutoOpenLiveStream).toBe(true);
  });

  it("is direct when the server offers the original file", async () => {
    const api = makeApi();
    api.mock
      .onPost(PLAYBACK_INFO)
      .reply(200, { MediaSources: [{ Id: "media-1" }] });

    await expect(getDownloadDecision(paramsFor(api))).resolves.toEqual({
      kind: "direct",
    });
  });

  it("is a transcode with the server's reasons", async () => {
    const api = makeApi();
    api.mock.onPost(PLAYBACK_INFO).reply(200, {
      MediaSources: [
        {
          Id: "media-1",
          TranscodingUrl:
            "/videos/item-1/master.m3u8?TranscodeReasons=AudioCodecNotSupported,SubtitleCodecNotSupported",
        },
      ],
    });

    await expect(getDownloadDecision(paramsFor(api))).resolves.toEqual({
      kind: "transcode",
      reasons: ["AudioCodecNotSupported", "SubtitleCodecNotSupported"],
    });
  });

  it("rejects when the server offers no source", async () => {
    const api = makeApi();
    api.mock.onPost(PLAYBACK_INFO).reply(200, { MediaSources: [] });

    await expect(getDownloadDecision(paramsFor(api))).rejects.toThrow();
  });

  describe("a remote source over the picked quality", () => {
    const NO_DIRECT_PLAY = {
      EnableDirectPlay: false,
      EnableDirectStream: false,
    };
    const remoteSource = {
      MediaSources: [
        {
          Id: "media-1",
          IsRemote: true,
          Protocol: "Http",
          Bitrate: 67_000_000,
        },
      ],
    };

    // Jellyfin offers it for direct play at any cap; the download asks again.
    it("is the transcode the download will get", async () => {
      const api = makeApi();
      api.mock
        .onPost(PLAYBACK_INFO, bodyContaining(NO_DIRECT_PLAY))
        .reply(200, {
          MediaSources: [
            {
              Id: "media-1",
              TranscodingUrl:
                "/videos/item-1/master.m3u8?TranscodeReasons=ContainerBitrateExceedsLimit",
            },
          ],
        });
      api.mock.onPost(PLAYBACK_INFO).reply(200, remoteSource);

      await expect(getDownloadDecision(paramsFor(api))).resolves.toEqual({
        kind: "transcode",
        reasons: ["ContainerBitrateExceedsLimit"],
      });
    });

    // A closed sheet wants no answer, least of all the first one's "direct".
    it("rejects when the check is aborted during the second request", async () => {
      const controller = new AbortController();
      const api = makeApi();
      api.mock
        .onPost(PLAYBACK_INFO, bodyContaining(NO_DIRECT_PLAY))
        .reply(() => {
          controller.abort();
          return [500];
        });
      api.mock.onPost(PLAYBACK_INFO).reply(200, remoteSource);

      await expect(
        getDownloadDecision(paramsFor(api), controller.signal),
      ).rejects.toThrow();
      expect(api.mock.history.post).toHaveLength(2);
    });
  });
});

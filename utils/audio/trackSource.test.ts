import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  getNormalizationVolume,
  toTrackNormalizationGains,
} from "@/utils/music/normalization";
import { generateAudioProfile } from "@/utils/profiles/audio";
import {
  resolveTrackSource,
  type TrackSourceDeps,
  toFileUrl,
} from "./trackSource";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

const song: BaseItemDto = {
  Id: "song-1",
  Name: "Lever du jour",
  Artists: ["Aurore"],
  Album: "Aurore synthétique",
  RunTimeTicks: 1_500_000_000,
  NormalizationGain: -6,
};
const entry = { key: "k0", item: song };

const depsWith = (
  api: ReturnType<typeof makeApi>,
  overrides: Partial<TrackSourceDeps> = {},
): TrackSourceDeps => ({
  api,
  userId: "user-1",
  profile: generateAudioProfile(),
  localPath: () => null,
  volumeFor: () => 1,
  ...overrides,
});

beforeEach(() => {
  setJellyfinHeaders({});
});

describe("where a track plays from", () => {
  it("a downloaded file wins and carries file://", async () => {
    // No stub: any request to the server would throw.
    const api = makeApi();
    const resolved = await resolveTrackSource(
      entry,
      depsWith(api, { localPath: () => "/data/user/0/app/files/song-1.flac" }),
    );
    expect(resolved.track.url).toBe(
      "file:///data/user/0/app/files/song-1.flac",
    );
    expect(resolved.track.headers).toBeUndefined();
    expect(resolved.playSessionId).toBeNull();
    expect(resolved.isTranscoding).toBe(false);
    expect(api.mock.history.post).toHaveLength(0);
  });

  it.each([
    ["file:///data/song.flac", "file:///data/song.flac"],
    ["/data/song.flac", "file:///data/song.flac"],
    ["/var/mobile/Containers/a b.mp3", "file:///var/mobile/Containers/a b.mp3"],
  ])(
    "toFileUrl leaves a file:// path alone and completes a bare one: %s",
    (path, expected) => {
      expect(toFileUrl(path)).toBe(expected);
    },
  );

  it("a stream carries the custom headers", async () => {
    setJellyfinHeaders({ "X-Proxy-Auth": "proxy-secret" });
    const api = makeApi({
      PlaySessionId: "play-session-1",
      MediaSources: [{ Id: "source-1", Container: "flac" }],
    });
    const resolved = await resolveTrackSource(entry, depsWith(api));

    expect(resolved.track.url).toContain("/Audio/song-1/stream");
    expect(resolved.track.headers).toEqual({ "X-Proxy-Auth": "proxy-secret" });
    expect(resolved.playSessionId).toBe("play-session-1");
    expect(resolved.mediaSource?.Id).toBe("source-1");
    expect(resolved.track.title).toBe("Lever du jour");
    expect(resolved.track.artist).toBe("Aurore");
    expect(resolved.track.durationSeconds).toBe(150);
  });

  it("only a constant rate mp3 streamed as it is may seek fast", async () => {
    const fastSeekOf = async (source: MediaSourceInfo, localPath?: string) => {
      const api = makeApi({ PlaySessionId: "p", MediaSources: [source] });
      const deps = depsWith(api, { localPath: () => localPath ?? null });
      return (await resolveTrackSource(entry, deps)).track.fastSeek ?? false;
    };
    const mp3 = (BitRate: number): MediaSourceInfo => ({
      Container: "mp3",
      RunTimeTicks: 2_799_477_777,
      MediaStreams: [
        { Type: "Audio", Codec: "mp3", BitRate, SampleRate: 44100 },
      ],
    });
    expect(await fastSeekOf(mp3(128_000))).toBe(true);
    expect(await fastSeekOf(mp3(191_754))).toBe(false);
    expect(
      await fastSeekOf({ ...mp3(128_000), TranscodingUrl: "/audio.ts" }),
    ).toBe(false);
    expect(await fastSeekOf(mp3(128_000), "/data/song.mp3")).toBe(false);
  });

  it("asks the server with the audio engine's profile", async () => {
    const api = makeApi({ PlaySessionId: "p", MediaSources: [{ Id: "s" }] });
    await resolveTrackSource(entry, depsWith(api));
    const body = JSON.parse(api.mock.history.post[0].data);
    expect(body.DeviceProfile.Name).toBe(generateAudioProfile().Name);
  });

  it("a track the server does not answer for is an error", async () => {
    const api = makeApi();
    api.mock.onPost(/PlaybackInfo/).reply(500);
    await expect(resolveTrackSource(entry, depsWith(api))).rejects.toThrow();
  });

  it("the track volume comes from the normalization gains", async () => {
    const api = makeApi({ PlaySessionId: "p", MediaSources: [{ Id: "s" }] });
    const resolved = await resolveTrackSource(
      entry,
      depsWith(api, {
        volumeFor: (item) =>
          getNormalizationVolume(toTrackNormalizationGains(item), "track"),
      }),
    );
    expect(resolved.track.volume).toBeCloseTo(0.501, 3);
  });
});

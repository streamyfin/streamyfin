import { AUDIO_REPORT_TIMEOUT_MS } from "@/constants/Audio";
import { makeApi } from "@/test-utils/jellyfinApi";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import { sendPlaybackReport } from "./reports";

const report = (overrides: Partial<PlaybackReport> = {}): PlaybackReport => ({
  kind: "start",
  key: "k0",
  itemId: "song-1",
  playSessionId: "play-session-1",
  mediaSourceId: "source-1",
  positionTicks: 420_000_000,
  isPaused: false,
  playMethod: "DirectPlay",
  ...overrides,
});

const sentTo = (api: ReturnType<typeof makeApi>) => {
  const [request] = api.mock.history.post;
  return {
    url: request.url,
    body: JSON.parse(request.data),
    timeout: request.timeout,
  };
};

describe("a playback report to the server", () => {
  it.each([
    ["start", "/Sessions/Playing"],
    ["progress", "/Sessions/Playing/Progress"],
    ["stop", "/Sessions/Playing/Stopped"],
  ] as const)("a %s goes to %s with its own time limit", async (kind, path) => {
    const api = makeApi({});
    await sendPlaybackReport(api, report({ kind }));
    const sent = sentTo(api);
    expect(sent.url).toBe(`https://jellyfin.example.com${path}`);
    expect(sent.timeout).toBe(AUDIO_REPORT_TIMEOUT_MS);
    expect(sent.body).toMatchObject({
      ItemId: "song-1",
      PlaySessionId: "play-session-1",
      MediaSourceId: "source-1",
      PositionTicks: 420_000_000,
    });
  });

  it("says paused, the play method and the modes of the queue", async () => {
    const api = makeApi({});
    await sendPlaybackReport(
      api,
      report({
        kind: "progress",
        isPaused: true,
        playMethod: "Transcode",
        repeat: "all",
        shuffled: true,
      }),
    );
    expect(sentTo(api).body).toMatchObject({
      IsPaused: true,
      PlayMethod: "Transcode",
      RepeatMode: "RepeatAll",
      PlaybackOrder: "Shuffle",
      CanSeek: true,
    });
  });

  it("leaves out a play session id the track does not have", async () => {
    const api = makeApi({});
    await sendPlaybackReport(
      api,
      report({ kind: "stop", playSessionId: null, mediaSourceId: null }),
    );
    const { body } = sentTo(api);
    expect(body).not.toHaveProperty("PlaySessionId");
    expect(body).not.toHaveProperty("MediaSourceId");
  });

  it("fails when the server does, so the queue drops it", async () => {
    const api = makeApi();
    api.mock.onPost(/Sessions/).reply(500);
    await expect(sendPlaybackReport(api, report())).rejects.toThrow();
  });
});

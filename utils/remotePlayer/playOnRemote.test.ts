import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import { createStore } from "jotai";
import {
  CAST_CONNECTED_SESSION_WAIT_MS,
  RECEIVER_EARLIER_PLAY_WAIT_MS,
  RECEIVER_LOAD_TIMEOUT_MS,
} from "@/constants/Cast";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type { CastDevice, RemoteTarget } from "@/modules/mpv-player/src/cast";
import {
  CAST_OTHER_SESSION_ERROR_CODE,
  type RemoteLoadResult,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { NativePlayerNativeModule } from "@/modules/mpv-player/src/NativePlayerModule";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastSessionEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { stubReactNative } from "@/test-utils/reactNative";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { settingsAtom } from "@/utils/atoms/settings";
import { castToJellyfinReceiver } from "@/utils/cast/jellyfinReceiver";
import { extractImageColor } from "@/utils/imageColors";
import {
  followOnRemote,
  playOnRemote,
  showForeignOnRemote,
  showRemoteItem,
} from "./playOnRemote";
import { remoteTint } from "./remoteTint";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
let mockPlayer: NativePlayerDoubleState = createNativePlayerDoubleState();
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  NativePlayerNativeModule:
    require("@/test-utils/nativePlayer").nativePlayerDoubleModule(
      () => mockPlayer,
    ),
}));
// Auto measures the link with a download: here it measures 30 Mb/s, and a fixed quality stays itself.
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => ({
  resolveMaxStreamingBitrate: jest.fn(
    async (_api: unknown, quality: unknown) =>
      typeof quality === "number" ? quality : 30_000_000,
  ),
}));
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
}));

const t = ((key: string) => key) as unknown as TFunction;

const episode: BaseItemDto = {
  Id: "episode-1",
  Name: "Pilot",
  Type: "Episode",
  MediaType: "Video",
  IsFolder: false,
  MediaSources: [{ Id: "source-1", MediaStreams: [] }],
};

const livingRoom: RemoteTarget = {
  kind: "cast",
  id: "4f0c2b9d8e7a6b5c4d3e2f1a0b9c8d7e",
  name: "Living Room TV",
  capabilities: { volume: true },
};

const play = {
  item: episode,
  positionTicks: 600_000_000,
  mediaSourceId: "source-1",
  audioIndex: 1,
  subtitleIndex: 2,
};

const SEGMENTS = /\/MediaSegments\//;
const anIntro = () =>
  api.mock.onGet(SEGMENTS).reply(200, {
    Items: [
      {
        Type: "Intro",
        StartTicks: 5 * JELLYFIN_TICKS_PER_SECOND,
        EndTicks: 65 * JELLYFIN_TICKS_PER_SECOND,
      },
    ],
  });
const INTRO = { type: "Intro", startSec: 5, endSec: 65, skipMode: "ask" };
type Shown = { metadata: { itemId: string }; segments: unknown[] };

let api = makeApi();
let store = createStore();
let inGroup = false;
const deps = () => ({
  api,
  userId: "user-1",
  store,
  t,
  inGroup: () => inGroup,
});
const fresh = () => false;
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  clearMmkv();
  mockCast = createCastDoubleState();
  setCastSession(mockCast, "session-1");
  mockPlayer = createNativePlayerDoubleState();
  // No remote screen up: the first send presents one.
  mockPlayer.remoteUpdateAnswer = false;
  api = makeApi();
  // No segments unless a test gives some: they are read for every item shown.
  api.mock.onGet(SEGMENTS).reply(200, { Items: [] });
  store = createStore();
  inGroup = false;
  stubReactNative({ OS: "android" });
  jest.mocked(extractImageColor).mockResolvedValue(null);
});

test("the player opens before the load answers", async () => {
  let answer: (result: RemoteLoadResult) => void = () => {};
  jest.mocked(CastNative!.loadOnReceiver).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );

  const sent = playOnRemote(deps(), play, livingRoom, fresh);
  await flush();

  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockPlayer.remotePresented[0]).toMatchObject({
    targetName: "Living Room TV",
    tint: null,
  });
  answer({ outcome: "loaded" });
  await expect(sent).resolves.toEqual({ status: "loaded" });
});

// The phone's music moved to the TV and its PlayNow is out when a film is played, before the receiver names the track:
// the film takes the turn, so the music cast neither keeps waiting nor stops the film once its own wait runs out.
test("a film played while the music's PlayNow is out takes the TV over from it", async () => {
  jest.useFakeTimers();
  try {
    const music = {
      sessionId: "session-1",
      stop: jest.fn(async () => {}),
      getMediaStatus: jest.fn(async () => null),
      onMediaStatusUpdated: jest.fn(() => ({ remove: () => {} })),
    };
    let musicOutcome: unknown = "pending";
    void castToJellyfinReceiver(
      music as never,
      { api, userId: "user-1" },
      { items: [{ Id: "track-1", Type: "Audio", MediaType: "Audio" }] },
      RECEIVER_LOAD_TIMEOUT_MS,
    ).then((outcome) => {
      musicOutcome = outcome;
    });
    await jest.advanceTimersByTimeAsync(0);

    const sent = playOnRemote(deps(), play, livingRoom, fresh);
    // Sent alongside the music's PlayNow, the film could load first and be replaced by the music.
    await jest.advanceTimersByTimeAsync(RECEIVER_EARLIER_PLAY_WAIT_MS - 1);
    expect(mockCast.loadCalls).toHaveLength(0);
    expect(musicOutcome).toEqual({ status: "superseded" });
    await jest.advanceTimersByTimeAsync(1);
    await expect(sent).resolves.toEqual({ status: "loaded" });

    await jest.advanceTimersByTimeAsync(RECEIVER_LOAD_TIMEOUT_MS);
    expect(music.stop).not.toHaveBeenCalled();
  } finally {
    emitCastSessionEvent(mockCast, "ended");
    jest.useRealTimers();
  }
});

const seriesOf = (count: number): BaseItemDto[] =>
  Array.from({ length: count }, (_, index) => ({
    Id: `s1e${index}`,
    Name: `Episode ${index}`,
    Type: "Episode",
    SeriesId: "series-1",
    IndexNumber: index + 1,
    RunTimeTicks: 22 * 60 * JELLYFIN_TICKS_PER_SECOND,
  }));

const seriesPlay = {
  ...play,
  item: { ...episode, Id: "s1e1", Name: "Episode 1", SeriesId: "series-1" },
  positionTicks: 0,
};

test("an episode is sent with its bounded list", async () => {
  api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, {
    Items: seriesOf(10),
  });

  await playOnRemote(deps(), seriesPlay, livingRoom, fresh);

  // The default preset asks after five 22 minute episodes (boundedEpisodeQueue), autoplay being on.
  const { items } = mockCast.loadCalls[0].request;
  expect(items.map((item) => item.id)).toEqual([
    "s1e1",
    "s1e2",
    "s1e3",
    "s1e4",
    "s1e5",
  ]);
  expect(items.every((item) => item.type === "Episode")).toBe(true);
  // The screen opened before the list was read: the list and what comes after it arrive in place.
  const shown = mockPlayer.remoteUpdates.at(-1) as {
    episodeList: { itemId: string; isCurrent: boolean }[];
    nextEpisode: { itemId: string; title: string } | null;
  };
  expect(shown.episodeList.map((entry) => entry.itemId)).toEqual(
    seriesOf(10).map((entry) => entry.Id),
  );
  expect(shown.episodeList.find((entry) => entry.isCurrent)?.itemId).toBe(
    "s1e1",
  );
  expect(shown.nextEpisode).toMatchObject({
    itemId: "s1e6",
    title: "Episode 6",
  });
});

test("an episode whose series cannot be read goes alone, without its type", async () => {
  api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(500);

  await expect(
    playOnRemote(deps(), seriesPlay, livingRoom, fresh),
  ).resolves.toEqual({ status: "loaded" });

  // Typed, a lone episode would play the whole series on the TV.
  expect(mockCast.loadCalls[0].request.items).toEqual([
    { id: "s1e1", name: "Episode 1", mediaType: "Video", isFolder: false },
  ]);
});

test("a loaded outcome leaves the player as it is", async () => {
  await expect(playOnRemote(deps(), play, livingRoom, fresh)).resolves.toEqual({
    status: "loaded",
  });

  expect(mockPlayer.remoteFailures).toEqual([]);
  expect(store.get(remotePlayAtom)).toEqual({
    play,
    loaded: true,
    list: { itemIds: ["episode-1"], nextUpId: null },
  });
  expect(mockCast.loadCalls[0].request).toEqual({
    // An episode alone goes without its type: the receiver would unfold a typed one into its series.
    items: [
      {
        id: "episode-1",
        name: "Pilot",
        mediaType: "Video",
        isFolder: false,
      },
    ],
    startPositionTicks: 600_000_000,
    mediaSourceId: "source-1",
    audioStreamIndex: 1,
    subtitleStreamIndex: 2,
  });
});

// Two presses close together: the first is replaced, and says nothing (Review Focus 3).
test("a superseded load says nothing and keeps the player open", async () => {
  mockCast.loadAnswer = { outcome: "superseded" };

  await expect(playOnRemote(deps(), play, livingRoom, fresh)).resolves.toEqual({
    status: "superseded",
  });

  expect(mockPlayer.remoteFailures).toEqual([]);
  expect(mockPlayer.remotePresented).toHaveLength(1);
});

// A TV that cannot reach the server and a Cast connection gone deaf (a joined session after a short drop, the bench of
// 09/12) both end in a timeout the phone cannot tell apart: the sentence names both, connecting again first.
test("a timed out load shows the failure with Play here", async () => {
  mockCast.loadAnswer = { outcome: "timedOut" };

  const result = await playOnRemote(deps(), play, livingRoom, fresh);

  expect(result).toEqual({
    status: "notStarted",
    message: "player.remote_did_not_start",
  });
  expect(mockPlayer.remoteFailures).toEqual([
    { message: "player.remote_did_not_start", canPlayHere: true },
  ]);
  expect(store.get(remotePlayAtom)).toEqual({ play, loaded: false });
});

// A SyncPlay member's phone plays what the group plays: Play here would stop the TV and play nothing, as develop knew.
test("a load that fails in a SyncPlay group shows the failure without Play here", async () => {
  inGroup = true;
  mockCast.loadAnswer = { outcome: "timedOut" };

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockPlayer.remoteFailures).toEqual([
    { message: "player.remote_did_not_start", canPlayHere: false },
  ]);
});

test("a refused send shows the failure", async () => {
  mockCast.loadAnswer = { outcome: "failed", error: "playback_failed" };
  await playOnRemote(deps(), play, livingRoom, fresh);

  mockCast.loadAnswer = { outcome: "notSent", error: "No remote engine" };
  const notSent = await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockPlayer.remoteFailures).toEqual([
    { message: "player.chromecast_playback_failed", canPlayHere: true },
    { message: "cast.output.failed", canPlayHere: true },
  ]);
  expect(notSent).toEqual({
    status: "notStarted",
    message: "cast.output.failed",
  });
});

// The receiver negotiates with a profile of its own: the setting is this device's.
test("never transcoding at Max changes nothing to a cast at Max", async () => {
  const sent = async (neverTranscodeAtMax: boolean) => {
    mockCast.loadCalls.length = 0;
    store.set(settingsAtom, {
      neverTranscodeAtMax,
      remotePlaybackQuality: {
        byKind: { cast: "Max" },
        byTarget: {},
        known: [],
      },
    });
    await playOnRemote(deps(), play, livingRoom, fresh);
    return [...mockCast.loadCalls];
  };

  const before = await sent(false);
  expect(before).toHaveLength(1);
  expect(await sent(true)).toEqual(before);
});

test("the envelope carries the bitrate cap of the remote quality setting", async () => {
  store.set(settingsAtom, {
    remotePlaybackQuality: {
      byKind: { cast: "8 Mb/s" },
      byTarget: {},
      known: [],
    },
  });

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockCast.loadCalls[0].server).toEqual({
    serverAddress: "https://jellyfin.example.com",
    accessToken: "SECRET_TOKEN",
    userId: "user-1",
    receiverName: "Living Room TV",
    receiverId: livingRoom.id,
    maxBitrate: 8_000_000,
  });
});

// The receiver makes its Jellyfin device from the name it is given, keeping its ASCII letters and digits: the name is
// the session's TV's, with the end of its id when nothing is left, as the stop reporter and the music casts name it.
// The screen names the session's TV too.
test.each([
  [
    "a name with no ASCII letter goes with the end of the TV's id",
    { deviceId: "4f0c2b9d8e7a6b5c", friendlyName: "Гостиная" },
    "Chromecast 8e7a6b5c",
  ],
  [
    "the session's TV is named, not the one an older press held",
    { deviceId: "bedroom-1", friendlyName: "Bedroom TV" },
    "Bedroom TV",
  ],
])("%s", async (_, device, receiverName) => {
  setCastSession(mockCast, "session-1", {
    ...device,
    modelName: "Chromecast",
    videoOut: true,
  });

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockCast.loadCalls[0].server.receiverName).toBe(receiverName);
  expect(mockPlayer.remotePresented[0]).toMatchObject({
    targetName: device.friendlyName,
  });
});

// A resume prompt opened on the living room TV and confirmed after the session moved to the bedroom one: the press
// still names the living room, the load goes to the bedroom, which plays and is shown at its own quality.
test("uses the quality of the receiver the session is on, not the one the press named", async () => {
  setCastSession(mockCast, "session-1", {
    deviceId: "bedroom-tv",
    friendlyName: "Bedroom TV",
    modelName: "Google TV Streamer",
    videoOut: true,
  });
  store.set(settingsAtom, {
    remotePlaybackQuality: {
      byKind: { cast: "4 Mb/s" },
      byTarget: { [livingRoom.id]: "8 Mb/s", "bedroom-tv": "2 Mb/s" },
      known: [],
    },
  });

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockCast.loadCalls[0].server.maxBitrate).toBe(2_000_000);
  const shown = mockPlayer.remotePresented[0] as {
    tracks: { quality: { jellyfinIndex: number; selected: boolean }[] };
  };
  expect(
    shown.tracks.quality.find(({ selected }) => selected)?.jellyfinIndex,
  ).toBe(2_000_000);
});

// The receiver reports the playback to the server itself; a report from the phone would be a second session.
test("no playback report is sent for a remote play", async () => {
  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(api.mock.history.post).toEqual([]);
  // The segments are the only read, for the intro button.
  expect(
    api.mock.history.get.filter(({ url }) => !SEGMENTS.test(url ?? "")),
  ).toEqual([]);
});

test("a stale send presents nothing", async () => {
  const result = await playOnRemote(deps(), play, livingRoom, () => true);

  expect(result).toEqual({ status: "superseded" });
  expect(mockPlayer.remotePresented).toEqual([]);
  expect(mockPlayer.remoteUpdates).toEqual([]);
  expect(mockCast.loadCalls).toEqual([]);
});

// Review M10: a play chosen meanwhile that sends nothing to the TV (a Play from another client, a Next whose item could
// not be read) overtook the send after its screen opened. The screen showed an item the TV never got, with no error
// and no Play here; it goes with the play.
test("a send overtaken after its screen opened closes it and holds nothing", async () => {
  const { resolveMaxStreamingBitrate } = jest.requireMock(
    "@/utils/jellyfin/maxStreamingBitrate",
  );
  let stale = false;
  jest.mocked(resolveMaxStreamingBitrate).mockImplementationOnce(async () => {
    stale = true;
    return 30_000_000;
  });

  const result = await playOnRemote(deps(), play, livingRoom, () => stale);

  expect(result).toEqual({ status: "superseded" });
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockPlayer.dismissals).toBe(1);
  expect(store.get(remotePlayAtom)).toBeNull();
  expect(mockCast.loadCalls).toEqual([]);
});

// A newer send owns the screen: the one it overtook leaves it alone.
test("a send overtaken by a newer send leaves the screen to it", async () => {
  const { resolveMaxStreamingBitrate } = jest.requireMock(
    "@/utils/jellyfin/maxStreamingBitrate",
  );
  let newer: Promise<unknown> = Promise.resolve();
  jest.mocked(resolveMaxStreamingBitrate).mockImplementationOnce(async () => {
    mockPlayer.remoteUpdateAnswer = true;
    newer = playOnRemote(deps(), seriesPlay, livingRoom, fresh);
    await flush();
    return 30_000_000;
  });

  const result = await playOnRemote(deps(), play, livingRoom, fresh);
  await newer;

  expect(result).toEqual({ status: "superseded" });
  expect(mockPlayer.dismissals).toBe(0);
  expect(store.get(remotePlayAtom)?.play.item.Id).toBe("s1e1");
});

// Native answers each update as it finds the screen when called, the answers reaching JS once `answer` runs, and
// refuses a present over the open screen: one player at a time. `restore` puts the doubles back.
const holdScreenAnswers = () => {
  const { NativePlayerNativeModule } = jest.requireMock(
    "@/modules/mpv-player/src/NativePlayerModule",
  );
  const update = jest.mocked(NativePlayerNativeModule.updateRemotePlayer);
  const present = jest.mocked(NativePlayerNativeModule.presentRemotePlayer);
  const doubles = [
    update.getMockImplementation(),
    present.getMockImplementation(),
  ] as const;
  let answer: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  update.mockImplementation(async (config: unknown) => {
    const up = mockPlayer.remotePresented.length > 0;
    mockPlayer.remoteUpdates.push(config);
    await asked;
    return up;
  });
  present.mockImplementation(async (config: unknown) => {
    if (mockPlayer.remotePresented.length > 0)
      throw new Error("A player is already presented");
    mockPlayer.remotePresented.push(config);
  });
  return {
    answer: () => answer(),
    restore: () => {
      update.mockImplementation(doubles[0]);
      present.mockImplementation(doubles[1]);
    },
  };
};

// Review 33: two plays pressed before the screen was up both heard "none up" from native, the second present was
// refused and its catch dropped the play: the TV got nothing, the screen showed the first play. The screen is taken
// one send at a time, and a send a newer one overtook before it presents leaves the screen to it.
test("two plays pressed before the screen is up open it once, for the newer", async () => {
  const screen = holdScreenAnswers();
  const newer = { ...play, item: { ...episode, Id: "episode-2" } };
  try {
    const first = playOnRemote(deps(), play, livingRoom, fresh);
    await flush();
    const second = playOnRemote(deps(), newer, livingRoom, fresh);
    await flush();
    screen.answer();

    await expect(second).resolves.toEqual({ status: "loaded" });
    await expect(first).resolves.toEqual({ status: "superseded" });
  } finally {
    screen.restore();
  }
  expect(mockPlayer.remotePresented).toEqual([
    expect.objectContaining({
      metadata: expect.objectContaining({ itemId: "episode-2" }),
    }),
  ]);
  expect(store.get(remotePlayAtom)).toMatchObject({
    play: { item: { Id: "episode-2" } },
    loaded: true,
  });
  expect(mockCast.loadCalls.map(({ request }) => request.items[0]?.id)).toEqual(
    ["episode-2"],
  );
});

// A switch to another TV records no play choice: only the session read at the press may get the send.
test("a TV switched while Auto measures gets nothing", async () => {
  const { resolveMaxStreamingBitrate } = jest.requireMock(
    "@/utils/jellyfin/maxStreamingBitrate",
  );
  jest.mocked(resolveMaxStreamingBitrate).mockImplementationOnce(async () => {
    setCastSession(mockCast, "session-2");
    return 30_000_000;
  });

  const result = await playOnRemote(deps(), play, livingRoom, fresh);

  expect(result).toEqual({ status: "superseded" });
  expect(mockCast.loadCalls).toEqual([]);
});

// The series is read and shown after Auto's measure: a TV switched meanwhile got the load all the same.
test.each([
  ["while its series is read", "read"],
  ["while its list is shown", "shown"],
] as const)("a TV switched %s gets nothing", async (_when, at) => {
  const switchTv = () => setCastSession(mockCast, "session-2");
  api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(async () => {
    // Answered past the check made once Auto has measured.
    await flush();
    if (at === "read") switchTv();
    return [200, { Items: seriesOf(10) }];
  });
  // The double's own answer, put back after: implementations outlive a test.
  const { NativePlayerNativeModule } = jest.requireMock(
    "@/modules/mpv-player/src/NativePlayerModule",
  );
  const update = jest.mocked(NativePlayerNativeModule.updateRemotePlayer);
  const double = update.getMockImplementation();
  update.mockImplementation(async (config: { episodeList: unknown[] }) => {
    if (at === "shown" && config.episodeList.length > 0) switchTv();
    return (await double?.(config)) ?? false;
  });

  const result = await playOnRemote(
    deps(),
    seriesPlay,
    livingRoom,
    fresh,
  ).finally(() => update.mockImplementation(double));

  expect(result).toEqual({ status: "superseded" });
  expect(mockCast.loadCalls).toEqual([]);
});

// Review 34: a session that replaced the one checked between that check and the native load got the play. The load
// names the session it was checked against, and native refuses it for another one.
test("the load names the Cast session the send was checked against", async () => {
  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockCast.loadCalls.map(({ sessionId }) => sessionId)).toEqual([
    "session-1",
  ]);
});

// The refusal reads as the JS check would have: the screen shows an item the new session's TV never got, so it goes.
test("a load native refused for another session closes the screen and says nothing", async () => {
  mockCast.loadAnswer = {
    outcome: "notSent",
    error: CAST_OTHER_SESSION_ERROR_CODE,
  };

  const result = await playOnRemote(deps(), play, livingRoom, fresh);

  expect(result).toEqual({ status: "superseded" });
  expect(mockPlayer.remoteFailures).toEqual([]);
  expect(mockPlayer.dismissals).toBe(1);
  expect(store.get(remotePlayAtom)).toBeNull();
});

test("a send while the player is up updates it in place", async () => {
  mockPlayer.remoteUpdateAnswer = true;

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(mockPlayer.remoteUpdates).toHaveLength(1);
  expect(mockPlayer.remotePresented).toEqual([]);
});

// The screen opens on the neutral background; the artwork's color fades in once known, never waited for.
test("the tint follows once the artwork's color is known", async () => {
  jest.mocked(extractImageColor).mockResolvedValue("#1F6F8B");
  // An item's image URL needs its tag: an item with no primary image has no artwork to read a color from.
  const withArtwork = {
    ...play,
    item: { ...episode, ImageTags: { Primary: "primary-tag" } },
  };

  await playOnRemote(deps(), withArtwork, livingRoom, fresh);
  await flush();

  expect(mockPlayer.remoteTints).toEqual([remoteTint("#1F6F8B")]);
  expect(extractImageColor).toHaveBeenLastCalledWith(
    expect.stringContaining("primary-tag"),
    undefined,
    { vivid: true },
  );
});

// The TV went on in its list: the screen keeps the tint it shows until the new episode's is read, rather than going
// back to the neutral.
test("following the TV keeps the tint shown", async () => {
  jest.mocked(extractImageColor).mockResolvedValue("#1F6F8B");
  // The first episode has a primary image, so the screen shows its tint.
  const withArtwork = {
    ...play,
    item: { ...episode, ImageTags: { Primary: "primary-tag" } },
  };
  await playOnRemote(deps(), withArtwork, livingRoom, fresh);
  await flush();
  jest.mocked(extractImageColor).mockResolvedValue(null);
  api.mock
    .onGet(/\/Items\/episode-2/)
    .reply(200, { Id: "episode-2", Name: "Second", Type: "Episode" });
  mockPlayer.remoteUpdateAnswer = true;

  await followOnRemote(deps(), "episode-2", livingRoom, {
    ...mockCast.remotePlayback,
    itemId: "episode-2",
    phase: "playing",
  });

  const shown = mockPlayer.remoteUpdates.at(-1) as {
    metadata: { itemId: string };
    tint: unknown;
  };
  expect(shown.metadata.itemId).toBe("episode-2");
  expect(shown.tint).toEqual(remoteTint("#1F6F8B"));
});

// Refused natively (no remote engine for the session): no screen says it, so the caller does, and nothing loads.
test("a remote player that does not open leaves the failure to the caller", async () => {
  mockPlayer.remoteRefusal = new Error("No remote engine");

  const result = await playOnRemote(deps(), play, livingRoom, fresh);

  expect(result).toEqual({ status: "failed", message: "cast.output.failed" });
  expect(mockCast.loadCalls).toEqual([]);
  expect(mockPlayer.remoteFailures).toEqual([]);
  expect(store.get(remotePlayAtom)).toBeNull();
});

// iOS can tell JS the TV connected before the module holds its session: two SDK listeners write the two, the target's
// first. The way back of a failed Change sent at once and failed on a Chromecast it reached (bench, 05/12).
describe("a TV that just connected", () => {
  const OTHER_TV: CastDevice = {
    deviceId: "other-tv",
    friendlyName: "Bedroom TV",
    modelName: "Google TV Streamer",
    videoOut: true,
  };
  const sessionListeners = () => mockCast.listeners.onSessionEvent.length;
  let listenersBefore = 0;

  beforeEach(() => {
    setCastSession(mockCast, null);
    emitRemoteTarget(mockCast, castDoubleTarget("connected"));
    listenersBefore = sessionListeners();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("is sent to once its session started", async () => {
    const sent = playOnRemote(deps(), play, livingRoom, fresh);
    await flush();
    // Nothing opens or loads before the session is there.
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(mockCast.loadCalls).toEqual([]);
    setCastSession(mockCast, "session-1");
    emitCastSessionEvent(mockCast, "started");

    await expect(sent).resolves.toEqual({ status: "loaded" });
    expect(mockPlayer.remotePresented).toHaveLength(1);
    expect(mockCast.loadCalls).toHaveLength(1);
  });

  // Android throws on the read once the module lost its React context: develop's send said it as a failed load.
  test("says why when the session read throws, with nothing opened", async () => {
    const castModule = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    ) as { CastNative: { getCurrentSession: jest.Mock } };
    castModule.CastNative.getCurrentSession.mockImplementationOnce(() => {
      throw new Error("no React context");
    });

    await expect(
      playOnRemote(deps(), play, livingRoom, fresh),
    ).resolves.toEqual({ status: "failed", message: "cast.output.failed" });
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(mockCast.loadCalls).toEqual([]);
  });

  // Nothing opened: the caller says it, as for a screen refused.
  test("says why when its session never comes", async () => {
    jest.useFakeTimers();
    const sent = playOnRemote(deps(), play, livingRoom, fresh);
    await jest.advanceTimersByTimeAsync(CAST_CONNECTED_SESSION_WAIT_MS);

    await expect(sent).resolves.toEqual({
      status: "failed",
      message: "cast.output.failed",
    });
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(mockCast.loadCalls).toEqual([]);
    expect(sessionListeners()).toBe(listenersBefore);
  });

  // The wait ends at any session event: another TV taking the session meanwhile got the load (review of #2580).
  test.each([
    ["the target moved to another TV", OTHER_TV, undefined],
    ["the session started is another TV's", undefined, OTHER_TV],
  ])("sends nothing once %s", async (_name, targetTv, sessionTv) => {
    const sent = playOnRemote(deps(), play, livingRoom, fresh);
    await flush();
    if (targetTv)
      emitRemoteTarget(mockCast, castDoubleTarget("connected", targetTv));
    setCastSession(mockCast, "session-2", sessionTv);
    emitCastSessionEvent(mockCast, "started");

    await expect(sent).resolves.toEqual({
      status: "failed",
      message: "cast.output.failed",
    });
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(mockCast.loadCalls).toEqual([]);
  });

  test("does not wait for a session of another TV", async () => {
    emitRemoteTarget(mockCast, castDoubleTarget("connected", OTHER_TV));

    const result = await playOnRemote(deps(), play, livingRoom, fresh);

    expect(result).toEqual({ status: "failed", message: "cast.output.failed" });
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(sessionListeners()).toBe(listenersBefore);
  });
});

// The account changed while the remote player refused to open: the press is no longer this user's, nothing is said.
test("a remote player that does not open once the play went stale says nothing", async () => {
  mockPlayer.remoteRefusal = new Error("No remote engine");
  let reads = 0;
  // Fresh at the press, stale by the time the refusal comes back.
  const goneStale = () => reads++ > 0;

  const result = await playOnRemote(deps(), play, livingRoom, goneStale);

  expect(result).toEqual({ status: "superseded" });
  expect(mockCast.loadCalls).toEqual([]);
  expect(store.get(remotePlayAtom)).toBeNull();
});

const foreignFilm = {
  itemId: "other-server-item",
  title: "Foreign Film",
  imageUrl: "https://other.example/poster.jpg",
};

test("a send takes the screen from the foreign media it showed", async () => {
  store.set(remoteForeignAtom, foreignFilm);

  await playOnRemote(deps(), play, livingRoom, fresh);

  expect(store.get(remoteForeignAtom)).toBeNull();
});

// Opened on what the TV plays: the TV's list when it holds one, what comes after its last item, the TV's tracks.
test("an episode the TV plays opens the full player with its series", async () => {
  api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, {
    Items: seriesOf(10),
  });
  store.set(remoteForeignAtom, foreignFilm);
  const item = { ...seriesOf(10)[2], MediaSources: [{ Id: "source-1" }] };

  await showRemoteItem(deps(), item, livingRoom, {
    ...mockCast.remotePlayback,
    connected: true,
    phase: "playing",
    itemId: "s1e2",
    queueItemIds: ["s1e2", "s1e3"],
    positionSec: 60,
    audioIndex: 1,
    subtitleIndex: 3,
  });

  expect(mockPlayer.remotePresented).toHaveLength(1);
  const shown = mockPlayer.remotePresented[0] as {
    metadata: { itemId: string };
    episodeList: { itemId: string; isCurrent: boolean }[];
    nextEpisode: { itemId: string } | null;
    reduced?: boolean;
  };
  expect(shown.metadata.itemId).toBe("s1e2");
  expect(shown.reduced).toBeUndefined();
  expect(shown.episodeList.find((entry) => entry.isCurrent)?.itemId).toBe(
    "s1e2",
  );
  expect(shown.nextEpisode).toMatchObject({ itemId: "s1e4" });
  expect(store.get(remotePlayAtom)).toEqual({
    play: {
      item,
      positionTicks: 600_000_000,
      mediaSourceId: "source-1",
      audioIndex: 1,
      subtitleIndex: 3,
    },
    loaded: true,
    list: { itemIds: ["s1e2", "s1e3"], nextUpId: "s1e4" },
  });
  expect(store.get(remoteForeignAtom)).toBeNull();
});

test("a film the TV plays outside its list is the list alone, shown in place", async () => {
  mockPlayer.remoteUpdateAnswer = true;
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };

  await showRemoteItem(deps(), film, livingRoom, {
    ...mockCast.remotePlayback,
    connected: true,
    phase: "playing",
    itemId: "film-1",
    queueItemIds: ["s1e2", "s1e3"],
  });

  expect(mockPlayer.remotePresented).toEqual([]);
  const shown = mockPlayer.remoteUpdates.at(-1) as {
    episodeList: unknown[];
    nextEpisode: unknown;
    tracks: unknown;
  };
  expect(shown.episodeList).toEqual([]);
  expect(shown.nextEpisode).toBeNull();
  expect(shown.tracks).toBeNull();
  expect(store.get(remotePlayAtom)?.list).toEqual({
    itemIds: ["film-1"],
    nextUpId: null,
  });
});

test("foreign media opens the reduced player and drops the play shown", async () => {
  store.set(remotePlayAtom, { play, loaded: true });

  await showForeignOnRemote(deps(), foreignFilm, livingRoom);

  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockPlayer.remotePresented[0]).toMatchObject({
    reduced: true,
    targetName: "Living Room TV",
    metadata: { title: "Foreign Film", artworkUri: foreignFilm.imageUrl },
  });
  expect(store.get(remotePlayAtom)).toBeNull();
  expect(store.get(remoteForeignAtom)).toEqual(foreignFilm);
});

// Review 33's race where the screen opens on what the TV plays: the item, or foreign media, opening it while a newer
// send takes it presented a second time, refused. Each takes the screen in turn, and the older leaves it to the newer.
const tvPlays = (itemId: string) => ({
  ...mockCast.remotePlayback,
  connected: true,
  phase: "playing" as const,
  itemId,
});

test("a play pressed while the TV's item opens the screen opens it once, for the play", async () => {
  const screen = holdScreenAnswers();
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };
  try {
    const shown = showRemoteItem(deps(), film, livingRoom, tvPlays("film-1"));
    await flush();
    const sent = playOnRemote(deps(), play, livingRoom, fresh);
    await flush();
    screen.answer();

    await expect(sent).resolves.toEqual({ status: "loaded" });
    await expect(shown).resolves.toBeUndefined();
  } finally {
    screen.restore();
  }
  expect(mockPlayer.remotePresented).toEqual([
    expect.objectContaining({
      metadata: expect.objectContaining({ itemId: "episode-1" }),
    }),
  ]);
  expect(store.get(remotePlayAtom)).toMatchObject({
    play: { item: { Id: "episode-1" } },
    loaded: true,
  });
});

test("the TV's item shown while foreign media opens the screen opens it once, for the item", async () => {
  const screen = holdScreenAnswers();
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };
  try {
    const foreign = showForeignOnRemote(deps(), foreignFilm, livingRoom);
    await flush();
    const shown = showRemoteItem(deps(), film, livingRoom, tvPlays("film-1"));
    await flush();
    screen.answer();

    await expect(shown).resolves.toBeUndefined();
    await expect(foreign).resolves.toBeUndefined();
  } finally {
    screen.restore();
  }
  expect(mockPlayer.remotePresented).toEqual([
    expect.objectContaining({
      metadata: expect.objectContaining({ itemId: "film-1" }),
    }),
  ]);
  expect(store.get(remoteForeignAtom)).toBeNull();
  expect(store.get(remotePlayAtom)?.play.item.Id).toBe("film-1");
});

test("the item the TV plays comes with its intro to skip", async () => {
  anIntro();
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };

  await showRemoteItem(deps(), film, livingRoom, {
    ...mockCast.remotePlayback,
    connected: true,
    phase: "playing",
    itemId: "film-1",
  });
  await flush();

  // In place once read, on the screen it opened.
  expect((mockPlayer.remotePresented[0] as Shown).metadata.itemId).toBe(
    "film-1",
  );
  expect((mockPlayer.remoteUpdates.at(-1) as Shown).segments).toEqual([INTRO]);
});

test("a send gives the screen the item's segments once read", async () => {
  anIntro();
  mockPlayer.remoteUpdateAnswer = true;

  await playOnRemote(deps(), play, livingRoom, fresh);
  await flush();

  expect((mockPlayer.remoteUpdates.at(-1) as Shown).segments).toEqual([INTRO]);
});

// The segments are never waited for: a reply that lands after the load must not undo what the screen shows then.
const lateSegments = () => {
  let answer: (reply: [number, unknown]) => void = () => {};
  api.mock.onGet(SEGMENTS).reply(
    () =>
      new Promise<[number, unknown]>((resolve) => {
        answer = resolve;
      }),
  );
  return () =>
    answer([
      200,
      {
        Items: [
          {
            Type: "Intro",
            StartTicks: 5 * JELLYFIN_TICKS_PER_SECOND,
            EndTicks: 65 * JELLYFIN_TICKS_PER_SECOND,
          },
        ],
      },
    ]);
};

test("segments read after a failed load leave the failure on screen", async () => {
  const land = lateSegments();
  mockCast.loadAnswer = { outcome: "timedOut" };
  mockPlayer.remoteUpdateAnswer = true;
  await playOnRemote(deps(), play, livingRoom, fresh);
  const updates = mockPlayer.remoteUpdates.length;

  land();
  await flush();
  await flush();

  expect(mockPlayer.remoteUpdates).toHaveLength(updates);
});

test("segments read after a track change keep the track the TV took", async () => {
  const land = lateSegments();
  mockPlayer.remoteUpdateAnswer = true;
  const withTracks = {
    ...play,
    item: {
      ...episode,
      MediaSources: [
        {
          Id: "source-1",
          MediaStreams: [
            { Type: "Subtitle" as const, Index: 2 },
            { Type: "Subtitle" as const, Index: 3 },
          ],
        },
      ],
    },
  };
  await playOnRemote(deps(), withTracks, livingRoom, fresh);
  const held = store.get(remotePlayAtom);
  if (!held) throw new Error("no play held");
  store.set(remotePlayAtom, {
    ...held,
    play: { ...held.play, subtitleIndex: 3 },
  });

  land();
  await flush();
  await flush();

  const shown = mockPlayer.remoteUpdates.at(-1) as {
    segments: unknown[];
    tracks: { subtitles: { jellyfinIndex: number; selected?: boolean }[] };
  };
  expect(shown.segments).toEqual([INTRO]);
  expect(
    shown.tracks.subtitles
      .filter((row) => row.selected)
      .map((row) => row.jellyfinIndex),
  ).toEqual([3]);
});

test("the next item the TV plays brings its own segments", async () => {
  await playOnRemote(deps(), play, livingRoom, fresh);
  anIntro();
  api.mock
    .onGet(/\/Items\/episode-2/)
    .reply(200, { Id: "episode-2", Name: "Second", Type: "Episode" });
  mockPlayer.remoteUpdateAnswer = true;

  await followOnRemote(deps(), "episode-2", livingRoom, {
    ...mockCast.remotePlayback,
    itemId: "episode-2",
    phase: "playing",
  });
  await flush();

  const shown = mockPlayer.remoteUpdates.at(-1) as Shown;
  expect(shown.metadata.itemId).toBe("episode-2");
  expect(shown.segments).toEqual([INTRO]);
});

// Never waited for, as a send does not: on a server before 10.11 they are two reads, the intro plugin's after the
// segments endpoint, and the screen would keep the item before until both answer.
test("the screen follows the TV before the next item's segments are read", async () => {
  await playOnRemote(deps(), play, livingRoom, fresh);
  const land = lateSegments();
  api.mock
    .onGet(/\/Items\/episode-2/)
    .reply(200, { Id: "episode-2", Name: "Second", Type: "Episode" });
  mockPlayer.remoteUpdateAnswer = true;

  const following = followOnRemote(deps(), "episode-2", livingRoom, {
    ...mockCast.remotePlayback,
    itemId: "episode-2",
    phase: "playing",
  });
  for (let i = 0; i < 5; i++) await flush();
  expect((mockPlayer.remoteUpdates.at(-1) as Shown).metadata.itemId).toBe(
    "episode-2",
  );

  land();
  await following;
  for (let i = 0; i < 3; i++) await flush();
  const shown = mockPlayer.remoteUpdates.at(-1) as Shown;
  expect(shown.metadata.itemId).toBe("episode-2");
  expect(shown.segments).toEqual([INTRO]);
});

test("segments of an item the TV has left are not shown", async () => {
  await playOnRemote(deps(), play, livingRoom, fresh);
  const land = lateSegments();
  api.mock
    .onGet(/\/Items\/episode-2/)
    .reply(200, { Id: "episode-2", Name: "Second", Type: "Episode" });
  api.mock
    .onGet(/\/Items\/episode-3/)
    .reply(200, { Id: "episode-3", Name: "Third", Type: "Episode" });
  mockPlayer.remoteUpdateAnswer = true;
  const state = { ...mockCast.remotePlayback, phase: "playing" as const };

  await followOnRemote(deps(), "episode-2", livingRoom, {
    ...state,
    itemId: "episode-2",
  });
  // Its segments asked for, still unanswered, before the third episode's read answers at once.
  await flush();
  api.mock.onGet(SEGMENTS).reply(200, { Items: [] });
  await followOnRemote(deps(), "episode-3", livingRoom, {
    ...state,
    itemId: "episode-3",
  });
  // The second episode's land once the screen shows the third.
  land();
  for (let i = 0; i < 3; i++) await flush();

  const shown = mockPlayer.remoteUpdates.at(-1) as Shown;
  expect(shown.metadata.itemId).toBe("episode-3");
  expect(shown.segments).toEqual([]);
});

test("an item shown from the TV does not wait for its segments", async () => {
  mockPlayer.remoteUpdateAnswer = true;
  const land = lateSegments();
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };

  const showing = showRemoteItem(deps(), film, livingRoom, {
    ...mockCast.remotePlayback,
    connected: true,
    phase: "playing",
    itemId: "film-1",
    queueItemIds: [],
  });
  for (let i = 0; i < 5; i++) await flush();
  expect(
    (mockPlayer.remoteUpdates.at(-1) as Shown | undefined)?.metadata.itemId,
  ).toBe("film-1");

  land();
  await showing;
  for (let i = 0; i < 3; i++) await flush();
  expect((mockPlayer.remoteUpdates.at(-1) as Shown).segments).toEqual([INTRO]);
});

// A segment the user set to none is never shown, as in the local player. The outro the user keeps says the
// segments did arrive: an update that never came would pass on the intro alone.
test("the segments follow the user's skip modes", async () => {
  api.mock.onGet(SEGMENTS).reply(200, {
    Items: [
      {
        Type: "Intro",
        StartTicks: 5 * JELLYFIN_TICKS_PER_SECOND,
        EndTicks: 65 * JELLYFIN_TICKS_PER_SECOND,
      },
      {
        Type: "Outro",
        StartTicks: 5_000 * JELLYFIN_TICKS_PER_SECOND,
        EndTicks: 5_200 * JELLYFIN_TICKS_PER_SECOND,
      },
    ],
  });
  store.set(settingsAtom, { skipIntro: "none", skipOutro: "ask" } as never);
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };

  await showRemoteItem(deps(), film, livingRoom, {
    ...mockCast.remotePlayback,
    connected: true,
    phase: "playing",
    itemId: "film-1",
  });
  for (let i = 0; i < 3; i++) await flush();

  expect((mockPlayer.remoteUpdates.at(-1) as Shown).segments).toEqual([
    { type: "Outro", startSec: 5000, endSec: 5200, skipMode: "ask" },
  ]);
});

describe("a send where the panel fits", () => {
  const closedPanel = () => {
    store.set(playerPanelFitsAtom, true);
    store.set(playerPanelPinnedAtom, false);
  };

  test("the panel kept open: the remote opens", async () => {
    store.set(playerPanelFitsAtom, true);

    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(mockPlayer.remotePresented).toHaveLength(1);
    expect(store.get(remotePlayAtom)?.noScreen).toBeUndefined();
  });

  test("the panel closed: the TV plays, and no screen opens", async () => {
    closedPanel();

    await expect(
      playOnRemote(deps(), play, livingRoom, fresh),
    ).resolves.toEqual({ status: "loaded" });

    expect(mockPlayer.remotePresented).toHaveLength(0);
    expect(store.get(remotePlayAtom)).toMatchObject({
      loaded: true,
      noScreen: true,
    });
  });

  test("the panel closed, a remote up all the same: it takes the play", async () => {
    closedPanel();
    mockPlayer.remoteUpdateAnswer = true;

    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(store.get(remotePlayAtom)?.noScreen).toBeUndefined();
  });

  // Held as on its way, it would keep the mini player and Remote from opening what the TV plays next.
  test.each([
    ["for a play made here", "play"],
    ["as the TV took another", "tv"],
  ] as const)(
    "the panel closed, a send given up %s is let go",
    async (_label, by) => {
      closedPanel();
      let stale = false;
      if (by === "tv")
        jest
          .mocked(CastNative!.loadOnReceiver)
          .mockResolvedValueOnce({ outcome: "superseded" } as RemoteLoadResult);

      const { resolveMaxStreamingBitrate } = jest.requireMock(
        "@/utils/jellyfin/maxStreamingBitrate",
      );
      // Auto measures: the send is on its way.
      jest
        .mocked(resolveMaxStreamingBitrate)
        .mockImplementationOnce(async () => {
          stale = by === "play";
          return 30_000_000;
        });

      await expect(
        playOnRemote(deps(), play, livingRoom, () => stale),
      ).resolves.toEqual({ status: "superseded" });

      expect(store.get(remotePlayAtom)).toBeNull();
      // Whatever player is up is not this send's to close.
      expect(mockPlayer.dismissals).toBe(0);
    },
  );

  // The press finds a send on its way and leaves the screen to it.
  test.each([
    ["the remote opens once the TV took the film", false, 1],
    ["not over a player opened meanwhile", true, 0],
  ] as const)(
    "the panel asked back by a press during the send: %s",
    async (_label, playerUp, screens) => {
      closedPanel();
      const { resolveMaxStreamingBitrate } = jest.requireMock(
        "@/utils/jellyfin/maxStreamingBitrate",
      );
      jest
        .mocked(resolveMaxStreamingBitrate)
        .mockImplementationOnce(async () => {
          store.set(playerPanelPinnedAtom, true);
          mockPlayer.presentedAnswer = playerUp;
          return 30_000_000;
        });

      await expect(
        playOnRemote(deps(), play, livingRoom, fresh),
      ).resolves.toEqual({ status: "loaded" });

      expect(mockPlayer.remotePresented).toHaveLength(screens);
      expect(store.get(remotePlayAtom)).toMatchObject({ loaded: true });
      expect(store.get(remotePlayAtom)?.noScreen).toBe(
        playerUp ? true : undefined,
      );
    },
  );

  // No screen to say it on: the caller does, as for a screen that did not open.
  test("the panel closed, a load the TV does not start is the caller's to say", async () => {
    closedPanel();
    jest
      .mocked(CastNative!.loadOnReceiver)
      .mockResolvedValueOnce({ outcome: "timedOut" } as RemoteLoadResult);

    await expect(
      playOnRemote(deps(), play, livingRoom, fresh),
    ).resolves.toEqual({
      status: "failed",
      message: "player.remote_did_not_start",
      noScreen: true,
    });

    expect(mockPlayer.remoteFailures).toHaveLength(0);
    expect(store.get(remotePlayAtom)).toBeNull();
  });
});

describe("where the remote stands", () => {
  const PANEL = { place: "panel", closesToPanel: false };
  const film: BaseItemDto = { Id: "film-1", Name: "Film", Type: "Movie" };
  const stands = (config: unknown) => {
    const { place, closesToPanel } = config as Record<string, unknown>;
    return { place, closesToPanel };
  };
  const up = () => store.get(remotePanelUpAtom);

  beforeEach(() => {
    stubReactNative({ OS: "ios" });
    store.set(playerPanelFitsAtom, true);
  });

  test("a send opens it in the panel where one fits", async () => {
    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(stands(mockPlayer.remotePresented[0])).toEqual(PANEL);
    expect(up()).toBe(true);
  });

  test("full screen elsewhere", async () => {
    store.set(playerPanelFitsAtom, false);
    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(stands(mockPlayer.remotePresented[0])).toEqual({
      place: "fullScreen",
      closesToPanel: false,
    });
    expect(up()).toBe(false);
  });

  test("what the TV plays opens there too, this server's or another's", async () => {
    await showRemoteItem(deps(), film, livingRoom, {
      ...mockCast.remotePlayback,
      connected: true,
      phase: "playing",
      itemId: "film-1",
    });
    await showForeignOnRemote(
      deps(),
      { itemId: null, title: "Clip", imageUrl: null },
      livingRoom,
    );

    expect(mockPlayer.remotePresented.map(stands)).toEqual([PANEL, PANEL]);
  });

  // Any update sent without its place would put the panel full screen.
  test("every update keeps it where it stands", async () => {
    anIntro();
    await playOnRemote(deps(), play, livingRoom, fresh);
    mockPlayer.remoteUpdateAnswer = true;
    await flush();
    store.set(remotePanelUpAtom, false);
    store.set(playerPanelExpandedAtom, true);
    const before = mockPlayer.remoteUpdates.length;
    await showRemoteItem(deps(), film, livingRoom, {
      ...mockCast.remotePlayback,
      connected: true,
      phase: "playing",
      itemId: "film-1",
    });
    for (let i = 0; i < 3; i++) await flush();

    // The first asked whether a screen was up.
    const inPanel = mockPlayer.remoteUpdates.slice(1, before);
    expect(inPanel.length).toBeGreaterThan(0);
    for (const config of inPanel) expect(stands(config)).toEqual(PANEL);
    const expanded = mockPlayer.remoteUpdates.slice(before);
    expect(expanded.length).toBeGreaterThan(1);
    for (const config of expanded)
      expect(stands(config)).toEqual({
        place: "fullScreen",
        closesToPanel: true,
      });
  });

  test("a refusal leaves no panel", async () => {
    mockPlayer.remoteRefusal = new Error("refused");
    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(up()).toBe(false);
  });

  test("Android is told nothing of a place", async () => {
    stubReactNative({ OS: "android" });
    store.set(playerPanelFitsAtom, false);
    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(mockPlayer.remotePresented[0]).not.toHaveProperty("place");
    expect(mockPlayer.remotePresented[0]).not.toHaveProperty("closesToPanel");
  });

  // Native shows one player's screen at a time, and the page beside the panel stays in reach.
  test("a film sent over the music's panel takes its place", async () => {
    store.set(audioPlayerOpenAtom, true);
    let presentedAtDismissal = -1;
    jest
      .mocked(NativePlayerNativeModule!.dismissAudioPlayer)
      .mockImplementationOnce(async () => {
        presentedAtDismissal = mockPlayer.remotePresented.length;
      });
    await playOnRemote(deps(), play, livingRoom, fresh);

    expect(presentedAtDismissal).toBe(0);
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
    expect(mockPlayer.remotePresented).toHaveLength(1);
  });

  test("gone stale while the music's panel closes, nothing opens", async () => {
    store.set(audioPlayerOpenAtom, true);
    let stale = false;
    jest
      .mocked(NativePlayerNativeModule!.dismissAudioPlayer)
      .mockImplementationOnce(async () => {
        stale = true;
      });

    await expect(
      playOnRemote(deps(), play, livingRoom, () => stale),
    ).resolves.toEqual({ status: "superseded" });
    expect(mockPlayer.remotePresented).toHaveLength(0);
    expect(store.get(remotePlayAtom)).toBeNull();
  });
});

describe("a Play On device", () => {
  const tablet: RemoteTarget = {
    kind: "playon",
    id: "playon:tablet",
    name: "Kitchen Tablet",
    capabilities: { volume: true },
  };
  beforeEach(() => {
    setCastSession(mockCast, null);
    mockCast.remoteTarget = playOnDoubleTarget();
  });

  test("gets the play with no Cast session, no cap, and no quality to pick", async () => {
    await expect(playOnRemote(deps(), play, tablet, fresh)).resolves.toEqual({
      status: "loaded",
    });

    expect(mockCast.loadCalls).toHaveLength(1);
    const { server, request, sessionId } = mockCast.loadCalls[0];
    expect(sessionId).toBeNull();
    expect(server).not.toHaveProperty("maxBitrate");
    expect(request).toMatchObject({
      items: [{ id: "episode-1" }],
      startPositionTicks: 600_000_000,
      mediaSourceId: "source-1",
      audioStreamIndex: 1,
      subtitleStreamIndex: 2,
    });
    expect(mockPlayer.remotePresented[0]).toMatchObject({
      targetName: "Kitchen Tablet",
      tracks: { quality: [] },
    });
  });

  test("that did not start it is named in what the screen says", async () => {
    mockCast.loadAnswer = { outcome: "timedOut" };
    await expect(playOnRemote(deps(), play, tablet, fresh)).resolves.toEqual({
      status: "notStarted",
      message: "player.play_on_did_not_start",
    });
  });
});

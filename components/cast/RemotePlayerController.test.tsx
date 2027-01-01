import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client";
import { act, render, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert, type AlertButton, AppState } from "react-native";
import { NATIVE_AUTO_QUALITY_INDEX } from "@/constants/Bitrate";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  REMOTE_ITEM_REREAD_MS,
  REMOTE_PLAYER_REQUEST_HOLD_MS,
  REMOTE_SUBTITLE_POLL_ATTEMPTS,
  REMOTE_SUBTITLE_POLL_MS,
  REMOTE_TECHNICAL_INFO_REFRESH_MS,
} from "@/constants/RemotePlayer";
import {
  NO_REMOTE_PLAYBACK,
  NO_REMOTE_TARGET,
  type RemoteLoadResult,
  type RemotePlaybackState,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import type { NativePlayerDismissReason } from "@/modules/mpv-player/src/NativePlayerPresentation.types";
import {
  type CastDoubleState,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
  requestRemotePlayer,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  emitNativePlayerEvent,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { controlTablet, letGoOfTablet, tabletPlays } from "@/test-utils/playOn";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { choosePlay } from "@/utils/cast/playTarget";
import { NO_REMOTE_QUALITY } from "@/utils/cast/remoteQuality";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import {
  getSeriesTrackMemory,
  rememberSeriesTrack,
} from "@/utils/seriesTrackMemory";
import { RemotePlayerController } from "./RemotePlayerController";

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
jest.mock(
  "@/hooks/useAppRouter",
  () => require("@/test-utils/stubModules").appRouterModule,
);
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
let mockInGroup = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: mockInGroup }),
}));
const mockPlayMedia = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));
// Auto measures the link with a download: here it measures 30 Mb/s.
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => ({
  // A quality picked by hand is its own cap, as the real one answers.
  resolveMaxStreamingBitrate: jest.fn(
    async (_api: unknown, request: unknown) =>
      typeof request === "number" ? request : 30_000_000,
  ),
}));
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
}));

const livingRoom = {
  kind: "cast" as const,
  id: "4f0c2b9d8e7a6b5c4d3e2f1a0b9c8d7e",
  name: "Living Room TV",
  capabilities: { volume: true },
};
const connected: RemoteTargetState = {
  state: "connected",
  target: livingRoom,
  reconnecting: false,
  error: null,
  volume: 1,
  muted: false,
  errorCode: null,
  failedTarget: null,
};

const episode: BaseItemDto = {
  Id: "episode-1",
  Name: "Pilot",
  Type: "Episode",
  MediaType: "Video",
};
const play = {
  item: episode,
  positionTicks: 600_000_000,
  mediaSourceId: "source-1",
  audioIndex: 1,
  subtitleIndex: 2,
};

const store = getDefaultStore();
const signIn = () => {
  store.set(apiAtom, {
    basePath: "https://jellyfin.example.test",
    accessToken: "tok-123",
  } as Api);
  store.set(userAtom, { Id: "user-1" });
};
// The receiver takes the TV's own id as its DeviceId: without it, two TVs with the same name would be one device.
const envelope = {
  serverAddress: "https://jellyfin.example.test",
  accessToken: "tok-123",
  userId: "user-1",
  receiverName: "Living Room TV",
  receiverId: livingRoom.id,
};

beforeEach(() => {
  mockInGroup = false;
  mockCast = createCastDoubleState();
  mockCast.remoteTarget = connected;
  setCastSession(mockCast, "session-1");
  mockPlayer = createNativePlayerDoubleState();
  mockPlayMedia.mockClear();
  stubReactNative({ OS: "android" });
  store.set(remotePlayAtom, null);
  signIn();
});

// A release build too: the remote engine is made for every Cast session.
test("the controller gives native the server in every build", async () => {
  await render(<RemotePlayerController />);
  expect(mockCast.remoteServerCalls).toEqual([envelope]);
});

test("it clears the server on sign out", async () => {
  await render(<RemotePlayerController />);
  await act(async () => {
    store.set(apiAtom, null);
    store.set(userAtom, null);
  });
  expect(mockCast.remoteServerCalls.at(-1)).toBeNull();
});

// The receiver names its Jellyfin device from the envelope of every message: a new TV gets its own name.
test("another receiver gets the server again under its name", async () => {
  await render(<RemotePlayerController />);
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...connected,
      target: { ...livingRoom, id: "9a8b7c6d", name: "Bedroom TV" },
    });
  });
  expect(mockCast.remoteServerCalls.at(-1)).toMatchObject({
    receiverName: "Bedroom TV",
    receiverId: "9a8b7c6d",
  });
});

// A name with no Latin letter falls back to "Chromecast" and the end of the TV's id, as the load names it: a message
// named otherwise renames the receiver's device on the server, which the stop report then misses.
test.each([
  ["the server native holds", async () => {}, () => mockCast.remoteServerCalls],
  [
    "a quality change",
    () =>
      act(async () => {
        emitNativePlayerEvent(mockPlayer, "onQualitySelected", {
          bitrateValue: 4_000_000,
          positionSec: 30,
          remote: true,
        });
      }),
    () => mockCast.reloadCalls,
  ],
])(
  "a TV whose name is not Latin keeps its id in %s",
  async (_name, change, sent) => {
    mockCast.remoteTarget = {
      ...connected,
      target: { ...livingRoom, name: "Гостиная" },
    };
    await render(<RemotePlayerController />);
    await change();

    await waitFor(() =>
      expect(sent().at(-1)).toMatchObject({
        receiverName: "Chromecast 0b9c8d7e",
      }),
    );
  },
);

// A suspended session (the app in the background on iOS) has no session in JS, while the hub keeps its target
// reconnecting: the server must not change, or native drops the engine the open screen holds.
test("a suspended session keeps the server it had", async () => {
  await render(<RemotePlayerController />);
  await act(async () => {
    emitRemoteTarget(mockCast, {
      ...connected,
      state: "connecting",
      reconnecting: true,
    });
  });
  expect(mockCast.remoteServerCalls).toEqual([envelope]);
});

// Play here, under a failure: the screen closes, the TV is let go, and the phone plays from where the TV was. The item
// held may carry only the version sent (an item page's choice), so the player reads it again, as develop's notice let it.
test("Play here continues on the phone from the TV's position", async () => {
  store.set(remotePlayAtom, { play, loaded: true });
  await render(<RemotePlayerController />);

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onPlayHereRequested", {
      positionSec: 42,
      remote: true,
    });
  });

  expect(mockPlayer.dismissals).toBe(1);
  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      itemId: "episode-1",
      mediaSourceId: "source-1",
      audioIndex: 1,
      subtitleIndex: 2,
      playbackPositionTicks: 420_000_000,
      offline: false,
    }),
    { item: episode },
  );
  expect(store.get(remotePlayAtom)).toBeNull();
});

// A group joined while the failure is up owns what this phone plays: Play here then plays nothing.
test("Play here plays nothing once a SyncPlay group was joined with the failure up", async () => {
  store.set(remotePlayAtom, { play, loaded: true });
  const view = await render(<RemotePlayerController />);
  mockInGroup = true;
  await act(async () => view.rerender(<RemotePlayerController />));

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onPlayHereRequested", {
      positionSec: 42,
      remote: true,
    });
  });

  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// A send the TV never started has no TV position: the phone starts where the send asked.
test("Play here after a failed send starts where the send asked", async () => {
  store.set(remotePlayAtom, { play, loaded: false });
  await render(<RemotePlayerController />);

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onPlayHereRequested", {
      positionSec: 0,
      remote: true,
    });
  });

  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ playbackPositionTicks: 600_000_000 }),
    expect.anything(),
  );
});

// The receiver's error once the item plays (a transcode that fails ten minutes in): said on the screen.
test("an error after the load shows the failure", async () => {
  store.set(remotePlayAtom, { play, loaded: true });
  await render(<RemotePlayerController />);

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onError", {
      error: "playback_info_failed",
      remote: true,
    });
    emitNativePlayerEvent(mockPlayer, "onError", {
      error: "The receiver stopped on a playback error",
      remote: true,
    });
  });

  expect(mockPlayer.remoteFailures).toEqual([
    { message: "player.chromecast_playback_request_failed", canPlayHere: true },
    { message: "player.chromecast_playback_failed", canPlayHere: true },
  ]);
});

// A SyncPlay member's phone plays what the group plays: Play here would stop the TV and play nothing, as develop knew.
test("an error after the load in a SyncPlay group shows the failure without Play here", async () => {
  mockInGroup = true;
  store.set(remotePlayAtom, { play, loaded: true });
  await render(<RemotePlayerController />);

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onError", {
      error: "The receiver stopped on a playback error",
      remote: true,
    });
  });

  expect(mockPlayer.remoteFailures).toEqual([
    { message: "player.chromecast_playback_failed", canPlayHere: false },
  ]);
});

// Review 29: JS's failure for an engine error came back after the TV played again and stayed on. It goes back with the
// mark the error came with, which native drops once the TV loaded or played since.
test("an error's failure goes back with the mark the error came with", async () => {
  store.set(remotePlayAtom, { play, loaded: true });
  await render(<RemotePlayerController />);

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onError", {
      error: "The receiver stopped on a playback error",
      failureMark: 3,
      remote: true,
    });
  });

  expect(mockPlayer.remoteFailures).toEqual([
    {
      message: "player.chromecast_playback_failed",
      canPlayHere: true,
      mark: 3,
    },
  ]);
});

test("closing the player sends nothing to the TV", async () => {
  store.set(remotePlayAtom, { play, loaded: true });
  store.set(remoteForeignAtom, { itemId: null, title: "Clip", imageUrl: null });
  await render(<RemotePlayerController />);
  const sentBefore = mockCast.loadCalls.length;

  await act(async () => {
    emitNativePlayerEvent(mockPlayer, "onDismiss", {
      positionSec: 42,
      durationSec: 120,
      reason: "closeButton",
      remote: true,
    });
  });

  expect(store.get(remotePlayAtom)).toBeNull();
  expect(store.get(remoteForeignAtom)).toBeNull();
  expect(mockCast.loadCalls).toHaveLength(sentBefore);
  expect(mockCast.reloadCalls).toEqual([]);
  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The TV failing once the remote player closed: no screen says it any more, so the controller does, as develop's
// notice did, and offers to go on here from where the TV was.
describe("the TV failing once the remote player closed", () => {
  const failedThere: RemotePlaybackState = {
    ...NO_REMOTE_PLAYBACK,
    connected: true,
    phase: "stopped",
    itemId: "episode-1",
    positionSec: 42,
  };
  const alertButtons = (): AlertButton[] =>
    jest.mocked(Alert.alert).mock.calls[0]?.[2] ?? [];

  const closeThePlayer = async () => {
    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onDismiss", {
        positionSec: 42,
        durationSec: 1320,
        reason: "closeButton",
        remote: true,
      });
    });
  };
  const tvFails = async (state: RemotePlaybackState = failedThere) => {
    await act(async () => {
      emitCastEvent(mockCast, "onRemotePlaybackFailed", {
        error: "The receiver stopped on a playback error",
        state,
      });
    });
  };
  /** The screen showed `held` and closed: what the TV does next is not on screen. */
  const closedOn = async (held = { play, loaded: true }) => {
    store.set(remotePlayAtom, held);
    const view = await render(<RemotePlayerController />);
    await closeThePlayer();
    return view;
  };

  // The panel closed on a couched iPad, a send opens no screen.
  test("a send the TV took without a screen counts as one closed", async () => {
    store.set(remotePlayAtom, { play, loaded: false });
    await render(<RemotePlayerController />);
    await act(async () =>
      store.set(remotePlayAtom, { play, loaded: true, noScreen: true }),
    );
    expect(store.get(remotePlayAtom)).toBeNull();

    await tvFails();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  const originalState = Object.getOwnPropertyDescriptor(
    AppState,
    "currentState",
  );
  const appGoes = async (state: "active" | "background") => {
    Object.defineProperty(AppState, "currentState", {
      value: state,
      configurable: true,
    });
    await act(async () => emitAppState(state));
  };

  beforeEach(() => {
    Object.defineProperty(AppState, "currentState", {
      value: "active",
      configurable: true,
    });
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    jest.mocked(writeErrorLog).mockClear();
    jest.mocked(logAndCaptureError).mockClear();
  });
  afterEach(() => {
    jest.mocked(Alert.alert).mockRestore();
  });
  afterAll(() => {
    if (originalState)
      Object.defineProperty(AppState, "currentState", originalState);
  });

  test("it says so and offers to play it here", async () => {
    await closedOn();
    await tvFails();

    expect(Alert.alert).toHaveBeenCalledTimes(1);
    const [title, message] = jest.mocked(Alert.alert).mock.calls[0];
    expect(title).toBe("cast.output.receiver_failed_title");
    expect(message).toBe(
      "cast.output.receiver_failed cast.output.receiver_failed_play_here",
    );
    expect(alertButtons().map((button) => button.text)).toEqual([
      "common.ok",
      "player.play_here",
    ]);
    expect(jest.mocked(writeErrorLog)).toHaveBeenCalledTimes(1);
  });

  test("Play here lets the TV go and plays it here from where the TV was", async () => {
    await closedOn();
    await tvFails();

    await act(async () => alertButtons()[1].onPress?.());

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "episode-1",
        mediaSourceId: "source-1",
        audioIndex: 1,
        subtitleIndex: 2,
        playbackPositionTicks: 420_000_000,
        offline: false,
      }),
      { item: episode },
    );
  });

  test("a play here that fails is reported", async () => {
    mockPlayMedia.mockRejectedValueOnce(new Error("no stream"));
    await closedOn();
    await tvFails();

    await act(async () => alertButtons()[1].onPress?.());

    expect(jest.mocked(logAndCaptureError)).toHaveBeenCalledTimes(1);
  });

  // The alert stays up while something else happens: its Play here would then replace what plays.
  test.each([
    ["a later play was chosen", () => choosePlay()],
    ["another account signed in", () => store.set(userAtom, { Id: "user-2" })],
  ])(
    "Play here plays nothing once %s with the alert up",
    async (_label, change) => {
      await closedOn();
      await tvFails();
      await act(async () => change());

      await act(async () => alertButtons()[1].onPress?.());

      expect(mockPlayMedia).not.toHaveBeenCalled();
    },
  );

  test("Play here plays nothing once a SyncPlay group was joined with the alert up", async () => {
    const view = await closedOn();
    await tvFails();
    mockInGroup = true;
    await act(async () => view.rerender(<RemotePlayerController />));

    await act(async () => alertButtons()[1].onPress?.());

    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  // Old news: played here or elsewhere since, another account, the TV on something else, or nothing the phone held.
  test.each([
    [
      "a later play was chosen",
      async () => {
        choosePlay();
      },
    ],
    [
      "another account signed in",
      async () => store.set(userAtom, { Id: "user-2" }),
    ],
    [
      "the TV went on to another item",
      async () =>
        emitCastEvent(mockCast, "onRemotePlaybackChanged", {
          ...failedThere,
          phase: "playing",
          itemId: "episode-2",
        }),
    ],
    [
      "the TV took media of another sender",
      async () =>
        emitCastEvent(mockCast, "onRemotePlaybackChanged", {
          ...failedThere,
          phase: "playing",
          itemId: null,
          foreign: true,
        }),
    ],
  ])("it says nothing once %s", async (_label, change) => {
    await closedOn();
    await act(change);
    await tvFails();

    expect(Alert.alert).not.toHaveBeenCalled();
  });

  // The engine reports every failure while the TV is on the item: a queue window, a reload or a seek the receiver
  // refused leaves it playing. Only its stop on a playback error is the failure develop said (review of #2646).
  test.each([
    ["a queue window refused", "Invalid request"],
    ["a reload that timed out", "timed_out"],
    ["a seek out of range", "The position is out of the receiver's range"],
  ])("it says nothing of %s", async (_name, error) => {
    await closedOn();
    await act(async () => {
      emitCastEvent(mockCast, "onRemotePlaybackFailed", {
        error,
        state: { ...failedThere, phase: "playing" },
      });
    });
    expect(Alert.alert).not.toHaveBeenCalled();

    // The play is still the closed screen's: a stop on a playback error later is said.
    await tvFails();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  test("it says nothing of a failure on another item", async () => {
    await closedOn();
    await tvFails({ ...failedThere, itemId: "episode-2" });

    expect(Alert.alert).not.toHaveBeenCalled();
  });

  test("it says nothing when the screen held no play of the phone", async () => {
    store.set(remotePlayAtom, null);
    await render(<RemotePlayerController />);
    await closeThePlayer();
    await tvFails();

    expect(Alert.alert).not.toHaveBeenCalled();
  });

  // iOS's SDK drops the media from the status the TV stops on: the failure names no item.
  test("a failure that names no item is the play's", async () => {
    await closedOn();
    await tvFails({ ...failedThere, itemId: null });

    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  test("it says it once", async () => {
    await closedOn();
    await tvFails();
    await tvFails();

    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  // A member plays the group's video, and audio goes on in the music player: neither gets Play here.
  test.each([
    ["in a SyncPlay group", () => (mockInGroup = true), episode],
    [
      "for an audio item",
      () => {},
      { ...episode, MediaType: "Audio" } as BaseItemDto,
    ],
  ])("it only says so %s", async (_label, setUp, item) => {
    setUp();
    await closedOn({ play: { ...play, item }, loaded: true });
    await tvFails();

    const [, message] = jest.mocked(Alert.alert).mock.calls[0];
    expect(message).toBe("cast.output.receiver_failed");
    expect(alertButtons().map((button) => button.text)).toEqual(["common.ok"]);
  });

  // An alert asked for while the app is away is lost on Android: it waits for the app to be back.
  test("a failure while the app is away says so once it is back", async () => {
    await closedOn();
    await appGoes("background");
    await tvFails();

    expect(Alert.alert).not.toHaveBeenCalled();

    await appGoes("active");
    expect(Alert.alert).toHaveBeenCalledTimes(1);

    await appGoes("background");
    await appGoes("active");
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  test("a failure gone stale while the app was away says nothing", async () => {
    await closedOn();
    await appGoes("background");
    await tvFails();
    choosePlay();

    await appGoes("active");

    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

describe("moving between episodes from the remote player", () => {
  const series: BaseItemDto[] = Array.from({ length: 6 }, (_, index) => ({
    Id: `s1e${index}`,
    Name: `Episode ${index}`,
    Type: "Episode",
    MediaType: "Video",
    SeriesId: "series-1",
    IndexNumber: index + 1,
    RunTimeTicks: 22 * 60 * JELLYFIN_TICKS_PER_SECOND,
  }));
  // Each episode in English by default and in French: the language memory picks among them.
  const fullItem = (id: string) => ({
    ...series.find((entry) => entry.Id === id),
    MediaSources: [
      {
        Id: `source-${id}`,
        MediaStreams: [
          { Type: "Video", Index: 0 },
          { Type: "Audio", Index: 1, Language: "eng", IsDefault: true },
          { Type: "Audio", Index: 2, Language: "fra" },
        ],
      },
    ],
  });

  const serveSeries = () => {
    const api = makeApi();
    api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, {
      Items: series,
    });
    api.mock
      .onGet(/\/Items\/(s1e\d)/)
      .reply((config) => [
        200,
        fullItem(/\/Items\/(s1e\d)/.exec(config.url ?? "")?.[1] ?? ""),
      ]);
    store.set(apiAtom, api);
  };

  // The phone sent the first episode; the TV has since moved on to the third.
  const tvPlays = (itemId: string, queueItemIds = [itemId]) => {
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId,
      queueItemIds,
      playingIndex: queueItemIds.indexOf(itemId),
    };
  };

  beforeEach(() => {
    serveSeries();
    store.set(remotePlayAtom, {
      play: { item: series[0], positionTicks: 0 },
      loaded: true,
    });
    tvPlays("s1e2");
  });

  afterEach(() => store.set(settingsAtom, null as never));

  const sentIds = (index = 0) =>
    mockCast.loadCalls[index].request.items.map((item) => item.id);

  test("next sends the following episode with its own bounded list", async () => {
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 300,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    // From the TV's episode, not the one the phone sent: the list runs to the end of the series.
    expect(sentIds()).toEqual(["s1e3", "s1e4", "s1e5"]);
    expect(mockCast.loadCalls[0].request.startPositionTicks).toBe(0);
  });

  test("previous sends the episode before", async () => {
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onPreviousEpisodeRequested", {
        positionSec: 1,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(sentIds()[0]).toBe("s1e1");
    expect(mockCast.loadCalls[0].request.startPositionTicks).toBe(0);
  });

  test("choosing an episode in the list sends it from the start", async () => {
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onEpisodeSelected", {
        itemId: "s1e4",
        positionSec: 300,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(sentIds()).toEqual(["s1e4", "s1e5"]);
    expect(mockCast.loadCalls[0].request.startPositionTicks).toBe(0);
  });

  test("each send made by the phone carries the language remembered for the series", async () => {
    store.set(settingsAtom, { rememberAudioSelections: true } as never);
    rememberSeriesTrack("series-1", { audioLang: "fra" });
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 300,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(mockCast.loadCalls[0].request).toMatchObject({
      mediaSourceId: "source-s1e3",
      audioStreamIndex: 2,
    });
  });

  // The tracks the TV plays go on to the episode the phone sends, as the local player carries them to its next one:
  // fresher than the series memory, which they beat.
  test("each send made by the phone carries the tracks the TV plays", async () => {
    store.set(settingsAtom, {
      rememberAudioSelections: true,
      rememberSubtitleSelections: true,
    } as never);
    rememberSeriesTrack("series-1", { audioLang: "fra", subtitleLang: "off" });
    const withSubtitles = (id: string) => {
      const item = fullItem(id);
      const [source] = item.MediaSources;
      return {
        ...item,
        MediaSources: [
          {
            ...source,
            MediaStreams: [
              ...source.MediaStreams,
              { Type: "Subtitle", Index: 3, Language: "fra", Codec: "subrip" },
              { Type: "Subtitle", Index: 4, Language: "eng", Codec: "subrip" },
            ],
          },
        ],
      } as BaseItemDto;
    };
    const api = store.get(apiAtom) as unknown as ReturnType<typeof makeApi>;
    api.mock.resetHandlers();
    api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, { Items: series });
    api.mock
      .onGet(/\/Items\/(s1e\d)/)
      .reply((config) => [
        200,
        withSubtitles(/\/Items\/(s1e\d)/.exec(config.url ?? "")?.[1] ?? ""),
      ]);
    store.set(remotePlayAtom, {
      play: {
        item: withSubtitles("s1e2"),
        positionTicks: 0,
        mediaSourceId: "source-s1e2",
        audioIndex: 1,
        subtitleIndex: 4,
      },
      loaded: true,
    });
    mockCast.remotePlayback = {
      ...mockCast.remotePlayback,
      audioIndex: 1,
      subtitleIndex: 4,
    };
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 300,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(mockCast.loadCalls[0].request).toMatchObject({
      mediaSourceId: "source-s1e3",
      audioStreamIndex: 1,
      subtitleStreamIndex: 4,
    });
  });

  // The phone sent the first three episodes; the fourth comes after them.
  const sentList = {
    play: { item: series[0], positionTicks: 0 },
    loaded: true,
    list: { itemIds: ["s1e0", "s1e1", "s1e2"], nextUpId: "s1e3" },
  };

  const tvMovesTo = async (itemId: string) => {
    tvPlays(itemId, sentList.list.itemIds);
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });
  };

  type Shown = {
    metadata: { itemId: string; title: string };
    nextEpisode: { itemId: string } | null;
    episodeList: { itemId: string; isCurrent: boolean }[];
  };
  const lastShown = () => mockPlayer.remoteUpdates.at(-1) as Shown;

  test("when the TV moves to the next episode the player shows it", async () => {
    store.set(remotePlayAtom, sentList);
    tvPlays("s1e0", sentList.list.itemIds);
    await render(<RemotePlayerController />);

    await tvMovesTo("s1e1");

    await waitFor(() => expect(mockPlayer.remoteUpdates).toHaveLength(1));
    expect(lastShown().metadata).toMatchObject({
      itemId: "s1e1",
      title: "Episode 1",
    });
    expect(
      lastShown().episodeList.find((entry) => entry.isCurrent)?.itemId,
    ).toBe("s1e1");
    // Nothing is sent: the TV goes on with its list.
    expect(mockCast.loadCalls).toEqual([]);
    expect(store.get(remotePlayAtom)?.play.item.Id).toBe("s1e1");
  });

  test("the next up stays what comes after the list", async () => {
    store.set(remotePlayAtom, sentList);
    tvPlays("s1e0", sentList.list.itemIds);
    await render(<RemotePlayerController />);

    await tvMovesTo("s1e1");

    await waitFor(() => expect(mockPlayer.remoteUpdates).toHaveLength(1));
    expect(lastShown().nextEpisode).toMatchObject({ itemId: "s1e3" });
  });

  test("Continue sends the next up with a new bounded list", async () => {
    store.set(remotePlayAtom, sentList);
    // The list played out: the TV holds no item any more.
    tvPlays("s1e2", sentList.list.itemIds);
    mockCast.remotePlayback = {
      ...mockCast.remotePlayback,
      phase: "ended",
      itemId: null,
      playingIndex: -1,
    };
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "nextUp",
        positionSec: 0,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(sentIds()).toEqual(["s1e3", "s1e4", "s1e5"]);
    expect(mockCast.loadCalls[0].request.startPositionTicks).toBe(0);
  });

  test("next on the end card sends the episode after the one that ended", async () => {
    // The screen followed the TV to the last episode of the list, which then ended: the TV holds no item any more.
    store.set(remotePlayAtom, {
      ...sentList,
      play: { item: series[2], positionTicks: 0 },
    });
    tvPlays("s1e2", sentList.list.itemIds);
    mockCast.remotePlayback = {
      ...mockCast.remotePlayback,
      phase: "ended",
      itemId: null,
      playingIndex: -1,
    };
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 0,
        remote: true,
      });
    });

    await waitFor(() => expect(mockCast.loadCalls).toHaveLength(1));
    expect(sentIds()).toEqual(["s1e3", "s1e4", "s1e5"]);
  });

  test("the end of the series closes the player", async () => {
    // The last list ran to the end of the series: nothing comes after it, so the screen closes at its end.
    const toTheEnd = {
      ...sentList,
      play: { item: series[4], positionTicks: 0 },
      list: { itemIds: ["s1e4", "s1e5"], nextUpId: null },
    };
    store.set(remotePlayAtom, toTheEnd);
    tvPlays("s1e4", toTheEnd.list.itemIds);
    await render(<RemotePlayerController />);

    tvPlays("s1e5", toTheEnd.list.itemIds);
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });

    await waitFor(() => expect(mockPlayer.remoteUpdates).toHaveLength(1));
    expect(lastShown().metadata.itemId).toBe("s1e5");
    expect(lastShown().nextEpisode).toBeNull();
  });

  test("a playlist moves inside the receiver's queue", async () => {
    store.set(remotePlayAtom, {
      play: { item: { Id: "film-1", Type: "Movie" }, positionTicks: 0 },
      loaded: true,
    });
    tvPlays("film-1", ["film-1", "film-2"]);
    await render(<RemotePlayerController />);

    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onNextEpisodeRequested", {
        reason: "userTap",
        positionSec: 30,
        remote: true,
      });
      emitNativePlayerEvent(mockPlayer, "onPreviousEpisodeRequested", {
        positionSec: 1,
        remote: true,
      });
    });

    await waitFor(() =>
      expect(mockCast.skipCalls).toEqual(["next", "previous"]),
    );
    expect(mockCast.loadCalls).toEqual([]);
  });

  // Another sender, or the TV's own remote, changed what it plays: the screen asks the server again.
  describe("following what another sender plays", () => {
    const serve = (path: RegExp, status: number, body?: object) =>
      (store.get(apiAtom) as unknown as ReturnType<typeof makeApi>).mock
        .onGet(path)
        .reply(status, body);
    const tvChanges = async (state: Partial<RemotePlaybackState>) => {
      mockCast.remotePlayback = {
        ...NO_REMOTE_PLAYBACK,
        connected: true,
        phase: "playing",
        ...state,
      };
      await act(async () => {
        emitCastEvent(
          mockCast,
          "onRemotePlaybackChanged",
          mockCast.remotePlayback,
        );
      });
    };
    type Config = Shown & { reduced?: boolean; tracks: unknown };
    const lastConfig = () => mockPlayer.remoteUpdates.at(-1) as Config;
    const clip = {
      itemId: null,
      title: "Clip",
      imageUrl: "https://other.example/clip.jpg",
    };

    beforeEach(async () => {
      store.set(remotePlayAtom, sentList);
      tvPlays("s1e0", sentList.list.itemIds);
    });

    test("a change of item rebuilds the config from the server", async () => {
      serve(/\/Items\/film-1/, 200, {
        Id: "film-1",
        Name: "Film",
        Type: "Movie",
        MediaType: "Video",
      });
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "film-1", queueItemIds: ["film-1"] });

      await waitFor(() => expect(lastConfig()?.metadata.itemId).toBe("film-1"));
      // The episode list, what came next and the tracks of the episode are gone with it.
      expect(lastConfig().episodeList).toEqual([]);
      expect(lastConfig().nextEpisode).toBeNull();
      expect(lastConfig().tracks).toBeNull();
      expect(store.get(remotePlayAtom)?.list).toEqual({
        itemIds: ["film-1"],
        nextUpId: null,
      });
      expect(mockCast.loadCalls).toEqual([]);
    });

    test("a change to a foreign item reduces the open player", async () => {
      await render(<RemotePlayerController />);

      await tvChanges({ ...clip, foreign: true });

      await waitFor(() => expect(lastConfig()?.reduced).toBe(true));
      expect(lastConfig().metadata).toMatchObject({
        title: "Clip",
        artworkUri: clip.imageUrl,
      });
      expect(store.get(remotePlayAtom)).toBeNull();
      expect(store.get(remoteForeignAtom)).toEqual(clip);
    });

    test("the reduced player shows an item of this server the TV goes to", async () => {
      store.set(remotePlayAtom, null);
      store.set(remoteForeignAtom, clip);
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "s1e2", queueItemIds: ["s1e2"] });

      await waitFor(() => expect(lastConfig()?.metadata.itemId).toBe("s1e2"));
      expect(lastConfig().reduced).toBeUndefined();
      expect(store.get(remoteForeignAtom)).toBeNull();
      expect(store.get(remotePlayAtom)?.list).toEqual({
        itemIds: ["s1e2"],
        nextUpId: "s1e3",
      });
    });

    test("a send made while the server answers keeps the screen", async () => {
      let answer: (reply: [number, object]) => void = () => undefined;
      (store.get(apiAtom) as unknown as ReturnType<typeof makeApi>).mock
        .onGet(/\/Items\/film-1/)
        .reply(() => new Promise((resolve) => (answer = resolve)));
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "film-1", queueItemIds: ["film-1"] });
      // The phone sends meanwhile: its play owns the screen until the TV takes it.
      store.set(remotePlayAtom, { play, loaded: false });
      await act(async () => {
        answer([200, { Id: "film-1", Type: "Movie", MediaType: "Video" }]);
      });

      expect(mockPlayer.remoteUpdates).toEqual([]);
      expect(mockPlayer.remotePresented).toEqual([]);
      expect(store.get(remotePlayAtom)).toEqual({ play, loaded: false });
    });

    // The server answers a moment later: what it says lands on no screen, and a later change of the TV opens none.
    const answeredLater = (path: RegExp) => {
      let answer: (reply: [number, object]) => void = () => undefined;
      (store.get(apiAtom) as unknown as ReturnType<typeof makeApi>).mock
        .onGet(path)
        .reply(() => new Promise((resolve) => (answer = resolve)));
      return (body: object) =>
        act(async () => {
          answer([200, body]);
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
    };
    const closeScreen = async () => {
      await act(async () => {
        emitNativePlayerEvent(mockPlayer, "onDismiss", {
          positionSec: 42,
          durationSec: 120,
          reason: "closeButton",
          remote: true,
        });
      });
      // Gone: native has no remote screen to update.
      mockPlayer.remoteUpdateAnswer = false;
    };
    const film = {
      Id: "film-1",
      Name: "Film",
      Type: "Movie",
      MediaType: "Video",
    };

    // The server did not answer: the reduced player shows what the TV says, and the item is read again until it does.
    test("an item the server could not be asked about is read again a while later", async () => {
      jest.useFakeTimers({
        doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
      });
      try {
        (store.get(apiAtom) as unknown as ReturnType<typeof makeApi>).mock
          .onGet(/\/Items\/film-1/)
          .replyOnce(503)
          .onGet(/\/Items\/film-1/)
          .reply(200, film);
        await render(<RemotePlayerController />);

        await tvChanges({
          itemId: "film-1",
          queueItemIds: ["film-1"],
          title: "Film",
        });
        await waitFor(() => expect(lastConfig()?.reduced).toBe(true));
        expect(store.get(remoteForeignAtom)).toMatchObject({
          itemId: "film-1",
          unread: true,
        });

        await act(async () => {
          jest.advanceTimersByTime(REMOTE_ITEM_REREAD_MS);
        });

        await waitFor(() => expect(lastConfig()?.reduced).toBeUndefined());
        expect(lastConfig().metadata.itemId).toBe("film-1");
        expect(store.get(remoteForeignAtom)).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    test("closing the player while it follows the TV through the list leaves it closed", async () => {
      (
        store.get(apiAtom) as unknown as ReturnType<typeof makeApi>
      ).mock.resetHandlers();
      serve(/\/Shows\/series-1\/Episodes/, 200, { Items: series });
      const answer = answeredLater(/\/Items\/s1e1/);
      serve(/\/Items\/film-1/, 200, film);
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "s1e1", queueItemIds: sentList.list.itemIds });
      await closeScreen();
      await answer(fullItem("s1e1"));
      await tvChanges({ itemId: "film-1", queueItemIds: ["film-1"] });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });

      expect(store.get(remotePlayAtom)).toBeNull();
      expect(mockPlayer.remotePresented).toEqual([]);
    });

    test("closing the player while the server answers leaves it closed", async () => {
      const answer = answeredLater(/\/Items\/film-1/);
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "film-1", queueItemIds: ["film-1"] });
      await closeScreen();
      await answer(film);

      expect(mockPlayer.remotePresented).toEqual([]);
      expect(store.get(remotePlayAtom)).toBeNull();
    });

    // Held again, the play would read as the open screen's: music on the TV would close the player shown over it.
    test("closing the player while the TV loads a send holds nothing, and music on the TV closes no player", async () => {
      const loadOnReceiver = jest.requireMock(
        "@/modules/mpv-player/src/cast/CastModule",
      ).CastNative.loadOnReceiver as jest.Mock;
      let loaded: (result: { outcome: "loaded" }) => void = () => undefined;
      loadOnReceiver.mockImplementationOnce(
        () => new Promise((resolve) => (loaded = resolve)),
      );
      serve(/\/Items\/track-1/, 200, {
        Id: "track-1",
        Type: "Audio",
        MediaType: "Audio",
      });
      await render(<RemotePlayerController />);

      await act(async () => {
        emitNativePlayerEvent(mockPlayer, "onEpisodeSelected", {
          itemId: "s1e4",
          positionSec: 300,
          remote: true,
        });
      });
      await waitFor(() => expect(loadOnReceiver).toHaveBeenCalledTimes(1));
      await closeScreen();
      await act(async () => loaded({ outcome: "loaded" }));

      expect(store.get(remotePlayAtom)).toBeNull();
      await tvChanges({ itemId: "track-1", queueItemIds: ["track-1"] });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(mockPlayer.dismissals).toBe(0);
    });

    test("a change to music closes the remote player", async () => {
      serve(/\/Items\/track-1/, 200, {
        Id: "track-1",
        Type: "Audio",
        MediaType: "Audio",
      });
      await render(<RemotePlayerController />);

      await tvChanges({ itemId: "track-1", queueItemIds: ["track-1"] });

      await waitFor(() => expect(mockPlayer.dismissals).toBe(1));
      expect(store.get(remotePlayAtom)).toBeNull();
      expect(mockPlayer.remoteUpdates).toEqual([]);
    });
  });
});

describe("tracks and quality from the remote player", () => {
  const item: BaseItemDto = {
    Id: "t1e1",
    Name: "Pilot",
    Type: "Episode",
    MediaType: "Video",
    SeriesId: "series-9",
    MediaSources: [
      {
        Id: "source-t1",
        MediaStreams: [
          { Type: "Video", Index: 0 },
          { Type: "Audio", Index: 1, Language: "eng" },
          { Type: "Audio", Index: 2, Language: "fra" },
          { Type: "Subtitle", Index: 3, Language: "fra", Codec: "subrip" },
        ],
      },
    ],
  };
  const tvReports = (audioIndex: number, subtitleIndex: number) => {
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "t1e1",
      audioIndex,
      subtitleIndex,
    };
  };
  const choose = (kind: "audio" | "subtitle", jellyfinIndex: number) =>
    act(async () => {
      emitNativePlayerEvent(mockPlayer, "onTrackSelectionRequested", {
        kind,
        jellyfinIndex,
        positionSec: 30,
        remote: true,
      });
    });
  type Menus = {
    audio: { jellyfinIndex: number; selected?: boolean }[];
    subtitles: { jellyfinIndex: number; selected?: boolean }[];
    quality?: { jellyfinIndex: number; selected?: boolean }[];
  };
  const lastMenus = () => mockPlayer.trackMenuUpdates.at(-1) as Menus;
  const checked = (rows: { jellyfinIndex: number; selected?: boolean }[]) =>
    rows.filter((row) => row.selected).map((row) => row.jellyfinIndex);

  beforeEach(() => {
    store.set(remotePlayAtom, {
      play: {
        item,
        positionTicks: 0,
        mediaSourceId: "source-t1",
        audioIndex: 1,
        subtitleIndex: 3,
      },
      loaded: true,
    });
    tvReports(1, 3);
    store.set(settingsAtom, {
      rememberAudioSelections: true,
      rememberSubtitleSelections: true,
    } as never);
  });

  afterEach(() => store.set(settingsAtom, null as never));

  test("choosing an audio track sends its Jellyfin index to the TV", async () => {
    await render(<RemotePlayerController />);
    await choose("audio", 2);
    await waitFor(() =>
      expect(mockCast.trackCalls).toEqual([{ kind: "audio", index: 2 }]),
    );
  });

  test("the choice is remembered for the series", async () => {
    await render(<RemotePlayerController />);
    await choose("audio", 2);
    await waitFor(() =>
      expect(getSeriesTrackMemory("series-9")?.audioLang).toBe("fra"),
    );
  });

  // The rows wait for the TV: a choice it refused never shows checked.
  test("the menu follows what the TV reports", async () => {
    await render(<RemotePlayerController />);
    await choose("audio", 2);
    await waitFor(() => expect(mockCast.trackCalls).toHaveLength(1));
    expect(mockPlayer.trackMenuUpdates).toEqual([]);

    tvReports(2, 3);
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });

    await waitFor(() => expect(checked(lastMenus().audio)).toEqual([2]));
    expect(checked(lastMenus().subtitles)).toEqual([3]);
    expect(store.get(remotePlayAtom)?.play.audioIndex).toBe(2);
  });

  test("turning subtitles off sends minus one", async () => {
    await render(<RemotePlayerController />);
    await choose("subtitle", -1);
    await waitFor(() =>
      expect(mockCast.trackCalls).toEqual([{ kind: "subtitle", index: -1 }]),
    );
    expect(getSeriesTrackMemory("series-9")?.subtitleLang).toBe("off");
  });

  test("a track choice is remembered for the series it was made on, not the item that replaced it meanwhile", async () => {
    const { CastNative } = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    );
    (CastNative.setRemoteSubtitleTrack as jest.Mock).mockImplementationOnce(
      async (index: number) => {
        mockCast.trackCalls.push({ kind: "subtitle", index });
        store.set(remotePlayAtom, {
          play: {
            item: { ...item, Id: "other-1", SeriesId: "series-other" },
            positionTicks: 0,
            audioIndex: 1,
            subtitleIndex: 3,
          },
          loaded: true,
        });
      },
    );
    await render(<RemotePlayerController />);
    await choose("subtitle", -1);
    await waitFor(() => expect(mockCast.trackCalls).toHaveLength(1));

    expect(getSeriesTrackMemory("series-9")?.subtitleLang).toBe("off");
    expect(getSeriesTrackMemory("series-other")).toBeUndefined();
  });

  test("a quality change reloads the item under the new cap", async () => {
    await render(<RemotePlayerController />);
    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onQualitySelected", {
        bitrateValue: 4_000_000,
        positionSec: 30,
        remote: true,
      });
    });
    await waitFor(() =>
      expect(mockCast.reloadCalls).toEqual([
        { ...envelope, maxBitrate: 4_000_000 },
      ]),
    );
    expect(
      store.get(settingsAtom)?.remotePlaybackQuality?.byTarget[livingRoom.id],
    ).toBe("4 Mb/s");
    expect(checked(lastMenus().quality ?? [])).toEqual([4_000_000]);
  });

  const pickQuality = (bitrateValue: number) =>
    act(async () => {
      emitNativePlayerEvent(mockPlayer, "onQualitySelected", {
        bitrateValue,
        positionSec: 30,
        remote: true,
      });
    });
  test.each([
    ["timedOut", "player.remote_did_not_start"],
    ["failed", "player.chromecast_playback_request_failed"],
    ["notSent", "cast.output.failed"],
  ] as const)(
    "a %s quality reload leaves the last applied cap checked",
    async (outcome, message) => {
      await render(<RemotePlayerController />);
      await pickQuality(4_000_000);
      mockCast.reloadAnswer = { outcome, error: "playback_info_failed" };
      await pickQuality(2_000_000);

      expect(checked(lastMenus().quality ?? [])).toEqual([4_000_000]);
      expect(
        store.get(settingsAtom)?.remotePlaybackQuality?.byTarget[livingRoom.id],
      ).toBe("4 Mb/s");
      expect(mockPlayer.remoteFailures.at(-1)).toEqual({
        message,
        canPlayHere: true,
      });
    },
  );

  const reloadLater = () => {
    const { CastNative } = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    );
    const { promise, resolve } = Promise.withResolvers<RemoteLoadResult>();
    CastNative.reloadOnReceiver.mockReturnValueOnce(promise);
    return (outcome: RemoteLoadResult["outcome"]) =>
      act(async () => resolve({ outcome }));
  };

  test.each(["superseded", "loaded", "failed"] as const)(
    "a late %s result leaves the newer quality checked",
    async (outcome) => {
      const finish = reloadLater();
      await render(<RemotePlayerController />);
      await pickQuality(2_000_000);
      expect(mockPlayer.trackMenuUpdates).toEqual([]);
      await pickQuality(4_000_000);
      await finish(outcome);
      expect(checked(lastMenus().quality ?? [])).toEqual([4_000_000]);
      expect(mockPlayer.remoteFailures).toEqual([]);
    },
  );

  test("a failed queued pick keeps the quality the TV loaded while it waited", async () => {
    const first = reloadLater();
    const queued = reloadLater();
    await render(<RemotePlayerController />);
    await pickQuality(4_000_000);
    await pickQuality(2_000_000);
    await first("loaded");
    await queued("failed");
    expect(checked(lastMenus()?.quality ?? [])).toEqual([4_000_000]);
  });

  // Auto measures the link first: the answer comes when the test says.
  const measureLater = () => {
    let finish: (bitrate: number) => void = () => {};
    (
      jest.requireMock("@/utils/jellyfin/maxStreamingBitrate")
        .resolveMaxStreamingBitrate as jest.Mock
    ).mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    return (bitrate: number) => act(async () => finish(bitrate));
  };

  // The rows wait for the TV, as the tracks do: a quality it did not take is neither checked nor kept for it.
  test.each(["timedOut", "failed", "notSent"] as const)(
    "a quality the TV did not take (%s) is neither checked nor kept",
    async (outcome) => {
      mockCast.reloadAnswer = { outcome };
      await render(<RemotePlayerController />);

      await pickQuality(4_000_000);
      await waitFor(() => expect(mockCast.reloadCalls).toHaveLength(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(
        mockPlayer.trackMenuUpdates.map((menus) =>
          checked((menus as Menus).quality ?? []),
        ),
      ).not.toContainEqual([4_000_000]);
      expect(
        store.get(settingsAtom)?.remotePlaybackQuality?.byTarget?.[
          livingRoom.id
        ],
      ).toBeUndefined();
    },
  );

  test("a quality picked while Auto measures is the one the TV gets", async () => {
    const finish = measureLater();
    await render(<RemotePlayerController />);
    await pickQuality(NATIVE_AUTO_QUALITY_INDEX);
    await pickQuality(4_000_000);
    await waitFor(() =>
      expect(mockCast.reloadCalls).toEqual([
        { ...envelope, maxBitrate: 4_000_000 },
      ]),
    );
    await finish(30_000_000);
    expect(mockCast.reloadCalls).toEqual([
      { ...envelope, maxBitrate: 4_000_000 },
    ]);
    expect(checked(lastMenus().quality ?? [])).toEqual([4_000_000]);
  });

  test("closing the remote player while Auto measures sends nothing", async () => {
    const finish = measureLater();
    await render(<RemotePlayerController />);
    await pickQuality(NATIVE_AUTO_QUALITY_INDEX);
    const menus = mockPlayer.trackMenuUpdates.length;
    await act(async () => store.set(remotePlayAtom, null));
    await finish(30_000_000);
    expect(mockCast.reloadCalls).toEqual([]);
    expect(mockPlayer.trackMenuUpdates).toHaveLength(menus);
  });

  test("a quality the admin locked is not changed from the remote player", async () => {
    store.set(pluginSettingsAtom, {
      remotePlaybackQuality: { locked: true, value: NO_REMOTE_QUALITY },
    } as never);
    try {
      await render(<RemotePlayerController />);
      await pickQuality(4_000_000);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mockCast.reloadCalls).toEqual([]);
      expect(
        store.get(settingsAtom)?.remotePlaybackQuality?.byTarget[livingRoom.id],
      ).toBeUndefined();
    } finally {
      store.set(pluginSettingsAtom, undefined);
    }
  });

  test("a play without a media source id still remembers the series language", async () => {
    store.set(remotePlayAtom, {
      play: {
        item: { ...item, SeriesId: "series-no-source" },
        positionTicks: 0,
        audioIndex: 1,
        subtitleIndex: 3,
      },
      loaded: true,
    });
    await render(<RemotePlayerController />);
    await choose("audio", 2);
    await waitFor(() =>
      expect(getSeriesTrackMemory("series-no-source")?.audioLang).toBe("fra"),
    );
  });

  // The TV reports what it turned on while the play is on its way; nothing reports it again once it took it.
  test("the tracks the TV reported during the send show once it took the play", async () => {
    const sent = {
      item,
      positionTicks: 0,
      mediaSourceId: "source-t1",
      audioIndex: 1,
      subtitleIndex: -1,
    };
    store.set(remotePlayAtom, { play: sent, loaded: false });
    await render(<RemotePlayerController />);
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });
    await act(async () =>
      store.set(remotePlayAtom, { play: sent, loaded: true }),
    );
    await waitFor(() =>
      expect(store.get(remotePlayAtom)?.play.subtitleIndex).toBe(3),
    );
    expect(checked(lastMenus().subtitles)).toEqual([3]);
  });
});

describe("subtitles while the TV is muted", () => {
  const episode = (id: string, streams: object[]): BaseItemDto => ({
    Id: id,
    Name: id,
    Type: "Episode",
    MediaType: "Video",
    SeriesId: "series-m",
    MediaSources: [
      {
        Id: `source-${id}`,
        MediaStreams: [
          { Type: "Video", Index: 0 },
          { Type: "Audio", Index: 1, Language: "eng", IsDefault: true },
          ...streams,
        ],
      },
    ],
  });
  const text = {
    Type: "Subtitle",
    Index: 3,
    Language: "fre",
    Codec: "subrip",
    IsTextSubtitleStream: true,
  };
  const picture = {
    Type: "Subtitle",
    Index: 4,
    Language: "eng",
    Codec: "pgssub",
    IsTextSubtitleStream: false,
  };
  const shows = (item: BaseItemDto, subtitleIndex = -1) => {
    store.set(remotePlayAtom, {
      play: {
        item,
        positionTicks: 0,
        mediaSourceId: `source-${item.Id}`,
        audioIndex: 1,
        subtitleIndex,
      },
      loaded: true,
    });
  };
  const tvShows = async (
    itemId: string,
    subtitleIndex: number,
    phase: RemotePlaybackState["phase"] = "playing",
  ) => {
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase,
      itemId,
      audioIndex: 1,
      subtitleIndex,
    };
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });
  };
  const mute = async (muted: boolean) => {
    await act(async () => {
      emitRemoteTarget(mockCast, { ...connected, muted });
    });
  };
  const subtitleCalls = () =>
    mockCast.trackCalls
      .filter((call) => call.kind === "subtitle")
      .map((call) => call.index);

  beforeEach(() => {
    store.set(settingsAtom, {
      subtitlesOnMute: true,
      subtitlesOnMuteAllowRestart: false,
    } as never);
    shows(episode("m1", [text, picture]));
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "m1",
      audioIndex: 1,
    };
  });

  afterEach(() => store.set(settingsAtom, null as never));

  test("muting the TV turns on the subtitle the policy picks", async () => {
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
    expect(mockPlayer.notices).toEqual(["player.auto_subtitles_enabled"]);
  });

  test("the sound coming back turns it off again", async () => {
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
    await tvShows("m1", 3);
    await mute(false);
    await waitFor(() => expect(subtitleCalls()).toEqual([3, -1]));
  });

  test("a subtitle the user chose is left alone", async () => {
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
    await tvShows("m1", 3);
    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onTrackSelectionRequested", {
        kind: "subtitle",
        jellyfinIndex: 4,
        positionSec: 30,
        remote: true,
      });
    });
    await tvShows("m1", 4);
    await mute(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([3, 4]);
  });

  // A picture subtitle is burned into the picture by the server: turning it on plays the item again.
  test("a subtitle that would reload the stream is not turned on without the setting", async () => {
    shows(episode("m2", [picture]));
    mockCast.remotePlayback = { ...mockCast.remotePlayback, itemId: "m2" };
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() =>
      expect(mockPlayer.notices).toEqual([
        "player.auto_subtitles_restart_required",
      ]),
    );
    expect(subtitleCalls()).toEqual([]);
  });

  test("nothing happens with the setting off", async () => {
    store.set(settingsAtom, { subtitlesOnMute: false } as never);
    await render(<RemotePlayerController />);
    await mute(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
    expect(mockPlayer.notices).toEqual([]);
  });

  // A stopped TV takes no track: a mute then must not leave one waiting that never comes (review of #2641).
  test("a mute the stopped TV ignored does not keep a later mute from turning the subtitle on", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m1", -1, "stopped");
    await mute(true);
    await mute(false);
    await tvShows("m1", -1);
    const before = subtitleCalls().length;
    await mute(true);
    await waitFor(() => expect(subtitleCalls().slice(before)).toEqual([3]));
  });

  // Playing the stopped item again writes no new play: the TV starting to play is what lets the policy see the mute.
  test("a mute while the TV is stopped turns the subtitle on once it plays", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m1", -1, "stopped");
    await mute(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
    await tvShows("m1", -1);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
  });

  // The TV loading the next item before the screen follows it: the held play's tracks are not that item's.
  test("a mute missed between items is not applied to the next one with the last one's tracks", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m1", -1, "between");
    await mute(true);
    await tvShows("m3", -1, "loading");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
  });

  // The TV on the next item before the screen follows it: a mute then must not send the held item's track there.
  test("a mute while the TV plays another item waits for that item's play", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m3", -1);
    await mute(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
    await act(async () => {
      shows(episode("m3", [text]));
    });
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
  });

  // Playing a stopped item again reloads it while the receiver is still idle: native drops a track asked for then,
  // so the mute it missed applies once the TV plays (review of #2646).
  test("a mute the stopped TV missed waits for the replay to play, not to load", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m1", -1, "stopped");
    await mute(true);
    await tvShows("m1", -1, "loading");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
    await tvShows("m1", -1);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
  });

  test("a mute while the replay of a stopped item loads waits for it to play", async () => {
    await render(<RemotePlayerController />);
    await tvShows("m1", -1, "stopped");
    await tvShows("m1", -1, "loading");
    await mute(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(subtitleCalls()).toEqual([]);
    await tvShows("m1", -1);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
  });

  test("the sound back while the TV is stopped turns the subtitle off once it plays", async () => {
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
    await tvShows("m1", 3);
    await tvShows("m1", 3, "stopped");
    await mute(false);
    await tvShows("m1", 3);
    await waitFor(() => expect(subtitleCalls()).toEqual([3, -1]));
  });

  // The TV goes on to the next episode with the subtitle it had: it stays ours, and goes with the sound.
  test("the next episode keeps the subtitle while the TV stays muted", async () => {
    await render(<RemotePlayerController />);
    await mute(true);
    await waitFor(() => expect(subtitleCalls()).toEqual([3]));
    await tvShows("m1", 3);
    await act(async () => {
      shows(episode("m3", [text, picture]), 3);
    });
    await tvShows("m3", 3);
    expect(subtitleCalls()).toEqual([3]);
    await mute(false);
    await waitFor(() => expect(subtitleCalls()).toEqual([3, -1]));
  });
});

describe("technical info from the remote player", () => {
  const source: MediaSourceInfo = {
    Id: "source-1",
    Container: "mkv",
    MediaStreams: [{ Type: "Video", Index: 0, Codec: "hevc" }],
  };
  const receiverSession = {
    Client: "Chromecast",
    UserId: "user-1",
    DeviceName: "Living Room TV",
    NowPlayingItem: { Id: "episode-1" },
    PlayState: { PlayMethod: "Transcode" },
    TranscodingInfo: {
      VideoCodec: "h264",
      TranscodeReasons: ["ContainerBitrateExceedsLimit"],
    },
  };
  const SESSIONS = /\/Sessions/;
  let api = makeApi();
  const panel = (event: "onTechnicalInfoRequested" | "onTechnicalInfoClosed") =>
    act(async () => {
      emitNativePlayerEvent(mockPlayer, event, { remote: true });
    });

  beforeEach(() => {
    api = makeApi();
    api.mock.onGet(SESSIONS).reply(200, [receiverSession]);
    store.set(apiAtom, api);
    store.set(remotePlayAtom, {
      play: { ...play, item: { ...episode, MediaSources: [source] } },
      loaded: true,
    });
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "episode-1",
      playMethod: "Transcode",
    };
  });

  afterEach(() => jest.useRealTimers());

  test("the panel shows what the TV plays, as the server says", async () => {
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");

    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toHaveLength(1),
    );
    expect(mockPlayer.technicalInfoUpdates[0]).toEqual(
      expect.arrayContaining([
        { label: "player.technical_info.play_method", value: "Transcoding" },
        { label: "player.technical_info.video_codec", value: "H.264" },
        {
          label: "player.technical_info.transcode_reasons",
          value: "Bitrate exceeds limit",
        },
      ]),
    );
  });

  test("the panel reads the session of the Play On device itself", async () => {
    mockCast.remoteTarget = playOnDoubleTarget();
    await controlTablet(api, {
      ...tabletPlays({ Id: "episode-1" }, 0, { PlayMethod: "Transcode" }),
      TranscodingInfo: { VideoCodec: "av1" },
    });
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");

    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toHaveLength(1),
    );
    letGoOfTablet();
    expect(mockPlayer.technicalInfoUpdates[0]).toEqual(
      expect.arrayContaining([
        { label: "player.technical_info.video_codec", value: "AV1" },
      ]),
    );
  });

  // A name with no Latin letter reaches the receiver as the fallback with the end of the TV's id, as every sender
  // names it: the session is looked for under that same name.
  test("a TV whose name is not Latin still finds its session", async () => {
    mockCast.remoteTarget = {
      ...connected,
      target: { ...livingRoom, name: "Гостиная" },
    };
    api.mock
      .onGet(SESSIONS)
      .reply(200, [{ ...receiverSession, DeviceName: "Chromecast 0b9c8d7e" }]);
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");

    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates.at(-1)).toEqual(
        expect.arrayContaining([
          { label: "player.technical_info.video_codec", value: "H.264" },
        ]),
      ),
    );
  });

  test("no server session still shows the play method", async () => {
    api.mock.onGet(SESSIONS).reply(500);
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");

    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toEqual([
        [{ label: "player.technical_info.play_method", value: "Transcoding" }],
      ]),
    );
    // The local log is exported to public issues: the failed request's headers stay out of it.
    expect(jest.mocked(writeErrorLog)).toHaveBeenCalled();
    expect(JSON.stringify(jest.mocked(writeErrorLog).mock.calls)).not.toContain(
      api.accessToken,
    );
  });

  test("the lines stop refreshing when the panel closes", async () => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
    });
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");
    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toHaveLength(1),
    );
    await act(async () => {
      jest.advanceTimersByTime(REMOTE_TECHNICAL_INFO_REFRESH_MS);
    });
    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toHaveLength(2),
    );

    await panel("onTechnicalInfoClosed");
    await act(async () => {
      jest.advanceTimersByTime(REMOTE_TECHNICAL_INFO_REFRESH_MS * 3);
    });

    expect(mockPlayer.technicalInfoUpdates).toHaveLength(2);
  });

  test("a slow server is asked again only once it has answered", async () => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
    });
    let answer: (reply: [number, unknown]) => void = () => {};
    api.mock.onGet(SESSIONS).reply(
      () =>
        new Promise<[number, unknown]>((resolve) => {
          answer = resolve;
        }),
    );
    const asked = () =>
      api.mock.history.get.filter(({ url }) => SESSIONS.test(url ?? "")).length;
    await render(<RemotePlayerController />);
    await panel("onTechnicalInfoRequested");
    await waitFor(() => expect(asked()).toBe(1));

    await act(async () => {
      jest.advanceTimersByTime(REMOTE_TECHNICAL_INFO_REFRESH_MS * 3);
    });
    expect(asked()).toBe(1);

    await act(async () => {
      answer([200, [receiverSession]]);
    });
    await waitFor(() =>
      expect(mockPlayer.technicalInfoUpdates).toHaveLength(1),
    );
    await act(async () => {
      jest.advanceTimersByTime(REMOTE_TECHNICAL_INFO_REFRESH_MS);
    });
    await waitFor(() => expect(asked()).toBe(2));
  });
});

// The server searches and downloads; the TV plays the item again with the new subtitle. The phone has no file to add.
describe("subtitle search from the remote player", () => {
  const ITEM = /\/Items\/s1e1(\?|$)/;
  const SEARCH = /\/Items\/s1e1\/RemoteSearch\/Subtitles\/fre/;
  const DOWNLOAD = /\/Items\/s1e1\/RemoteSearch\/Subtitles\/r-1/;
  const streams = [
    { Type: "Video" as const, Index: 0 },
    { Type: "Audio" as const, Index: 1, Language: "eng" },
    { Type: "Subtitle" as const, Index: 2, Language: "eng", Codec: "subrip" },
  ];
  const item: BaseItemDto = {
    Id: "s1e1",
    Name: "Pilot",
    Type: "Episode",
    MediaType: "Video",
    MediaSources: [{ Id: "source-s1", MediaStreams: streams }],
  };
  // The item as the server lists it once the file is saved next to the media.
  const withFrench: BaseItemDto = {
    ...item,
    MediaSources: [
      {
        Id: "source-s1",
        MediaStreams: [
          ...streams,
          { Type: "Subtitle", Index: 3, Language: "fre", Codec: "subrip" },
        ],
      },
    ],
  };
  const found = [
    {
      Id: "r-1",
      Name: "Pilot.fr.srt",
      ProviderName: "Open Subtitles",
      Format: "srt",
      ThreeLetterISOLanguageName: "fre",
    },
  ];
  const result = expect.objectContaining({ id: "r-1", language: "fre" });
  let api = makeApi();
  const search = () =>
    act(async () => {
      emitNativePlayerEvent(mockPlayer, "onSubtitleSearchRequested", {
        language: "fre",
        remote: true,
      });
    });
  const download = async () => {
    await search();
    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates).toHaveLength(1),
    );
    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onSubtitleDownloadRequested", {
        resultId: "r-1",
        positionSec: 30,
        remote: true,
      });
    });
  };
  const poll = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await act(async () => {
        jest.advanceTimersByTime(REMOTE_SUBTITLE_POLL_MS);
      });
    }
  };

  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
    });
    api = makeApi();
    api.mock.onGet(SEARCH).reply(200, found);
    store.set(apiAtom, api);
    store.set(remotePlayAtom, {
      play: {
        item,
        positionTicks: 0,
        mediaSourceId: "source-s1",
        audioIndex: 1,
        subtitleIndex: 2,
      },
      loaded: true,
    });
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "s1e1",
      audioIndex: 1,
      subtitleIndex: 2,
    };
  });

  afterEach(() => jest.useRealTimers());

  test("a search answers with the server's results", async () => {
    await render(<RemotePlayerController />);
    await search();

    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates).toEqual([
        { status: "results", results: [result] },
      ]),
    );
  });

  test("a search the account may not make says so", async () => {
    api.mock.onGet(SEARCH).reply(403);
    await render(<RemotePlayerController />);
    await search();

    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates).toEqual([
        {
          status: "error",
          results: [],
          errorMessage: "player.subtitle_search_not_allowed",
        },
      ]),
    );
  });

  // Stopped from the TV, or a PlayNow it refused: the TV played nothing again, so the sheet does not say it did.
  test("a reload the TV did not play is no success", async () => {
    mockCast.reloadAnswer = {
      outcome: "notSent",
      error: "The receiver has no item of ours loaded to play again",
    };
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    await waitFor(() => expect(mockCast.reloadSubtitles).toEqual([3]));
    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates.at(-1)).toEqual({
        status: "results",
        results: [result],
        errorMessage: "player.subtitle_apply_failed",
      }),
    );
  });

  // Jellyfin lists external subtitles first, in file order, and numbers every stream again when it reads the item
  // again (10.11 and 13 on the bench): the saved file can take an index an older track had.
  test("a downloaded subtitle is found by its file, not by an index that was free", async () => {
    const external = (index: number, language: string, file: string) => ({
      Type: "Subtitle" as const,
      Index: index,
      Language: language,
      Codec: "subrip",
      IsExternal: true,
      Path: `/media/Show/${file}`,
    });
    const before: BaseItemDto = {
      ...item,
      MediaSources: [
        {
          Id: "source-s1",
          MediaStreams: [
            external(0, "jpn", "Pilot.ja.srt"),
            { Type: "Video", Index: 1 },
            { Type: "Audio", Index: 2, Language: "eng" },
            { Type: "Subtitle", Index: 3, Language: "fre", Codec: "subrip" },
          ],
        },
      ],
    };
    const after: BaseItemDto = {
      ...item,
      MediaSources: [
        {
          Id: "source-s1",
          MediaStreams: [
            external(0, "fre", "Pilot.fr.srt"),
            external(1, "jpn", "Pilot.ja.srt"),
            { Type: "Video", Index: 2 },
            { Type: "Audio", Index: 3, Language: "eng" },
            { Type: "Subtitle", Index: 4, Language: "fre", Codec: "subrip" },
          ],
        },
      ],
    };
    store.set(remotePlayAtom, {
      play: {
        item: before,
        positionTicks: 0,
        mediaSourceId: "source-s1",
        audioIndex: 2,
        subtitleIndex: -1,
      },
      loaded: true,
    });
    mockCast.remotePlayback = {
      ...mockCast.remotePlayback,
      audioIndex: 2,
      subtitleIndex: -1,
    };
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, after);
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    await waitFor(() => expect(mockCast.reloadSubtitles).toEqual([0]));
  });

  // The saved file goes first too, so every audio track takes a new index: the TV keeps the language it plays.
  test("a downloaded subtitle keeps the audio the TV plays, under its new index", async () => {
    const streams = (shift: number) => [
      { Type: "Video" as const, Index: shift },
      {
        Type: "Audio" as const,
        Index: shift + 1,
        Language: "eng",
        Codec: "aac",
      },
      {
        Type: "Audio" as const,
        Index: shift + 2,
        Language: "fre",
        Codec: "aac",
      },
    ];
    const before: BaseItemDto = {
      ...item,
      MediaSources: [{ Id: "source-s1", MediaStreams: streams(0) }],
    };
    const after: BaseItemDto = {
      ...item,
      MediaSources: [
        {
          Id: "source-s1",
          MediaStreams: [
            {
              Type: "Subtitle",
              Index: 0,
              Language: "fre",
              Codec: "subrip",
              IsExternal: true,
              Path: "/media/Show/Pilot.fr.srt",
            },
            ...streams(1),
          ],
        },
      ],
    };
    store.set(remotePlayAtom, {
      play: {
        item: before,
        positionTicks: 0,
        mediaSourceId: "source-s1",
        audioIndex: 2,
        subtitleIndex: -1,
      },
      loaded: true,
    });
    mockCast.remotePlayback = {
      ...mockCast.remotePlayback,
      audioIndex: 2,
      subtitleIndex: -1,
    };
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, after);
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    await waitFor(() => expect(mockCast.reloadSubtitles).toEqual([0]));
    expect(mockCast.reloadAudios).toEqual([3]);
  });

  // The reload names the TV as the load did: another name would make the receiver another device on the server.
  test("a downloaded subtitle reloads a TV whose name is not Latin under the load's name", async () => {
    mockCast.remoteTarget = {
      ...connected,
      target: { ...livingRoom, name: "Гостиная" },
    };
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    await waitFor(() => expect(mockCast.reloadSubtitles).toEqual([3]));
    expect(mockCast.reloadCalls[0].receiverName).toBe("Chromecast 0b9c8d7e");
  });

  test("a downloaded subtitle reloads the TV with it selected", async () => {
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    await waitFor(() => expect(mockCast.reloadSubtitles).toEqual([3]));
    // No cap named: the TV keeps the quality it plays at.
    expect(mockCast.reloadCalls).toEqual([
      {
        serverAddress: api.basePath,
        accessToken: api.accessToken,
        userId: "user-1",
        receiverName: "Living Room TV",
        receiverId: livingRoom.id,
      },
    ]);
    expect(mockPlayer.subtitleSearchUpdates.at(-1)).toEqual({
      status: "applied",
      results: [],
    });

    // The TV takes it: the menu lists the new subtitle, checked.
    mockCast.remotePlayback = { ...mockCast.remotePlayback, subtitleIndex: 3 };
    await act(async () => {
      emitCastEvent(
        mockCast,
        "onRemotePlaybackChanged",
        mockCast.remotePlayback,
      );
    });
    const subtitles = (
      mockPlayer.trackMenuUpdates.at(-1) as {
        subtitles: { jellyfinIndex: number; selected?: boolean }[];
      }
    ).subtitles;
    expect(subtitles.filter((row) => row.selected)).toEqual([
      expect.objectContaining({ jellyfinIndex: 3 }),
    ]);
  });

  // A device chooses only among the streams it read as it started the item: a track picked by index is not enough.
  test("a downloaded subtitle plays the item again on a Play On device", async () => {
    mockCast.remoteTarget = playOnDoubleTarget();
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await controlTablet(api, tabletPlays(item, 90, { AudioStreamIndex: 1 }));
    await render(<RemotePlayerController />);
    await download();
    await poll(1);

    const played = () =>
      api.mock.history.post
        .map(({ url = "" }) => new URL(url))
        .find(({ pathname }) => pathname.endsWith("/Playing"));
    await waitFor(() => expect(played()).toBeDefined());
    expect(Object.fromEntries(played()?.searchParams ?? [])).toMatchObject({
      itemIds: "s1e1",
      startPositionTicks: String(90 * JELLYFIN_TICKS_PER_SECOND),
      subtitleStreamIndex: "3",
    });
    expect(mockCast.reloadCalls).toEqual([]);
    letGoOfTablet();
  });

  test("a failed download says so and reloads nothing", async () => {
    api.mock.onPost(DOWNLOAD).reply(500);
    await render(<RemotePlayerController />);
    await download();

    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates.at(-1)).toEqual({
        status: "results",
        results: [result],
        errorMessage: "player.search_failed",
      }),
    );
    expect(mockCast.reloadCalls).toEqual([]);
    expect(jest.mocked(writeErrorLog)).toHaveBeenCalled();
    expect(JSON.stringify(jest.mocked(writeErrorLog).mock.calls)).not.toContain(
      api.accessToken,
    );
  });

  // The sheet shows the download in progress from the tap: an outcome always answers it.
  test("a download still polling when the remote player closes leaves the next player's sheet alone", async () => {
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await render(<RemotePlayerController />);
    await download();
    const before = mockPlayer.subtitleSearchUpdates.length;
    await act(async () => {
      emitNativePlayerEvent(mockPlayer, "onDismiss", {
        positionSec: 30,
        durationSec: 120,
        reason: "closeButton",
        remote: true,
      });
    });
    await poll(1);

    expect(mockPlayer.subtitleSearchUpdates).toHaveLength(before);
    expect(mockCast.reloadCalls).toEqual([]);
  });

  test("a download whose item the TV left says so and reloads nothing", async () => {
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, withFrench);
    await render(<RemotePlayerController />);
    await download();
    mockCast.remotePlayback = { ...mockCast.remotePlayback, itemId: "s1e2" };
    await poll(1);

    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates.at(-1)).toEqual({
        status: "results",
        results: [result],
        errorMessage: "player.subtitle_apply_failed",
      }),
    );
    expect(mockCast.reloadCalls).toEqual([]);
  });

  test("a subtitle the server never lists says so and reloads nothing", async () => {
    api.mock.onPost(DOWNLOAD).reply(204);
    api.mock.onGet(ITEM).reply(200, item);
    await render(<RemotePlayerController />);
    await download();
    await poll(REMOTE_SUBTITLE_POLL_ATTEMPTS);

    await waitFor(() =>
      expect(mockPlayer.subtitleSearchUpdates.at(-1)).toEqual({
        status: "results",
        results: [result],
        errorMessage: "player.subtitle_apply_failed",
      }),
    );
    expect(mockCast.reloadCalls).toEqual([]);
  });
});

// The Cast notification on Android and the local player's Remote on both ask native, which keeps the request.
describe("the remote player asked from outside the app's screens", () => {
  beforeEach(() => {
    // No remote screen up yet: it is presented, not updated.
    mockPlayer.remoteUpdateAnswer = false;
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      foreign: true,
      title: "Clip",
    };
  });
  const shownOnce = async () => {
    await waitFor(() => expect(mockPlayer.remotePresented).toHaveLength(1));
    expect(mockPlayer.remotePresented[0]).toMatchObject({
      reduced: true,
      metadata: { title: "Clip" },
    });
    // Taken: the event and the mount do not both open it.
    expect(mockCast.pendingRemotePlayerRequest).toBe(false);
  };

  test("a request from the notification opens the remote player", async () => {
    await render(<RemotePlayerController />);
    expect(mockPlayer.remotePresented).toEqual([]);

    await act(async () => requestRemotePlayer(mockCast));

    await shownOnce();
  });

  // The app started from the notification: the request was made before JS listened.
  test("a kept request opens the player at mount", async () => {
    mockCast.pendingRemotePlayerRequest = true;

    await render(<RemotePlayerController />);

    await shownOnce();
  });

  // Native kept the request while no JS listened (review M8): its wait counts from the request, not from the mount, or
  // a JS instance started much later opened the remote player by itself.
  test("a request native kept past the wait opens nothing at mount", async () => {
    mockCast.pendingRemotePlayerRequest = true;
    mockCast.pendingRemotePlayerRequestAgeMs =
      REMOTE_PLAYER_REQUEST_HOLD_MS + 1;

    await render(<RemotePlayerController />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockCast.pendingRemotePlayerRequest).toBe(false);
    expect(mockPlayer.remotePresented).toEqual([]);
  });

  // The app started from the notification resumes the Cast session after JS mounts: the request waits for it.
  test("a kept request waits for the TV's session", async () => {
    mockCast.remoteTarget = NO_REMOTE_TARGET;
    mockCast.pendingRemotePlayerRequest = true;
    await render(<RemotePlayerController />);
    // Taken at once: its wait counts from the request.
    expect(mockCast.pendingRemotePlayerRequest).toBe(false);

    await act(async () => emitRemoteTarget(mockCast, connected));

    await shownOnce();
  });

  // The hub names the TV while the session resumes (phase connecting), before what the TV plays is known: a request
  // taken then found nothing to show, and was gone once the TV reported its media.
  test("a kept request waits for what the TV plays", async () => {
    const tvPlays = mockCast.remotePlayback;
    mockCast.remoteTarget = {
      ...connected,
      state: "connecting",
      reconnecting: true,
    };
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      reconnecting: true,
    };
    mockCast.pendingRemotePlayerRequest = true;
    await render(<RemotePlayerController />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockPlayer.remotePresented).toEqual([]);

    mockCast.remoteTarget = connected;
    mockCast.remotePlayback = tvPlays;
    await act(async () => {
      emitRemoteTarget(mockCast, connected);
      emitCastEvent(mockCast, "onRemotePlaybackChanged", tvPlays);
    });

    await shownOnce();
  });

  // A TV that resumed with nothing to show kept the request for as long as its session lasted: media started there
  // later, by another sender, opened the remote player over whatever screen was up.
  test("a kept request lapses when the TV shows nothing in time", async () => {
    const tvPlays = mockCast.remotePlayback;
    mockCast.remotePlayback = { ...NO_REMOTE_PLAYBACK, connected: true };
    mockCast.pendingRemotePlayerRequest = true;
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      await render(<RemotePlayerController />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(mockCast.pendingRemotePlayerRequest).toBe(false);

      now.mockReturnValue(1_000 + REMOTE_PLAYER_REQUEST_HOLD_MS + 1);
      mockCast.remotePlayback = tvPlays;
      await act(async () => {
        emitCastEvent(mockCast, "onRemotePlaybackChanged", tvPlays);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(mockPlayer.remotePresented).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });

  // Remote tapped as the session dropped: the request waited with no time limit, and a connection much later, to
  // whatever the TV then played, opened the remote player by itself.
  test("a request made with no TV lapses like one the TV never answered", async () => {
    const tvPlays = mockCast.remotePlayback;
    mockCast.remoteTarget = NO_REMOTE_TARGET;
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      await render(<RemotePlayerController />);
      await act(async () => requestRemotePlayer(mockCast));

      now.mockReturnValue(1_000 + REMOTE_PLAYER_REQUEST_HOLD_MS + 1);
      mockCast.remoteTarget = connected;
      mockCast.remotePlayback = tvPlays;
      await act(async () => {
        emitRemoteTarget(mockCast, connected);
        emitCastEvent(mockCast, "onRemotePlaybackChanged", tvPlays);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(mockPlayer.remotePresented).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });

  test("a request made with no TV opens the player once the TV is back in time", async () => {
    mockCast.remoteTarget = NO_REMOTE_TARGET;
    await render(<RemotePlayerController />);
    await act(async () => requestRemotePlayer(mockCast));

    await act(async () => emitRemoteTarget(mockCast, connected));

    await shownOnce();
  });

  // The Cast notification while the local player is up: native refuses a remote player over it, every tap went to
  // Sentry. The local player stays, and the request is dropped rather than kept for its close.
  test("a request while the local player is up leaves it and reports nothing", async () => {
    mockPlayer.presentedAnswer = true;
    mockPlayer.remoteRefusal = new Error("A player is already presented");
    await render(<RemotePlayerController />);

    await act(async () => {
      requestRemotePlayer(mockCast);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(jest.mocked(logAndCaptureError)).not.toHaveBeenCalled();
    expect(mockPlayer.dismissals).toBe(0);
    expect(mockCast.pendingRemotePlayerRequest).toBe(false);
  });

  // Music paused on the phone, its screen up, and the notification of what the TV plays tapped.
  test("a request over the audio screen closes it and opens the remote player", async () => {
    mockPlayer.presentedAnswer = true;
    store.set(audioPlayerOpenAtom, true);
    await render(<RemotePlayerController />);

    await act(async () => requestRemotePlayer(mockCast));

    await shownOnce();
    expect(mockPlayer.audioDismissals).toBe(1);
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
  });
});

describe("the remote's panel on a couched iPad", () => {
  const askPlace = (place: "panel" | "fullScreen") =>
    act(async () =>
      emitNativePlayerEvent(mockPlayer, "onPlaceRequested", {
        place,
        remote: true,
      }),
    );
  const closes = (reason: NativePlayerDismissReason) =>
    act(async () =>
      emitNativePlayerEvent(mockPlayer, "onDismiss", {
        positionSec: 42,
        durationSec: 120,
        reason,
        remote: true,
      }),
    );
  const up = () => store.get(remotePanelUpAtom);
  const pinned = () => store.get(playerPanelPinnedAtom);

  beforeEach(async () => {
    stubReactNative({ OS: "ios" });
    store.set(playerPanelFitsAtom, true);
    store.set(playerPanelPinnedAtom, true);
    store.set(playerPanelExpandedAtom, false);
    store.set(remotePanelUpAtom, true);
    store.set(remotePlayAtom, { play, loaded: true });
    await render(<RemotePlayerController />);
  });
  afterEach(() => {
    store.set(playerPanelFitsAtom, false);
    store.set(remotePanelUpAtom, false);
  });

  test("it goes full screen and comes back, its config left alone", async () => {
    await askPlace("fullScreen");
    expect(mockPlayer.remotePlaces).toEqual([["fullScreen", true]]);
    expect([up(), store.get(playerPanelExpandedAtom)]).toEqual([false, true]);

    await askPlace("panel");
    expect(mockPlayer.remotePlaces.at(-1)).toEqual(["panel", false]);
    expect([up(), store.get(playerPanelExpandedAtom)]).toEqual([true, false]);
    // A whole config would clear a failure shown.
    expect(mockPlayer.remoteUpdates).toEqual([]);
  });

  test("the panel asked back where it no longer fits closes the remote", async () => {
    await askPlace("fullScreen");
    await act(async () => store.set(playerPanelFitsAtom, false));
    await askPlace("panel");
    expect(mockPlayer.dismissals).toBe(1);
    await closes("programmatic");

    expect(mockPlayer.remotePlaces).toEqual([["fullScreen", true]]);
    expect([up(), store.get(playerPanelExpandedAtom)]).toEqual([false, false]);
    expect(pinned()).toBe(true);
  });

  // A drag begun on the full screen can end while it slides away: the page would keep room for a panel that never comes.
  test("the panel asked back by a remote on its way out brings nothing", async () => {
    await askPlace("fullScreen");
    await closes("remoteEnded");
    await askPlace("panel");

    expect(up()).toBe(false);
    expect(mockPlayer.remotePlaces).toEqual([["fullScreen", true]]);
  });

  test("closed by hand, the panel stays closed", async () => {
    await closes("closeButton");

    expect([up(), pinned()]).toEqual([false, false]);
  });

  test.each(["programmatic", "remoteEnded", "remoteStopped"] as const)(
    "closed on %s, it may open again by itself",
    async (reason) => {
      await closes(reason);

      expect([up(), pinned()]).toEqual([false, true]);
    },
  );

  test("full screen closed by hand says nothing of the panel", async () => {
    store.set(remotePanelUpAtom, false);
    await closes("closeButton");

    expect(pinned()).toBe(true);
  });
});

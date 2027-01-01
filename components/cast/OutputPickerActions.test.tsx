import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert } from "react-native";
import {
  RECEIVER_ITEM_LOOKUP_TIMEOUT_MS,
  RECEIVER_STATUS_TIMEOUT_MS,
} from "@/constants/Cast";
import type {
  CastMediaStatus,
  OutputPickerAction,
} from "@/modules/mpv-player/src/cast";
import { NO_REMOTE_PLAYBACK } from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import {
  controlTablet,
  letGoOfTablet,
  listed,
  tabletPlays,
} from "@/test-utils/playOn";
import { appRouter } from "@/test-utils/stubModules";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { choosePlay } from "@/utils/cast/playTarget";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { OutputPickerActions } from "./OutputPickerActions";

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
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://server" }),
    userAtom: atom({ Id: "user-1" }),
  };
});
// The remote player's tint reads the artwork natively.
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
// The user's own settings, and the effective ones with the admin's locks: two values, so a test can tell them apart.
jest.mock("@/utils/atoms/settings", () => {
  const { atom } = jest.requireActual("jotai");
  return { settingsAtom: atom(null), effectiveSettingsAtom: atom({}) };
});
let mockSyncPlayEnabled = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: mockSyncPlayEnabled }),
}));
const mockPlayMedia = jest.fn(async (..._args: unknown[]) => true);
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));
const mockGetUserItemData = jest.fn();
jest.mock("@/utils/jellyfin/user-library/getUserItemData", () => ({
  getUserItemData: (...args: unknown[]) => mockGetUserItemData(...args),
}));

beforeEach(() => {
  mockCast = createCastDoubleState();
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
  appRouter.push.mockClear();
  mockSyncPlayEnabled = false;
  getDefaultStore().set(settingsAtom, null);
  getDefaultStore().set(effectiveSettingsAtom as never, {} as never);
  mockPlayMedia.mockClear();
  jest.mocked(CastNative!.requestMediaStatus).mockClear();
  // The same spy comes back on every spyOn: its calls are cleared, or one test's alert answers for the next.
  jest
    .spyOn(Alert, "alert")
    .mockReset()
    .mockImplementation(() => undefined);
  mockGetUserItemData.mockReset();
  jest.mocked(logAndCaptureError).mockClear();
  jest.mocked(writeErrorLog).mockClear();
  getDefaultStore().set(userAtom, { Id: "user-1" } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const episode = { Id: "item-1", Type: "Episode", MediaType: "Video" };

const receiverPlaying = (
  customData: Record<string, unknown>,
): CastMediaStatus => ({
  playerState: "playing",
  currentItemId: 1,
  streamPosition: 125.5,
  playbackRate: 1,
  volume: 1,
  isMuted: false,
  mediaInfo: { contentId: null, customData, metadata: null },
  customData: null,
});

// Any string, as a later native build could send one this build does not know.
const sheetAnswers = async (action: string) => {
  await act(async () =>
    emitCastEvent(mockCast, "onOutputPickerAction", {
      action: action as OutputPickerAction,
    }),
  );
};

const continueHereFromTheSheet = async () => {
  await render(<OutputPickerActions />);
  await sheetAnswers("playHere");
};

// Mounted once for the app, it answers each action once, whichever button opened the sheet. A release build too:
// the SDK's controls are gone.
test("Remote opens the remote player", async () => {
  mockCast.remoteTarget = castDoubleTarget("connected");
  mockCast.remotePlayback = {
    ...NO_REMOTE_PLAYBACK,
    connected: true,
    phase: "playing",
    foreign: true,
    title: "Clip",
  };
  await render(<OutputPickerActions />);

  await sheetAnswers("remote");

  expect(mockCast.dialogs).toEqual([]);
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockPlayer.remotePresented[0]).toMatchObject({
    reduced: true,
    metadata: { title: "Clip" },
  });
});

describe("Remote on a connected TV", () => {
  beforeEach(() => {
    mockCast.remoteTarget = castDoubleTarget("connected");
    // A screen an earlier test opened left its play in the store.
    getDefaultStore().set(remotePlayAtom, null);
    getDefaultStore().set(remoteForeignAtom, null);
  });
  afterEach(() => {
    getDefaultStore().set(apiAtom, { basePath: "http://server" } as never);
    getDefaultStore().set(audioPlayerOpenAtom, false);
  });

  test("Remote on music opens the audio screen", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Items\/track-1/)
      .reply(200, { Id: "track-1", Type: "Audio", MediaType: "Audio" });
    getDefaultStore().set(apiAtom, api as never);
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "track-1",
    };
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");

    expect(getDefaultStore().get(audioPlayerOpenAtom)).toBe(true);
    expect(appRouter.push).not.toHaveBeenCalled();
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(mockCast.dialogs).toEqual([]);
  });

  test("a second Remote while one opens asks nothing more", async () => {
    const api = makeApi();
    let answer: () => void = () => undefined;
    api.mock.onGet(/\/Items\/film-1/).reply(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve([200, { Id: "film-1", Type: "Movie", MediaType: "Video" }]);
        }),
    );
    // Read with the item for the intro button, once the screen opens.
    api.mock.onGet(/\/MediaSegments\//).reply(200, { Items: [] });
    getDefaultStore().set(apiAtom, api as never);
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "film-1",
    };
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");
    await sheetAnswers("remote");
    await act(async () => answer());

    expect(
      api.mock.history.get.filter(({ url }) => url?.includes("/Items/film-1")),
    ).toHaveLength(1);
    expect(mockPlayer.remotePresented).toHaveLength(1);
  });

  // The local player in picture in picture, say: native refuses the remote player over it, which only went to the log.
  test("Remote while another player is up says so", async () => {
    mockPlayer.presentedAnswer = true;
    mockPlayer.remoteRefusal = new Error("A player is already presented");
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      foreign: true,
      title: "Clip",
    };
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");

    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.remote",
      "cast.output.remote_player_busy",
    );
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(jest.mocked(logAndCaptureError)).not.toHaveBeenCalled();
  });

  // The player up is the remote one: it shows the TV already.
  test("Remote while the remote player is up says nothing", async () => {
    mockPlayer.presentedAnswer = true;
    getDefaultStore().set(remoteForeignAtom, {
      itemId: null,
      title: "Clip",
      imageUrl: null,
    });
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");

    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockPlayer.remotePresented).toEqual([]);
  });

  // The audio screen is a native player too, but it gives way to the remote.
  test("Remote over the audio screen opens the remote player", async () => {
    mockPlayer.presentedAnswer = true;
    getDefaultStore().set(audioPlayerOpenAtom, true);
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      foreign: true,
      title: "Clip",
    };
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");

    expect(Alert.alert).not.toHaveBeenCalled();
    expect(getDefaultStore().get(audioPlayerOpenAtom)).toBe(false);
    expect(mockPlayer.remotePresented).toHaveLength(1);
  });

  test("Remote on a TV that plays nothing says so", async () => {
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "none",
    };
    await render(<OutputPickerActions />);

    await sheetAnswers("remote");

    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.remote",
      "cast.output.remote_nothing_playing",
    );
    expect(mockPlayer.remotePresented).toEqual([]);
  });
});

// An action this build does not know (a later sheet's, or none) is left alone rather than taken for the remote.
test("an action the app does not know does nothing", async () => {
  await render(<OutputPickerActions />);
  await sheetAnswers("queue");
  expect(mockCast.dialogs).toEqual([]);
  expect(mockCast.disconnectCalls).toEqual([]);
  expect(CastNative!.requestMediaStatus).not.toHaveBeenCalled();
});

// The receiver forgets its item once stopped: it is read first, then stopped, and the phone plays it from there.
test("continue here stops the receiver, then plays here where it was", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    mediaSourceId: "source-1",
    audioStreamIndex: 2,
    subtitleStreamIndex: 3,
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue(episode);
  const stopsBeforePlay: number[] = [];
  mockPlayMedia.mockImplementationOnce(async () => {
    stopsBeforePlay.push(mockCast.disconnectCalls.length);
    return true;
  });

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(stopsBeforePlay).toEqual([1]);
  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      itemId: "item-1",
      mediaSourceId: "source-1",
      audioIndex: 2,
      subtitleIndex: 3,
      playbackPositionTicks: 1_255_000_000,
      offline: false,
    }),
    expect.objectContaining({
      item: expect.objectContaining({ Id: "item-1" }),
    }),
  );
});

// The status held is the receiver's last report, which falls behind while it plays on (bench, 05/11: 19 s): the
// phone asks the receiver where it is now.
test("continue here goes on from where the receiver says it is when asked", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockCast.freshMediaStatus = {
    ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
    streamPosition: 177,
    approximateStreamPosition: 177.4,
  };
  mockGetUserItemData.mockResolvedValue(episode);

  await continueHereFromTheSheet();

  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ playbackPositionTicks: 1_774_000_000 }),
    expect.anything(),
  );
});

// The receiver plays on while its item is looked up: where it is is read again right before it stops.
test("continue here goes on from where the receiver is when it stops", async () => {
  mockCast.freshMediaStatus = {
    ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
    approximateStreamPosition: 177.4,
  };
  mockGetUserItemData.mockImplementation(async () => {
    mockCast.mediaStatus = {
      ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
      approximateStreamPosition: 180.4,
    };
    return episode;
  });

  await continueHereFromTheSheet();

  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ playbackPositionTicks: 1_804_000_000 }),
    expect.anything(),
  );
});

describe("continue here from a Play On device", () => {
  const film = { Id: "item-1", Type: "Movie", MediaType: "Video" };
  const api = makeApi();
  beforeEach(async () => {
    mockCast.session = null;
    mockCast.remoteTarget = playOnDoubleTarget();
    getDefaultStore().set(apiAtom, api as never);
    mockGetUserItemData.mockResolvedValue(film);
    api.mock.reset();
    await controlTablet(
      api,
      tabletPlays(film as never, 30, {
        MediaSourceId: "version-2",
        AudioStreamIndex: 1,
        SubtitleStreamIndex: -1,
      }),
    );
  });
  afterEach(() => {
    letGoOfTablet();
    getDefaultStore().set(apiAtom, { basePath: "http://server" } as never);
  });

  test("goes on from where the device is now, and stops it", async () => {
    listed.session = tabletPlays(film as never, 75, {
      MediaSourceId: "version-2",
      AudioStreamIndex: 1,
      SubtitleStreamIndex: -1,
    });
    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "item-1",
        mediaSourceId: "version-2",
        audioIndex: 1,
        subtitleIndex: -1,
        playbackPositionTicks: 750_000_000,
      }),
      expect.anything(),
    );
  });

  test("a server that does not answer leaves it playing, and says so", async () => {
    api.mock.reset();
    api.mock.onGet(/\/Sessions/).networkError();
    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });

  // A request may take 10 s, and it is asked twice: a tap must not hang on them.
  test("a server that takes long is waited for as a receiver is", async () => {
    jest.useFakeTimers();
    api.mock.reset();
    api.mock.onGet(/\/Sessions/).reply(() => new Promise(() => {}));
    await continueHereFromTheSheet();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(RECEIVER_STATUS_TIMEOUT_MS);
    });
    jest.useRealTimers();
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });

  // Another film can have started there while this one was looked up.
  test("one that does not say again where it is plays on", async () => {
    mockGetUserItemData.mockImplementation(async () => {
      api.mock.onGet(/\/Sessions/).networkError();
      return film;
    });
    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });

  test("another device chosen while the server stops it is left alone", async () => {
    let answer = () => {};
    api.mock.onPost(/\/Sessions\//).reply(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([204]);
        }),
    );
    await continueHereFromTheSheet();
    mockCast.remoteTarget = playOnDoubleTarget("playon:laptop");
    await act(async () => answer());

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  // The film would play on both.
  test("one the server does not stop plays on, and nothing plays here", async () => {
    api.mock.onPost(/\/Sessions\//).reply(500);
    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  test("one that plays nothing any more only stops", async () => {
    listed.session = { ...listed.session, NowPlayingItem: undefined };
    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });
});

// The receiver stops right before the video goes on here: a play that then fails here (a native player still
// presented over the app) leaves nothing playing anywhere, and the user is told.
describe("a play here that does not start after the stop", () => {
  beforeEach(() => {
    mockCast.mediaStatus = receiverPlaying({
      itemId: "item-1",
      canClientSeek: true,
    });
    mockGetUserItemData.mockResolvedValue(episode);
  });

  test("says the video could not go on here", async () => {
    mockPlayMedia.mockResolvedValueOnce(false);

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_stopped",
    );
  });

  test("says nothing when it plays", async () => {
    await continueHereFromTheSheet();

    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

// The receiver moved on while its item was looked up: the item looked up is no longer what it plays.
describe("a receiver that changed during the lookup", () => {
  beforeEach(() => {
    mockCast.freshMediaStatus = receiverPlaying({
      itemId: "item-1",
      canClientSeek: true,
    });
  });

  test("to another item does not play the old one here", async () => {
    mockGetUserItemData.mockImplementation(async () => {
      mockCast.mediaStatus = receiverPlaying({
        itemId: "item-2",
        canClientSeek: true,
      });
      return episode;
    });

    await continueHereFromTheSheet();

    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(mockCast.disconnectCalls).toEqual([]);
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });

  test("to its end only stops", async () => {
    mockGetUserItemData.mockImplementation(async () => {
      mockCast.mediaStatus = {
        ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
        playerState: "idle",
        idleReason: "finished",
      };
      return episode;
    });

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  // No status held any more, the session reconnecting: as when it is asked first, nothing says what it plays.
  test("to no status while reconnecting plays on there", async () => {
    mockGetUserItemData.mockImplementation(async () => {
      mockCast.mediaStatus = null;
      // Asked again, a receiver the session is reconnecting to does not answer.
      mockCast.statusRequestAnswered = false;
      mockCast.remoteTarget = {
        ...castDoubleTarget("connecting"),
        reconnecting: true,
      };
      return episode;
    });

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });
});

// A lookup that hangs (a dead link) gives up: the receiver plays on, the user is told, and the next tap runs.
test("an item lookup that does not answer leaves the receiver playing", async () => {
  jest.useFakeTimers();
  try {
    mockCast.mediaStatus = receiverPlaying({
      itemId: "item-1",
      canClientSeek: true,
    });
    mockGetUserItemData.mockImplementationOnce(() => new Promise(() => {}));
    await continueHereFromTheSheet();
    await act(async () => {
      jest.advanceTimersByTime(RECEIVER_ITEM_LOOKUP_TIMEOUT_MS);
    });

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
    mockGetUserItemData.mockResolvedValue(episode);
    await sheetAnswers("playHere");
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

// A lookup that fails after the tap went stale (another account by then) belongs to no one: nothing is said.
test("a lookup failing for a tap gone stale says nothing", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockImplementation(async () => {
    getDefaultStore().set(userAtom, { Id: "user-2" } as never);
    throw Object.assign(new Error("Request failed with status code 401"), {
      response: { status: 401 },
    });
  });

  await continueHereFromTheSheet();

  expect(Alert.alert).not.toHaveBeenCalled();
  expect(jest.mocked(logAndCaptureError)).not.toHaveBeenCalled();
  expect(mockCast.disconnectCalls).toEqual([]);
});

// Signed out with the sheet still up: no account to look the item up with, so the receiver plays on, and says so.
test("a tap with no account signed in leaves the receiver playing", async () => {
  getDefaultStore().set(userAtom, null as never);
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockGetUserItemData).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// The session gone by the time the tap is answered: nothing to stop or read, and the log says why nothing happened.
test("a tap without a session is written to the log", async () => {
  mockCast.session = null;

  await continueHereFromTheSheet();

  expect(jest.mocked(writeErrorLog)).toHaveBeenCalledTimes(1);
  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

test("an item this server does not know only stops the receiver", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "elsewhere-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockRejectedValue(
    Object.assign(new Error("Request failed with status code 404"), {
      response: { status: 404 },
    }),
  );

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(jest.mocked(logAndCaptureError)).not.toHaveBeenCalled();
});

// A lookup that fails otherwise (a timeout, a server error) is reported, and the receiver, not stopped yet, plays on.
test("an item lookup that fails is reported and leaves the receiver playing", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockRejectedValue(
    Object.assign(new Error("Request failed with status code 503"), {
      response: { status: 503 },
    }),
  );

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(jest.mocked(logAndCaptureError)).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// The tap was for the receiver that was asked: another one by its answer is neither stopped nor played here.
test("a receiver switched while it was asked is left alone", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockCast.renewSessionOnStatusRequest = true;

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

// The receiver's status cannot be read (an Android session suspended by the tap, reconnecting): nothing says what it
// plays, so it plays on and nothing starts here.
test("a receiver whose status cannot be read plays on", async () => {
  mockCast.mediaStatus = null;
  mockCast.remoteTarget = {
    ...castDoubleTarget("connecting"),
    reconnecting: true,
  };

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// A request that fails outright says nothing of the receiver either: it plays on.
test("a status request that fails leaves the receiver playing", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  jest
    .mocked(CastNative!.requestMediaStatus)
    .mockRejectedValueOnce(new Error("No client"));

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// A receiver whose media just ended (the last episode, Stop on the TV remote) answers with no status at all, and the
// session stays connected: nothing plays there to go on with, and the tap only stops it.
test("a receiver whose media ended meanwhile only stops", async () => {
  mockCast.mediaStatus = null;
  mockCast.remoteTarget = castDoubleTarget("connected");

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockGetUserItemData).not.toHaveBeenCalled();
});

// A request that timed out, failed or outlived a resume answers the held report, which falls behind while the
// receiver plays on: where it is is unknown, so it plays on.
test("a receiver that did not answer plays on", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockCast.statusRequestAnswered = false;
  mockGetUserItemData.mockResolvedValue(episode);

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// Unanswered with no report held, as after a resume that handed the session a new client: nothing says the media
// ended, so it plays on. Read as "no media", the connected receiver was stopped with nothing played here.
test("a receiver that did not answer and holds no status plays on", async () => {
  mockCast.mediaStatus = null;
  mockCast.statusRequestAnswered = false;
  mockCast.remoteTarget = castDoubleTarget("connected");

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    "cast.output.continue_here",
    "cast.output.continue_here_failed",
  );
});

// A resume during the lookup hands the session a new client that holds no status yet: the receiver is asked again
// before that is read as its media gone.
describe("a resume during the lookup that leaves no status held", () => {
  beforeEach(() => {
    mockCast.freshMediaStatus = receiverPlaying({
      itemId: "item-1",
      canClientSeek: true,
    });
    mockCast.remoteTarget = castDoubleTarget("connected");
  });

  const resumedDuringLookup = (asked: {
    answered: boolean;
    status: CastMediaStatus | null;
  }) =>
    mockGetUserItemData.mockImplementation(async () => {
      mockCast.mediaStatus = null;
      mockCast.statusRequestAnswered = asked.answered;
      mockCast.freshMediaStatus = asked.status;
      return episode;
    });

  test("goes on from where the receiver says it is", async () => {
    resumedDuringLookup({
      answered: true,
      status: {
        ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
        streamPosition: 300,
      },
    });

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({ playbackPositionTicks: 3_000_000_000 }),
      expect.anything(),
    );
  });

  test("plays on there when the receiver does not answer", async () => {
    resumedDuringLookup({ answered: false, status: null });

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "cast.output.continue_here",
      "cast.output.continue_here_failed",
    );
  });

  test("only stops a receiver that answers with no media", async () => {
    resumedDuringLookup({ answered: true, status: null });

    await continueHereFromTheSheet();

    expect(mockCast.disconnectCalls).toEqual([true]);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });
});

// A Play pressed while the receiver is asked is the last choice: the receiver keeps what that Play sent.
test("a play chosen meanwhile keeps the receiver", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockImplementation(async () => {
    choosePlay();
    return episode;
  });

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// One Continue here at a time: a second tap while the first runs would open a second player.
test("a second tap while one runs does nothing", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  let lookedUp: (item: typeof episode) => void = () => undefined;
  mockGetUserItemData.mockImplementation(
    () =>
      new Promise((resolve) => {
        lookedUp = resolve;
      }),
  );
  await render(<OutputPickerActions />);
  await sheetAnswers("playHere");
  await sheetAnswers("playHere");
  await act(async () => lookedUp(episode));

  expect(mockGetUserItemData).toHaveBeenCalledTimes(1);
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// The lookup goes to the server of the account that tapped: another one by the status's answer looks nothing up.
test("an account switched while the receiver is asked looks nothing up", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  jest
    .mocked(CastNative!.requestMediaStatus)
    .mockImplementationOnce(async () => {
      getDefaultStore().set(userAtom, { Id: "user-2" } as never);
      return mockCast.mediaStatus;
    });

  await continueHereFromTheSheet();

  expect(mockGetUserItemData).not.toHaveBeenCalled();
  expect(mockCast.disconnectCalls).toEqual([]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The quality streaming is capped at applies here as on the item page, a value the admin locked included.
test("continue here plays at the effective default quality", async () => {
  getDefaultStore().set(settingsAtom, {
    defaultBitrate: { key: "Max", value: undefined },
  } as never);
  getDefaultStore().set(
    effectiveSettingsAtom as never,
    {
      defaultBitrate: { key: "4 Mb/s", value: 4_000_000 },
    } as never,
  );
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue(episode);

  await continueHereFromTheSheet();

  expect(mockPlayMedia).toHaveBeenCalledWith(
    expect.objectContaining({ bitrateValue: 4_000_000 }),
    expect.anything(),
  );
});

// The item looked up is the server's whole answer: the player takes it rather than fetching it again.
test("the item looked up goes to the player whole", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue(episode);

  await continueHereFromTheSheet();

  expect(mockPlayMedia).toHaveBeenCalledWith(expect.anything(), {
    item: episode,
    itemIsComplete: true,
  });
});

// The receiver's item belonged to the account that asked: another one by the end of the lookup plays nothing.
test("an account switched during the lookup plays nothing here", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockImplementation(async () => {
    getDefaultStore().set(userAtom, { Id: "user-2" } as never);
    return episode;
  });

  await continueHereFromTheSheet();

  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// The stop takes a moment: an account switched meanwhile gets nothing played here.
test("an account switched while the receiver stops plays nothing here", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue(episode);
  jest.mocked(CastNative!.disconnect).mockImplementationOnce(async (stop) => {
    mockCast.disconnectCalls.push(stop);
    getDefaultStore().set(userAtom, { Id: "user-2" } as never);
  });

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

const joinAGroupThenContinueHere = async () => {
  const view = await render(<OutputPickerActions />);
  mockSyncPlayEnabled = true;
  await view.rerender(<OutputPickerActions />);
  await sheetAnswers("playHere");
};

// A group joined while the sheet was open (a SyncPlay rejoin): its Continue here only stops the receiver, as a
// member's row does, and nothing plays here outside the group.
test("a group joined while the sheet is open only stops the receiver", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "item-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue(episode);

  await joinAGroupThenContinueHere();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// A member's tap is a stop, which needs nothing read first: the receiver is neither asked nor its item looked up.
test("a member's tap stops the receiver at once", async () => {
  mockCast.mediaStatus = null;

  await joinAGroupThenContinueHere();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(CastNative!.requestMediaStatus).not.toHaveBeenCalled();
  expect(mockGetUserItemData).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// Stopped meanwhile (from the TV, or at the end): nothing of ours to go on with, and the tap only stops it.
test("a receiver stopped meanwhile only stops", async () => {
  mockCast.mediaStatus = {
    ...receiverPlaying({ itemId: "item-1", canClientSeek: true }),
    playerState: "idle",
  };

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockGetUserItemData).not.toHaveBeenCalled();
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// Music comes back to the phone with its queue in B4: until then the receiver only stops.
test("music on the receiver only stops it", async () => {
  mockCast.mediaStatus = receiverPlaying({
    itemId: "track-1",
    canClientSeek: true,
  });
  mockGetUserItemData.mockResolvedValue({
    Id: "track-1",
    Type: "Audio",
    MediaType: "Audio",
  });

  await continueHereFromTheSheet();

  expect(mockCast.disconnectCalls).toEqual([true]);
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

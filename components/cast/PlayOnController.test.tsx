import type { SessionInfoDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert } from "react-native";
import type { RemotePlaybackState } from "@/modules/mpv-player/src/cast/Cast.types";
import {
  NO_REMOTE_PLAYBACK,
  NO_REMOTE_TARGET,
  type PlayOnAction,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { playOn } from "@/services/playOn";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  nextCastDoubleState,
  playOnDoubleTarget,
  sayTargetChanges,
  targetChanges,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import {
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
} from "@/utils/atoms/playerPanel";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { choosePlay } from "@/utils/cast/playTarget";
import { PlayOnController } from "./PlayOnController";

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
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false }),
}));
const mockSocket = {
  isConnected: true,
  send: jest.fn(() => true),
  subscribe: jest.fn(() => () => {}),
};
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => mockSocket,
}));
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => ({
  resolveMaxStreamingBitrate: jest.fn(async () => 30_000_000),
}));
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const TICKS = 10_000_000;
const TABLET = "playon:tablet";
const LAPTOP = "playon:laptop";
const store = getDefaultStore();

let api = makeApi();
let sessions: SessionInfoDto[] = [];
/** The commands the server refuses. */
let refused: RegExp | null = null;
/** When the server answers them. */
let answered: Promise<void> | null = null;

const sessionOf = (
  device: string,
  itemId: string | null,
  item: object = {},
): SessionInfoDto => ({
  Id: `session-${device}`,
  DeviceId: device,
  DeviceName: device,
  Client: "Jellyfin Web",
  ...(itemId
    ? {
        NowPlayingItem: {
          Id: itemId,
          Name: itemId,
          Type: "Movie",
          MediaType: "Video",
          RunTimeTicks: 600 * TICKS,
          ...item,
        },
        PlayState: { PositionTicks: 60 * TICKS, MediaSourceId: "v1" },
      }
    : {}),
});

const pass = (ms = 0) => act(async () => jest.advanceTimersByTimeAsync(ms));
const press = (deviceId: string | null, action: PlayOnAction) =>
  act(async () =>
    emitCastEvent(mockCast, "onPlayOnAction", { deviceId, action }),
  );
/** The paths of the commands the server got. */
const commands = () =>
  api.mock.history.post.map(({ url = "" }) => {
    const { pathname, searchParams } = new URL(url);
    return `${pathname}${searchParams.has("itemIds") ? `?${searchParams.getAll("itemIds")}` : ""}`;
  });
/** Another target, as native says it; `from` is the one it leaves. */
const say = (...changes: RemoteTargetState[]) =>
  act(async () =>
    sayTargetChanges(
      () => mockCast,
      changes,
      () => jest.advanceTimersByTimeAsync(0),
    ),
  );
const TABLET_TARGET = playOnDoubleTarget(TABLET);
const LAPTOP_TARGET = playOnDoubleTarget(LAPTOP);
const toLaptop = () => say(...targetChanges(LAPTOP_TARGET, TABLET_TARGET));
const nextPlays = (state: Partial<RemotePlaybackState>) =>
  act(async () => {
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      ...state,
    };
    emitCastEvent(mockCast, "onRemotePlaybackChanged", mockCast.remotePlayback);
  });

/** This phone's film on the tablet. */
const filmOnTablet = async (item: object = {}) => {
  sessions = [sessionOf("tablet", null), sessionOf("laptop", null)];
  await render(<PlayOnController />);
  await say(...targetChanges(TABLET_TARGET));
  await press(TABLET, {
    type: "load",
    requestId: "r1",
    request: { items: [{ id: "film", isFolder: false }] },
  });
  sessions = [sessionOf("tablet", "film", item), sessionOf("laptop", null)];
  await pass(1_100);
  api.mock.resetHistory();
};

beforeEach(() => {
  jest.useFakeTimers();
  mockCast = nextCastDoubleState(mockCast);
  mockCast.session = null;
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
  mockSocket.send.mockClear();
  sessions = [];
  api = makeApi();
  api.mock.onGet(/\/Sessions/).reply(() => [200, sessions]);
  api.mock.onGet(/\/Items\/film/).reply(200, {
    Id: "film",
    Name: "Film",
    Type: "Movie",
    MediaType: "Video",
    MediaSources: [{ Id: "v1", MediaStreams: [] }],
  });
  api.mock.onGet(/\/MediaSegments\//).reply(200, { Items: [] });
  refused = null;
  answered = null;
  api.mock.onPost(/.*/).reply(async ({ url }) => {
    await answered;
    return [refused?.test(url ?? "") ? 403 : 204];
  });
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1", ServerId: "server-1", Name: "Alex" });
  store.set(remotePlayAtom, null);
  jest.spyOn(Alert, "alert").mockReset();
});

afterEach(() => {
  // The app's one controller outlives the component: it lets go of the device and its timer.
  playOn.configure(null);
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("the sheet looking for devices gets this account's", async () => {
  sessions = [sessionOf("device-1", null), sessionOf("tablet", null)];
  await render(<PlayOnController />);
  await press(null, { type: "discover", active: true });
  expect(mockCast.playOnDeviceLists).toEqual([
    [
      {
        id: TABLET,
        name: "tablet",
        client: "Jellyfin Web",
        volume: false,
      },
    ],
  ]);
});

test("the device chosen is followed, and signing out lets it go", async () => {
  sessions = [sessionOf("tablet", "film")];
  await render(<PlayOnController />);
  await say(...targetChanges(TABLET_TARGET));
  expect(mockSocket.send).toHaveBeenCalledWith("SessionsStart", "0,1000");
  expect(mockCast.playOnRecords.at(-1)).toMatchObject({
    deviceId: TABLET,
    phase: "playing",
    itemId: "film",
    positionSec: 60,
  });

  await act(async () => {
    store.set(userAtom, null);
  });
  expect(mockCast.playOnEnds).toEqual([{ deviceId: TABLET, error: null }]);
  expect(mockCast.playOnDeviceLists.at(-1)).toEqual([]);
});

test("a press the server refuses is said on the remote", async () => {
  await filmOnTablet();
  mockPlayer.presentedAnswer = true;
  refused = /NextTrack/;
  await press(TABLET, { type: "next" });
  await pass();
  expect(mockPlayer.notices).toEqual(["player.play_on_not_reached"]);
  expect(Alert.alert).not.toHaveBeenCalled();
});

test("without a remote it is said in an alert, once for a run of presses", async () => {
  await filmOnTablet();
  refused = /Command/;
  for (let presses = 0; presses < 3; presses++)
    await press(TABLET, { type: "command", name: "MoveUp" });
  await pass();
  expect(jest.mocked(Alert.alert).mock.calls).toEqual([
    ["player.play_on_not_reached"],
  ]);
});

// The sheet lets go of the device with its Stop.
test("a stop the server refuses is said though the device was let go of", async () => {
  await filmOnTablet();
  refused = /Stop/;
  let answer = () => {};
  answered = new Promise((resolve) => {
    answer = resolve;
  });
  await press(TABLET, { type: "stop" });
  await say({ ...TABLET_TARGET, state: "ending" }, NO_REMOTE_TARGET);
  await act(async () => answer());
  await pass();
  expect(jest.mocked(Alert.alert).mock.calls).toEqual([
    ["player.play_on_not_reached"],
  ]);
});

describe("a switch to another TV", () => {
  test("takes this phone's film along, and stops the device left once the next plays it", async () => {
    await filmOnTablet();
    let loaded = () => {};
    jest
      .mocked(CastNative!.loadOnReceiver)
      .mockImplementationOnce(async (server, request, sessionId) => {
        mockCast.loadCalls.push({ server, request, sessionId });
        await new Promise<void>((resolve) => {
          loaded = resolve;
        });
        return { outcome: "loaded" };
      });
    await toLaptop();
    await pass();
    expect(mockCast.loadCalls).toHaveLength(1);
    expect(mockCast.loadCalls[0]).toMatchObject({
      sessionId: null,
      request: { items: [{ id: "film" }], mediaSourceId: "v1" },
    });
    expect(
      mockCast.loadCalls[0].request.startPositionTicks,
    ).toBeGreaterThanOrEqual(60 * TICKS);

    // It can play the film already, from elsewhere: that is not this one taken over.
    await nextPlays({ itemId: "film" });
    await pass();
    expect(commands()).toEqual([]);
    loaded();
    await pass();
    expect(commands()).toEqual(["/Sessions/session-tablet/Playing/Stop"]);
  });

  test("leaves the film on the device left when it cannot be read for the next", async () => {
    await filmOnTablet();
    api.mock.onGet(/\/Items\/film/).reply(500);
    await toLaptop();
    await nextPlays({ itemId: "film" });
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
    expect(commands()).toEqual([]);
  });

  // The film was on its way to a TV the user let go of: it is not for one chosen later.
  test("a switch let go of while the film is read sends nothing to a later TV", async () => {
    await filmOnTablet();
    let answer = () => {};
    api.mock.onGet(/\/Items\/film/).reply(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([200, { Id: "film", Type: "Movie" }]);
        }),
    );
    await toLaptop();
    await say({ ...LAPTOP_TARGET, state: "ending" }, NO_REMOTE_TARGET);
    await say(...targetChanges(playOnDoubleTarget("playon:projector")));
    await act(async () => answer());
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
  });

  test("takes it to a Cast receiver too", async () => {
    await filmOnTablet();
    mockCast.session = { id: "session-1", device: null };
    // A receiver takes some seconds to connect.
    await say(
      { ...TABLET_TARGET, state: "ending" },
      castDoubleTarget("connecting"),
    );
    expect(mockCast.loadCalls).toEqual([]);
    await say(castDoubleTarget("connected"));
    await pass();
    expect(mockCast.loadCalls).toMatchObject([{ sessionId: "session-1" }]);
  });

  test("says why when the next TV does not take it and no screen can", async () => {
    await filmOnTablet();
    mockCast.loadAnswer = { outcome: "timedOut" };
    // The iPad's panel closed by hand: no screen opens for the film.
    store.set(playerPanelFitsAtom, true);
    store.set(playerPanelPinnedAtom, false);
    await toLaptop();
    await pass();
    store.set(playerPanelFitsAtom, false);
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ["player.client_error", "player.play_on_did_not_start"],
    ]);
    expect(commands()).toEqual([]);
  });

  // Connecting to a device to see what it plays is no claim on it.
  test("leaves alone what someone else started there", async () => {
    sessions = [sessionOf("tablet", "film"), sessionOf("laptop", null)];
    await render(<PlayOnController />);
    await say(...targetChanges(TABLET_TARGET));
    await toLaptop();
    await nextPlays({ itemId: "film" });
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
    expect(commands()).toEqual([]);
  });

  test("gives way to a play chosen since", async () => {
    await filmOnTablet();
    await say(
      { ...TABLET_TARGET, state: "ending" },
      castDoubleTarget("connecting"),
    );
    choosePlay();
    await say(castDoubleTarget("connected"));
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
  });

  test("a disconnection carries nothing to a later connection", async () => {
    await filmOnTablet();
    await say({ ...TABLET_TARGET, state: "ending" }, NO_REMOTE_TARGET);
    await say(...targetChanges(LAPTOP_TARGET));
    await nextPlays({ itemId: "film" });
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
    expect(commands()).toEqual([]);
  });

  // Native goes on while JS is busy, and is at the last change as the first one is heard.
  test("nor does one heard only once the next TV is connected", async () => {
    await filmOnTablet();
    await say(
      { ...TABLET_TARGET, state: "ending" },
      NO_REMOTE_TARGET,
      ...targetChanges(LAPTOP_TARGET),
    );
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
    expect(commands()).toEqual([]);
  });

  // The audio session takes its queue along itself.
  test("sends no music, and stops it on the device left all the same", async () => {
    await filmOnTablet({ Type: "Audio", MediaType: "Audio" });
    await toLaptop();
    await pass();
    expect(mockCast.loadCalls).toEqual([]);
    await nextPlays({ itemId: "film" });
    await pass();
    expect(commands()).toEqual(["/Sessions/session-tablet/Playing/Stop"]);
  });

  test("the music of a switch let go of plays on, whatever a later TV plays", async () => {
    await filmOnTablet({ Type: "Audio", MediaType: "Audio" });
    await toLaptop();
    await say({ ...LAPTOP_TARGET, state: "ending" }, NO_REMOTE_TARGET);
    await say(...targetChanges(playOnDoubleTarget("playon:projector")));
    await nextPlays({ itemId: "film" });
    await pass();
    expect(commands()).toEqual([]);
  });
});

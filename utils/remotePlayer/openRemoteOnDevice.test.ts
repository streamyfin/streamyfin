import type { TFunction } from "i18next";
import { createStore } from "jotai";
import { RECEIVER_ITEM_LOOKUP_TIMEOUT_MS } from "@/constants/Cast";
import { PLAY_ON_OPEN_WAIT_MS } from "@/constants/PlayOn";
import {
  NO_REMOTE_PLAYBACK,
  NO_REMOTE_TARGET,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { playOn } from "@/services/playOn";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitCastEvent,
  emitRemoteTarget,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { controlTablet, letGoOfTablet, tabletPlays } from "@/test-utils/playOn";
import { userAtom } from "@/utils/atoms/api";
import { openRemoteOnDevice } from "./openRemoteOnDevice";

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
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));

const film = { Id: "film", Name: "Film", Type: "Movie", MediaType: "Video" };
let api = makeApi();
let store = createStore();
const open = (device = "tablet") =>
  openRemoteOnDevice(
    {
      api,
      userId: "user-1",
      store,
      t: ((key: string) => key) as unknown as TFunction,
    },
    device,
  );

beforeEach(async () => {
  mockCast = createCastDoubleState();
  mockCast.session = null;
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
  store = createStore();
  store.set(userAtom, { Id: "user-1" });
  api = makeApi();
  api.mock.onGet(/\/Items\/film/).reply(200, film);
  api.mock.onGet(/\/MediaSegments\//).reply(200, { Items: [] });
  mockCast.remoteTarget = playOnDoubleTarget();
  await controlTablet(api, tabletPlays(film as never, 30));
  mockCast.remoteTarget = NO_REMOTE_TARGET;
  playOn.followTarget();
  // Native takes the device, then says what the controller publishes of it.
  jest.mocked(CastNative!.connectToDevice).mockImplementation(async (id) => {
    mockCast.connectRequests.push(id);
    emitRemoteTarget(mockCast, playOnDoubleTarget(id));
    mockCast.remotePlayback = {
      ...NO_REMOTE_PLAYBACK,
      connected: true,
      phase: "playing",
      itemId: "film",
    };
    emitCastEvent(mockCast, "onRemotePlaybackChanged", mockCast.remotePlayback);
    return true;
  });
});
afterEach(() => {
  letGoOfTablet();
  jest.useRealTimers();
});

test("connects to the device and opens the remote on what it plays", async () => {
  await expect(open()).resolves.toBe("known");
  expect(mockCast.connectRequests).toEqual(["playon:tablet"]);
  expect(mockPlayer.remotePresented).toMatchObject([
    { metadata: { itemId: "film" } },
  ]);
  expect(mockCast.loadCalls).toEqual([]);
  // What plays on this phone stays here (services/audio/playOnSwitch.test.ts).
  expect(playOn.isOnlyControlled("playon:tablet")).toBe(true);
});

// The press that opens it holds the next one until it is there.
test("a server that takes too long over the series opens it without the episodes", async () => {
  api.mock
    .onGet(/\/Items\/film/)
    .reply(200, { ...film, Type: "Episode", SeriesId: "series" });
  api.mock.onGet(/\/Shows\/series\/Episodes/).timeout();
  await expect(open()).resolves.toBe("known");
  expect(mockPlayer.remotePresented).toHaveLength(1);
  const series = api.mock.history.get.find(({ url }) => /Episodes/.test(url!));
  expect(series?.timeout).toBe(RECEIVER_ITEM_LOOKUP_TIMEOUT_MS);
});

// Chosen over it, the device would get the receiver's film in place of its own.
test("lets go of the TV held before it connects", async () => {
  mockCast.remoteTarget = castDoubleTarget("connected");
  const opening = open();
  await Promise.resolve();
  expect(mockCast.disconnectCalls).toEqual([false]);
  expect(mockCast.connectRequests).toEqual([]);
  emitRemoteTarget(mockCast, NO_REMOTE_TARGET);
  await expect(opening).resolves.toBe("known");
});

// Connected all the same, the device would take the receiver's place, which stops what plays there.
test("a TV that does not let go keeps its place, and the device is unavailable", async () => {
  jest.useFakeTimers();
  mockCast.remoteTarget = castDoubleTarget("connected");
  const opening = open();
  await jest.advanceTimersByTimeAsync(PLAY_ON_OPEN_WAIT_MS);
  await expect(opening).resolves.toBe("unavailable");
  expect(mockCast.connectRequests).toEqual([]);
});

test("a device the server does not let this user control is unavailable", async () => {
  await expect(open("other")).resolves.toBe("unavailable");
  expect(mockCast.connectRequests).toEqual([]);
});

test("one that says nothing in time is too", async () => {
  jest.useFakeTimers();
  jest.mocked(CastNative!.connectToDevice).mockResolvedValue(true);
  const opening = open();
  await jest.advanceTimersByTimeAsync(PLAY_ON_OPEN_WAIT_MS);
  await expect(opening).resolves.toBe("unavailable");
  expect(mockPlayer.remotePresented).toEqual([]);
});

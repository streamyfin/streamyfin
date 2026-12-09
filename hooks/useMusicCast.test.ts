import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { Alert } from "react-native";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import {
  CAST_DOUBLE_DEVICE_ID,
  type CastDoubleState,
  createCastDoubleState,
  emitCastEvent,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { appRouter } from "@/test-utils/stubModules";
import { castToJellyfinReceiver } from "@/utils/cast/jellyfinReceiver";
import { useMusicCast } from "./useMusicCast";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

jest.mock(
  "@/hooks/useAppRouter",
  () => require("@/test-utils/stubModules").appRouterModule,
);
// The receiver's answer to the load, which is also what goes stale: the TV took the queue. The module's pure helpers
// (the queue window) stay real.
jest.mock("@/utils/cast/jellyfinReceiver", () => ({
  ...jest.requireActual("@/utils/cast/jellyfinReceiver"),
  castToJellyfinReceiver: jest.fn(async () => ({ status: "loaded" })),
  currentReceiverName: async () => "Salon",
}));

const mockCastToReceiver = castToJellyfinReceiver as jest.Mock;

const track = { Id: "track-1", Name: "Song", Type: "Audio" } as BaseItemDto;

beforeEach(() => {
  mockCast = createCastDoubleState();
  appRouter.push.mockClear();
});

// The SDK's controls are gone: the queue the TV took shows in the app's music player.
test("casting music opens the music player", async () => {
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );

  let result: boolean | undefined;
  await act(async () => {
    result = await view.result.current.castQueue({
      queue: [track],
      startIndex: 0,
    });
  });

  expect(result).toBe(true);
  expect(mockCast.dialogs).toEqual([]);
  expect(appRouter.push).toHaveBeenCalledWith("/(auth)/now-playing");
});

// A queue moved from the output sheet: the sheet closes first, as develop's expanded controls closed it, or the
// music player opens under it (Android) and the sheet's discovery runs on (iOS).
test("the output sheet closes before the music player opens", async () => {
  const order: string[] = [];
  jest
    .mocked(CastNative!.dismissOutputPicker)
    .mockImplementationOnce(async () => {
      order.push("sheet closed");
    });
  appRouter.push.mockImplementationOnce(() => {
    order.push("music player");
  });
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );

  await act(async () => {
    await view.result.current.castQueue({ queue: [track], startIndex: 0 });
  });

  expect(order).toEqual(["sheet closed", "music player"]);
});

// A phone whose Play Services are behind cannot cast: the SDK's own dialog says
// so, and the queue stays on the phone instead of reaching a receiver half way.
// Android answers unavailable for as long as they are not SUCCESS, so the
// client is the one of a session read before they fell behind.
test("castQueue shows the Play Services dialog and returns false when they are outdated", async () => {
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );
  mockCast.available = false;
  mockCast.playServicesState = "updateRequired";

  let result: boolean | undefined;
  await act(async () => {
    result = await view.result.current.castQueue({
      queue: [track],
      startIndex: 0,
    });
  });

  expect(result).toBe(false);
  expect(mockCast.dialogs).toEqual(["playServices:updateRequired"]);
  expect(mockCast.sent).toEqual([]);
});

// Connected to a TV, then the Play Store starts updating Play Services: the
// cast has to end on their dialog, not on a channel that cannot open.
test("castQueue shows the Play Services dialog when they start updating after the session was read", async () => {
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );
  expect(view.result.current.client).not.toBeNull();
  mockCast.available = false;
  mockCast.playServicesState = "updating";

  let result: boolean | undefined;
  await act(async () => {
    result = await view.result.current.castQueue({
      queue: [track],
      startIndex: 0,
    });
  });

  expect(result).toBe(false);
  expect(mockCast.dialogs).toEqual(["playServices:updating"]);
  expect(mockCast.sent).toEqual([]);
});

test("isConnected follows the cast state", async () => {
  mockCast.castState = "notConnected";
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );
  expect(view.result.current.isConnected).toBe(false);
});

// A cast started on a screen the user leaves behind: the answer arrives when
// nothing should follow it any more, so neither the receiver's controls nor
// an error alert may open.
describe("a cast that goes stale while the receiver answers", () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockCastToReceiver.mockReset();
  });
  afterEach(() => alertSpy.mockRestore());

  const castWhileFlippingStale = async (answer: () => unknown) => {
    let stale = false;
    mockCastToReceiver.mockImplementation(async () => {
      stale = true;
      const outcome = answer();
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    const view = await renderHook(() =>
      useMusicCast({ api: makeApi(), userId: "user-1" }),
    );

    let result: boolean | undefined;
    await act(async () => {
      result = await view.result.current.castQueue({
        queue: [track],
        startIndex: 0,
        isStale: () => stale,
      });
    });
    return result;
  };

  test("does not open the music player on a load that finished stale", async () => {
    const result = await castWhileFlippingStale(() => ({ status: "loaded" }));

    expect(result).toBe(false);
    expect(appRouter.push).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  test.each([
    ["a failure", () => ({ status: "failed", error: "playback_failed" })],
    ["a timeout", () => ({ status: "timed_out" })],
    ["a throw", () => new Error("the send never landed")],
  ])("shows no error alert on %s that finished stale", async (_l, answer) => {
    const result = await castWhileFlippingStale(answer);

    expect(result).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  // The same outcomes on a cast still current behave as they did: the guard
  // must not swallow a live cast's feedback.
  test("still opens the music player while the cast is current", async () => {
    mockCastToReceiver.mockResolvedValue({ status: "loaded" });
    const view = await renderHook(() =>
      useMusicCast({ api: makeApi(), userId: "user-1" }),
    );

    let result: boolean | undefined;
    await act(async () => {
      result = await view.result.current.castQueue({
        queue: [track],
        startIndex: 0,
        isStale: () => false,
      });
    });

    expect(result).toBe(true);
    expect(appRouter.push).toHaveBeenCalledWith("/(auth)/now-playing");
  });
});

// The receiver takes the Cast device's id as its DeviceId: a queue sent
// without it would put the TV on the server twice, once for video and once
// for music.
test("sends the queue with the Cast device's id", async () => {
  mockCastToReceiver.mockImplementation(
    jest.requireActual("@/utils/cast/jellyfinReceiver").castToJellyfinReceiver,
  );
  const view = await renderHook(() =>
    useMusicCast({ api: makeApi(), userId: "user-1" }),
  );

  let cast: Promise<boolean> | undefined;
  await act(async () => {
    cast = view.result.current.castQueue({ queue: [track], startIndex: 0 });
  });
  const [playNow] = mockCast.sent.map((entry) => JSON.parse(entry.message));
  // The receiver playing the track settles the load, so nothing is left waiting.
  await act(async () => {
    const status = {
      playerState: "playing",
      mediaInfo: { customData: { itemId: "track-1", playSessionId: "ps-1" } },
    } as never;
    mockCast.mediaStatus = status;
    emitCastEvent(mockCast, "onMediaStatusChanged", { status });
    await cast;
  });

  expect(playNow).toMatchObject({
    command: "PlayNow",
    receiverId: CAST_DOUBLE_DEVICE_ID,
  });
  expect(await cast).toBe(true);
});

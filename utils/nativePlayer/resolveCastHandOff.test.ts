import type { TFunction } from "i18next";
import { createStore } from "jotai";
import { PLAYER_AUDIO_INDEX_BASE } from "@/constants/Playback";
import type { RemoteTarget } from "@/modules/mpv-player/src/cast";
import {
  type CastDoubleState,
  createCastDoubleState,
  setCastSession,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  createNativePlayerDoubleState,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { stubReactNative } from "@/test-utils/reactNative";
import { INITIAL_AUTO_SUBTITLE_STATE } from "@/utils/autoSubtitleOnMute";
import { localSubtitleIndex } from "@/utils/subtitles/subtitleIndex";
import {
  type HandOffSession,
  handOffToRemote,
  mayHandOff,
  resolveCastHandOff,
  stepAfterRefusal,
} from "./resolveCastHandOff";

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
jest.mock("@/utils/jellyfin/maxStreamingBitrate", () => ({
  resolveMaxStreamingBitrate: jest.fn(async () => 30_000_000),
}));
// The remote player's tint reads the artwork natively.
jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => null),
}));
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
}));

const t = ((key: string) => key) as unknown as TFunction;
const livingRoom: RemoteTarget = {
  kind: "cast",
  id: "device-a",
  name: "Living Room TV",
  capabilities: { volume: true },
};

const item = { Id: "item-1", Name: "Film", Type: "Movie" } as never;
const session: HandOffSession = {
  item,
  mediaSourceId: "source-1",
  currentAudioIndex: 2,
  currentSubtitleIndex: 4,
  awaitingLoad: false,
  positionMs: 0,
  autoSubtitle: INITIAL_AUTO_SUBTITLE_STATE,
  stream: {
    mediaSource: {
      MediaStreams: [
        { Type: "Audio", Index: 2, Language: "fra" },
        { Type: "Subtitle", Index: 3, Language: "eng", IsForced: false },
        { Type: "Subtitle", Index: 4, Language: "fra", IsForced: false },
      ],
    },
  },
};

// The local player closes first: native refuses the remote screen over it. The TV goes on where the player was.
test("handing the local player off opens the remote player where it was", async () => {
  mockCast = createCastDoubleState();
  setCastSession(mockCast, "session-1");
  mockPlayer = createNativePlayerDoubleState();
  mockPlayer.remoteUpdateAnswer = false;
  stubReactNative({ OS: "android" });
  let shownWhenClosed: number | undefined;

  const result = await handOffToRemote(
    {
      api: makeApi(),
      userId: "user-1",
      store: createStore(),
      inGroup: () => false,
      t,
      closeLocalPlayer: async () => {
        shownWhenClosed = mockPlayer.remotePresented.length;
      },
    },
    session,
    61.5,
    livingRoom,
    () => false,
  );

  expect(result).toEqual({ status: "loaded" });
  expect(shownWhenClosed).toBe(0);
  expect(mockPlayer.remotePresented).toHaveLength(1);
  expect(mockCast.loadCalls[0].request).toMatchObject({
    items: [{ id: "item-1" }],
    startPositionTicks: 615_000_000,
    mediaSourceId: "source-1",
    audioStreamIndex: 2,
    subtitleStreamIndex: 4,
  });
});

// Checked while the local player is still up: a hand-off that cannot go leaves it to the caller, which plays it on
// with a word, as develop's send did.
describe("a hand-off that cannot go", () => {
  const handOffWith = (isStale: () => boolean) => {
    const closeLocalPlayer = jest.fn(async () => undefined);
    const result = handOffToRemote(
      {
        api: makeApi(),
        userId: "user-1",
        store: createStore(),
        inGroup: () => false,
        t,
        closeLocalPlayer,
      },
      session,
      61.5,
      livingRoom,
      isStale,
    );
    return { result, closeLocalPlayer };
  };

  beforeEach(() => {
    mockCast = createCastDoubleState();
    mockPlayer = createNativePlayerDoubleState();
    stubReactNative({ OS: "android" });
  });

  test("with no session for the TV keeps the local player", async () => {
    setCastSession(mockCast, null);
    const { result, closeLocalPlayer } = handOffWith(() => false);

    await expect(result).resolves.toEqual({
      status: "failed",
      message: "cast.output.failed",
      localKept: true,
    });
    expect(closeLocalPlayer).not.toHaveBeenCalled();
    expect(mockPlayer.remotePresented).toEqual([]);
  });

  // Android throws on the read once the module lost its React context: develop's send said it as a failed load.
  test("with a session read that throws keeps the local player and says why", async () => {
    const castModule = jest.requireMock(
      "@/modules/mpv-player/src/cast/CastModule",
    ) as { CastNative: { getCurrentSession: jest.Mock } };
    castModule.CastNative.getCurrentSession.mockImplementationOnce(() => {
      throw new Error("no React context");
    });
    const { result, closeLocalPlayer } = handOffWith(() => false);

    await expect(result).resolves.toEqual({
      status: "failed",
      message: "cast.output.failed",
      localKept: true,
    });
    expect(closeLocalPlayer).not.toHaveBeenCalled();
    expect(mockPlayer.remotePresented).toEqual([]);
  });

  test("stale before it starts keeps the local player", async () => {
    setCastSession(mockCast, "session-1");
    const { result, closeLocalPlayer } = handOffWith(() => true);

    await expect(result).resolves.toEqual({
      status: "superseded",
      localKept: true,
    });
    expect(closeLocalPlayer).not.toHaveBeenCalled();
  });
});

test("the hand-off sends the session's streams at the position", () => {
  expect(resolveCastHandOff(session, 61.5)).toEqual({
    item,
    positionTicks: 615_000_000,
    mediaSourceId: "source-1",
    audioIndex: 2,
    subtitleIndex: 4,
  });
});

// The server lists French only; mpv found English in the file too, under an index of the player's own. The server
// resolves an index it does not list to one of its tracks, so the receiver is left on the server's default.
test("an audio track only the player found goes to the receiver as the server's default", () => {
  expect(
    resolveCastHandOff(
      { ...session, currentAudioIndex: PLAYER_AUDIO_INDEX_BASE + 1 },
      0,
    ).audioIndex,
  ).toBeUndefined();
});

// The source's list can be short: an index that is not the player's own came from the server, which decides.
test("an audio track the source does not list goes to the receiver when the server gave it", () => {
  expect(
    resolveCastHandOff({ ...session, currentAudioIndex: 5 }, 0).audioIndex,
  ).toBe(5);
});

// During an in-place swap the native position is still the outgoing stream's: the incoming item goes from where its
// start report said, as the teardown report does.
test("a hand-off during an in-place load goes from where the incoming item starts", () => {
  expect(
    resolveCastHandOff(
      { ...session, awaitingLoad: true, positionMs: 30_000 },
      812,
    ).positionTicks,
  ).toBe(300_000_000);
});

// A live channel has no position to go on from: the receiver joins it live, as the item page's Play sends it.
test("a live channel goes to the receiver live", () => {
  expect(
    resolveCastHandOff(
      {
        ...session,
        item: { Id: "channel-1", Name: "News", Type: "TvChannel" } as never,
      },
      125,
    ).positionTicks,
  ).toBe(0);
});

// Subtitles turned off stay off on the receiver.
test("subtitles turned off stay off", () => {
  expect(
    resolveCastHandOff({ ...session, currentSubtitleIndex: -1 }, 0)
      .subtitleIndex,
  ).toBe(-1);
});

// The phone muted with subtitles off: the automation switched English on for the phone's silence, not for the
// TV, whose sound plays. The receiver got that track anyway (iPhone 17e, 17/11).
test("a subtitle switched on by the mute automation stays on the phone", () => {
  expect(
    resolveCastHandOff(
      {
        ...session,
        currentSubtitleIndex: 3,
        autoSubtitle: {
          appliedIndex: 3,
          appliedTrack: { language: "eng", isForced: false },
          released: false,
          replacedIndex: -1,
          carriedTrack: null,
        },
      },
      0,
    ).subtitleIndex,
  ).toBe(-1);
});

// The pick the automation covers is still the user's: a forced original on the phone cannot draw it, the
// receiver can.
test("the pick the mute automation covers goes to the receiver", () => {
  expect(
    resolveCastHandOff(
      {
        ...session,
        currentSubtitleIndex: 3,
        autoSubtitle: {
          ...INITIAL_AUTO_SUBTITLE_STATE,
          appliedIndex: 3,
          replacedIndex: 4,
        },
      },
      0,
    ).subtitleIndex,
  ).toBe(4);
});

// The previous episode ended muted with the automation's track on, and the next one started with it carried over:
// still the automation's, not the user's.
test("a subtitle the mute automation carried over from the previous item stays on the phone", () => {
  expect(
    resolveCastHandOff(
      {
        ...session,
        currentSubtitleIndex: 3,
        autoSubtitle: {
          ...INITIAL_AUTO_SUBTITLE_STATE,
          carriedTrack: { language: "eng", isForced: false },
        },
      },
      0,
    ).subtitleIndex,
  ).toBe(-1);
});

// A pick made after the automation acted takes the subtitle back: it is the user's and goes to the receiver.
test("a subtitle the user picked after the mute automation goes to the receiver", () => {
  expect(
    resolveCastHandOff(
      {
        ...session,
        currentSubtitleIndex: 4,
        autoSubtitle: { ...INITIAL_AUTO_SUBTITLE_STATE, released: true },
      },
      0,
    ).subtitleIndex,
  ).toBe(4);
  // Carried English, French picked since: French is the user's.
  expect(
    resolveCastHandOff(
      {
        ...session,
        currentSubtitleIndex: 4,
        autoSubtitle: {
          ...INITIAL_AUTO_SUBTITLE_STATE,
          carriedTrack: { language: "eng", isForced: false },
        },
      },
      0,
    ).subtitleIndex,
  ).toBe(4);
});

// A subtitle file on this device is not the server's: the receiver plays without subtitles.
test("a subtitle on this device gives none on the receiver", () => {
  expect(
    resolveCastHandOff(
      { ...session, currentSubtitleIndex: localSubtitleIndex(0) },
      0,
    ).subtitleIndex,
  ).toBe(-1);
});

const request = {
  itemId: "item-1",
  session,
  inSyncPlay: false,
  receiverConnected: true,
  wasPlaying: true,
};

test("a connected receiver takes the item the player plays", () => {
  expect(mayHandOff(request)).toBe(true);
});

// A group joined while the sheet was open: the player plays for the group, here.
test("a group member's player keeps playing here", () => {
  expect(mayHandOff({ ...request, inSyncPlay: true })).toBe(false);
});

// An in-place swap holds the next item already while the player still shows the one it hands off.
test("a hand-off for another item than the session's goes nowhere", () => {
  expect(mayHandOff({ ...request, itemId: "item-2" })).toBe(false);
});

test("nothing goes without a connected receiver or a session", () => {
  expect(mayHandOff({ ...request, receiverConnected: false })).toBe(false);
  expect(mayHandOff({ ...request, session: null })).toBe(false);
});

// The player paused for the hand-off: refused, it plays on.
test("a refused hand-off plays on", () => {
  expect(stepAfterRefusal({ ...request, receiverConnected: false })).toEqual({
    kind: "resume",
  });
});

// A group member plays on the group's command only, so its player stays paused until the group's next one.
test("a hand-off refused in a SyncPlay group leaves the player to the group", () => {
  expect(stepAfterRefusal({ ...request, inSyncPlay: true })).toEqual({
    kind: "none",
  });
});

// A video paused before the sheet opened stays paused when its hand-off goes nowhere.
test("a refused hand-off of a paused player leaves it paused", () => {
  expect(
    stepAfterRefusal({
      ...request,
      receiverConnected: false,
      wasPlaying: false,
    }),
  ).toEqual({ kind: "none" });
});

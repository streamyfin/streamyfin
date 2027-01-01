import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  onRemoteTargetChanged,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  NO_REMOTE_TARGET,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { createPlayOnController } from "@/services/playOn/controller";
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
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { clearMmkv } from "@/test-utils/mmkv";
import { type AudioSession, createAudioSession } from "./AudioSession";
import { watchAudioOutput } from "./outputSwitch";
import { createPlayOnOutput } from "./playOnOutput";

/**
 * Music and Jellyfin devices with everything between them real: the session, the switch, the output and the controller,
 * over a server whose devices play what they are sent.
 */

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/providers/AudioStorage", () => ({ getLocalPath: () => null }));

const TICKS = 10_000_000;
const KITCHEN = playOnDoubleTarget("playon:kitchen", "Kitchen");
const OFFICE = playOnDoubleTarget("playon:office", "Office");

const track = (id: string): BaseItemDto => ({
  Id: id,
  Name: id,
  RunTimeTicks: 200 * TICKS,
  MediaType: "Audio",
});
const ALBUM = ["one", "two", "three"].map(track);

/** What each device of the server plays, and where. */
let devices: Record<string, { itemId: string | null; positionSec: number }>;
/** What they repeat. */
let repeat: "RepeatNone" | "RepeatAll";
let paused: boolean;
let asked: string[];
let phone: FakeAudioOutput;
let cast: FakeAudioOutput;
let session: AudioSession;
let controller: ReturnType<typeof createPlayOnController>;
let stop: () => void;

const deviceOf = (sessionId: string) => sessionId.replace("session-", "");
const listed = (): SessionInfoDto[] =>
  Object.entries(devices).map(([name, { itemId, positionSec }]) => ({
    Id: `session-${name}`,
    DeviceId: name,
    DeviceName: name,
    SupportedCommands: ["SetRepeatMode"],
    ...(itemId
      ? {
          NowPlayingItem: track(itemId),
          PlayState: {
            PositionTicks: positionSec * TICKS,
            CanSeek: true,
            RepeatMode: repeat,
            IsPaused: paused,
          },
        }
      : // The server forgets the whole state with the item.
        { PlayState: { RepeatMode: "RepeatNone" } }),
  }));

const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
const say = (...changes: RemoteTargetState[]) =>
  sayTargetChanges(() => mockCast, changes, pass);
/** The album from its first track, playing where the session is now. */
const playAlbum = async (index = 0) => {
  void session.playEntries("music", ALBUM, { index });
  await pass(3_000);
};
const playedOnPhone = (positionSeconds: number) =>
  phone.emit({
    type: "state",
    key: session.getSnapshot().entries[session.getSnapshot().index].key,
    state: "playing",
    playWhenReady: true,
    positionSeconds,
    durationSeconds: 200,
    cause: "app",
  });

beforeEach(() => {
  jest.useFakeTimers();
  clearMmkv();
  mockCast = nextCastDoubleState(mockCast);
  devices = {
    kitchen: { itemId: null, positionSec: 0 },
    office: { itemId: null, positionSec: 0 },
  };
  repeat = "RepeatNone";
  paused = false;
  asked = [];
  controller = createPlayOnController({
    createServer: () => ({
      sessions: async () => listed(),
      play: async (id, { items, startIndex = 0, startPositionTicks = 0 }) => {
        const name = deviceOf(id);
        asked.push(`${name} plays ${items[startIndex].id}`);
        devices[name] = {
          itemId: items[startIndex].id,
          positionSec: startPositionTicks / TICKS,
        };
      },
      playLast: async () => {},
      playstate: async (id, command) => {
        asked.push(`${deviceOf(id)} ${command}`);
        if (command === "Stop") devices[deviceOf(id)].itemId = null;
      },
      command: async () => {},
      message: async () => {},
    }),
    native: {
      setDevices: async () => {},
      publish: async () => {},
      answerLoad: async () => {},
      endSession: async () => {},
      connect: async () => true,
      target: remoteTarget,
    },
    imageUrl: () => null,
    language: () => "en",
  });
  controller.configure({
    api: { basePath: "https://a.example", deviceInfo: { id: "here" } } as Api,
    userId: "user-1",
    serverId: "server-1",
    userName: null,
  });
  const follow = onRemoteTargetChanged(() => controller.followTarget());
  phone = fakeAudioOutput({ id: "phone" });
  cast = fakeAudioOutput({ id: "cast", reportsItself: true });
  let keys = 0;
  session = createAudioSession({
    output: phone,
    send: async () => {},
    nextKey: () => `k${keys++}`,
  });
  session.configure({
    api: { basePath: "https://a.example" } as Api,
    userId: "user-1",
  });
  const unwatch = watchAudioOutput(
    session,
    { phone, cast, playon: createPlayOnOutput({ controller }) },
    controller.isOnlyControlled,
  );
  stop = () => {
    unwatch();
    follow.remove();
    controller.configure(null);
  };
});
afterEach(() => {
  stop();
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("a queue that plays goes on", () => {
  test("from the phone to the device chosen", async () => {
    void session.playEntries("music", ALBUM, { index: 0 });
    await pass();
    playedOnPhone(30);
    await say(...targetChanges(KITCHEN));
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays one"]);
    expect(devices.kitchen.positionSec).toBe(30);
    expect(session.getSnapshot()).toMatchObject({
      output: "playon",
      live: true,
    });
  });

  // Native connects on its own thread while JS hears that it is connecting: the controller read that a moment before,
  // the switch reads "connected" a moment after, and the phone's engine can stop before the next event is there.
  test.each([
    ["from the phone", undefined],
    ["from another device", OFFICE],
  ])("%s to a device connected before that is heard", async (_name, from) => {
    if (from) await say(...targetChanges(from));
    await playAlbum();
    if (!from) playedOnPhone(30);
    asked = [];
    const hear = (state: RemoteTargetState) => {
      mockCast.remoteTarget = state;
      emitCastEvent(mockCast, "onRemoteTargetChanged", state);
    };
    if (from) hear({ ...from, state: "ending" });
    hear({ ...KITCHEN, state: "connecting" });
    mockCast.remoteTarget = KITCHEN;
    await pass();
    hear(KITCHEN);
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays one"]);
    expect(session.getSnapshot()).toMatchObject({
      output: "playon",
      live: true,
      playWhenReady: true,
    });
  });

  test("from one device to another", async () => {
    await say(...targetChanges(KITCHEN));
    await playAlbum();
    devices.kitchen.positionSec = 30;
    await pass(1_000);
    await say(...targetChanges(OFFICE, KITCHEN));
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays one", "office plays one"]);
    expect(devices.office.positionSec).toBe(30);
    expect(session.getSnapshot()).toMatchObject({
      output: "playon",
      live: true,
    });
  });

  // A receiver ends for up to 6 s: its Stop waits for the server to have it.
  test.each([0, 6_000])(
    "from a Cast receiver that takes %s ms to end",
    async (endingMs) => {
      const receiver = castDoubleTarget("connected");
      await say(receiver);
      await playAlbum();
      const lost = () =>
        cast.emit({
          type: "lost",
          key: session.getSnapshot().entries[0].key,
          positionSeconds: 31,
          playing: true,
        });
      if (endingMs) {
        await say({ ...receiver, state: "ending" });
        lost();
        await pass(endingMs);
        await say(...targetChanges(KITCHEN));
      } else {
        const moving = say(...targetChanges(KITCHEN, receiver));
        lost();
        await moving;
      }
      await pass(3_000);
      expect(asked).toEqual(["kitchen plays one"]);
      expect(devices.kitchen.positionSec).toBe(31);
    },
  );

  // The sheet's "Stop playback" and "This phone" stop the device, "Disconnect" leaves it playing, and one out of reach
  // is let go of by the controller. Native has ended the session as JS hears the first of it.
  test.each<[string, () => Promise<unknown>, string[]]>([
    [
      "stopped in the sheet",
      async () => {
        void controller.handle({
          deviceId: "playon:kitchen",
          action: { type: "stop" },
        });
        await say({ ...KITCHEN, state: "ending" }, NO_REMOTE_TARGET);
      },
      ["kitchen Stop"],
    ],
    [
      "disconnected",
      () => say({ ...KITCHEN, state: "ending" }, NO_REMOTE_TARGET),
      [],
    ],
    [
      "lost",
      async () => {
        delete devices.kitchen;
        await pass(20_000);
        await say(NO_REMOTE_TARGET);
      },
      [],
    ],
  ])(
    "nowhere from a device %s: it waits on the phone where it was",
    async (_how, end, more) => {
      await say(...targetChanges(KITCHEN));
      await playAlbum(1);
      devices.kitchen.positionSec = 42;
      await pass(1_000);
      asked = [];
      const started = phone.argsOf("start").length;
      await end();
      await pass(5_000);
      expect(asked).toEqual(more);
      expect(phone.argsOf("start")).toHaveLength(started);
      expect(session.getSnapshot()).toMatchObject({
        output: "phone",
        index: 1,
        live: false,
        playWhenReady: false,
      });
      expect(session.getPosition()).toBe(42);
      // Play goes on from there.
      void session.play();
      await pass();
      expect(phone.argsOf("start").at(-1)).toMatchObject({ startSeconds: 42 });
    },
  );

  test("nowhere once the device was let go of for no other", async () => {
    await say(...targetChanges(KITCHEN));
    await playAlbum();
    await say({ ...KITCHEN, state: "ending" }, NO_REMOTE_TARGET);
    await pass(1_000);
    expect(session.getSnapshot()).toMatchObject({
      output: "phone",
      playWhenReady: false,
    });
    await say(...targetChanges(OFFICE));
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays one"]);
  });
});

describe("a device connected to be controlled", () => {
  // Someone watches something there: the Sessions page opens the remote on it.
  const openRemote = async () => {
    devices.kitchen = { itemId: "their film", positionSec: 100 };
    await controller.connect("kitchen");
    await say(...targetChanges(KITCHEN));
    await pass(1_000);
  };

  test("leaves the phone's music where it plays, over its next tracks too", async () => {
    void session.playEntries("music", ALBUM, { index: 0 });
    await pass();
    playedOnPhone(30);
    await openRemote();
    phone.emit({
      type: "advanced",
      fromKey: "k0",
      fromPositionSeconds: 200,
      toKey: "k1",
    });
    playedOnPhone(1);
    session.append([track("four")]);
    await pass(3_000);
    expect(asked).toEqual([]);
    expect(session.getSnapshot()).toMatchObject({ output: "phone", index: 1 });
  });

  test("does not get the music that played on another device either", async () => {
    await say(...targetChanges(OFFICE));
    await playAlbum();
    // The one held is let go of first (openRemoteOnDevice).
    await say({ ...OFFICE, state: "ending" }, NO_REMOTE_TARGET);
    await openRemote();
    await pass(3_000);
    expect(asked).toEqual(["office plays one"]);
  });

  test("gets what is chosen to play from then on", async () => {
    void session.playEntries("music", ALBUM, { index: 0 });
    await pass();
    playedOnPhone(30);
    await openRemote();
    void session.playEntries("music", [track("new")], { index: 0 });
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays new"]);
  });

  test("gets the queue once it is chosen in the sheet later", async () => {
    void session.playEntries("music", ALBUM, { index: 0 });
    await pass();
    playedOnPhone(30);
    await openRemote();
    await say({ ...KITCHEN, state: "ending" }, NO_REMOTE_TARGET);
    await say(...targetChanges(KITCHEN));
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays one"]);
  });
});

describe("a device that goes through the queue by itself", () => {
  beforeEach(async () => {
    await say(...targetChanges(KITCHEN));
  });
  const finishTrack = async () => {
    devices.kitchen.positionSec = 198;
    await pass(1_000);
    devices.kitchen.itemId = null;
  };

  // A track it has to transcode takes a slow server some seconds.
  test.each([2_000, 12_000])(
    "may play nothing for %s ms between two tracks",
    async (gap) => {
      await playAlbum();
      await finishTrack();
      await pass(gap);
      devices.kitchen = { itemId: "two", positionSec: 1 };
      await pass(3_000);
      expect(asked).toEqual(["kitchen plays one"]);
      expect(session.getSnapshot()).toMatchObject({ index: 1, live: true });
    },
  );

  test("may take its time to start over when it repeats", async () => {
    repeat = "RepeatAll";
    await playAlbum(2);
    await finishTrack();
    await pass(12_000);
    expect(session.getSnapshot()).toMatchObject({ index: 2, live: true });
    devices.kitchen = { itemId: "one", positionSec: 1 };
    await pass(3_000);
    expect(asked).toEqual(["kitchen plays three"]);
    expect(session.getSnapshot()).toMatchObject({ index: 0, live: true });
  });

  test("is followed when it plays the queue again after its end", async () => {
    await playAlbum(2);
    await finishTrack();
    await pass(20_000);
    expect(session.getSnapshot()).toMatchObject({
      state: "ended",
      live: false,
    });
    devices.kitchen = { itemId: "one", positionSec: 1 };
    await pass(7_000);
    expect(asked).toEqual(["kitchen plays three"]);
    expect(session.getSnapshot()).toMatchObject({
      index: 0,
      live: true,
      state: "playing",
    });
  });

  test("is shown where it is paused after its end", async () => {
    await playAlbum(2);
    await finishTrack();
    await pass(20_000);
    paused = true;
    devices.kitchen = { itemId: "one", positionSec: 40 };
    await pass(7_000);
    expect(asked).toEqual(["kitchen plays three"]);
    expect(session.getSnapshot()).toMatchObject({
      index: 0,
      live: true,
      state: "paused",
      playWhenReady: false,
    });
    expect(session.getPosition()).toBe(40);
  });

  test("is let go of when it plays something else after the end", async () => {
    await playAlbum(2);
    await finishTrack();
    await pass(20_000);
    devices.kitchen = { itemId: "their film", positionSec: 1 };
    await pass(7_000);
    expect(asked).toEqual(["kitchen plays three"]);
    expect(session.getSnapshot()).toMatchObject({ index: 2, live: false });
  });
});

test("a seek stays where it was asked until the device gets there", async () => {
  await say(...targetChanges(KITCHEN));
  await playAlbum();
  const shown = [];
  await session.seekTo(100);
  for (const reported of [1, 2, 3, 101, 102]) {
    devices.kitchen.positionSec = reported;
    await pass(1_000);
    shown.push(session.getPosition());
  }
  expect(shown).toEqual([100, 100, 100, 101, 102]);
});

test("a book shows the speed the device plays it at", async () => {
  await say(...targetChanges(KITCHEN));
  void session.playEntries("book", ALBUM, { index: 0, rate: 1.5 });
  await pass(3_000);
  expect(session.getSnapshot()).toMatchObject({ live: true, rate: 1 });
});

import {
  GeneralCommandType,
  PlaystateCommand,
  type SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  PLAY_ON_BETWEEN_ITEMS_MS,
  PLAY_ON_ECHO_WAIT_MS,
  PLAY_ON_GONE_MS,
  PLAY_ON_LIST_INTERVAL_MS,
  PLAY_ON_LOAD_TIMEOUT_MS,
  PLAY_ON_MAX_QUEUE_ITEMS,
  PLAY_ON_SEEK_HOLD_MS,
  PLAY_ON_SOCKET_QUIET_MS,
  PLAY_ON_UNREAD_MS,
} from "@/constants/PlayOn";
import type {
  PlayOnAction,
  PlayOnDevice,
  PlayOnPlaybackRecord,
  ReceiverPlayRequest,
  RemoteLoadResult,
  RemoteTargetState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { NO_REMOTE_TARGET } from "@/modules/mpv-player/src/cast/Cast.types";
import { playOnDoubleTarget } from "@/test-utils/cast";
import {
  createPlayOnController,
  PLAY_ON_DEVICE_GONE,
  type PlayOnController,
} from "./controller";
import type { PlayOnAccount, PlayOnServer } from "./server";

const TICKS = 10_000_000;
const TABLET = "playon:tablet";

const idle: SessionInfoDto = {
  Id: "session-1",
  DeviceId: "tablet",
  DeviceName: "Kitchen",
  Client: "Jellyfin Web",
  SupportedCommands: [GeneralCommandType.SetVolume],
};
const playing = (
  itemId: string,
  positionSec: number,
  state: SessionInfoDto["PlayState"] = {},
): SessionInfoDto => ({
  ...idle,
  NowPlayingItem: { Id: itemId, Name: itemId, RunTimeTicks: 600 * TICKS },
  PlayState: { PositionTicks: positionSec * TICKS, VolumeLevel: 50, ...state },
});

/** The server: what it lists, and every request it got. */
let listed: SessionInfoDto[] | Error;
let requests: unknown[][];
let refuse: Error | null;
let devices: PlayOnDevice[];
let records: PlayOnPlaybackRecord[];
let answers: { requestId: string; result: RemoteLoadResult }[];
let ends: { deviceId: string; error: string | null }[];
let native: RemoteTargetState;
let controller: PlayOnController;

const answer =
  (name: string) =>
  async (...args: unknown[]) => {
    if (refuse) throw refuse;
    requests.push([name, ...args]);
  };
const server: PlayOnServer = {
  sessions: async () => {
    requests.push(["sessions"]);
    if (listed instanceof Error) throw listed;
    return listed;
  },
  play: answer("play"),
  playLast: answer("playLast"),
  playstate: answer("playstate"),
  command: answer("command"),
  message: answer("message"),
};
const account = {
  api: { basePath: "https://jellyfin.example.com", deviceInfo: { id: "here" } },
  userId: "user-1",
  serverId: "server-1",
  userName: "Alex",
} as PlayOnAccount;

const settle = () => jest.advanceTimersByTimeAsync(0);
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const reads = () => requests.filter(([name]) => name === "sessions").length;
/** What the device was asked, without the reads. */
const asked = () => requests.filter(([name]) => name !== "sessions");
const shown = () => records[records.length - 1];
const act = (action: PlayOnAction) =>
  controller.handle({ deviceId: TABLET, action });

/** The app's socket, as the server uses it. */
const socket = () => {
  const handlers = new Set<(data: unknown) => void>();
  return {
    sent: [] as string[],
    frame: (...sessions: SessionInfoDto[]) => {
      for (const handler of [...handlers]) handler(sessions);
    },
    listening: () => handlers.size,
    send(messageType: string) {
      this.sent.push(messageType);
    },
    subscribe: (_type: string, handler: (data: unknown) => void) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
};

/** Native has this target now, and says so. */
const follow = (state: RemoteTargetState) => {
  native = state;
  controller.followTarget();
};
const connect = async () => {
  follow(playOnDoubleTarget(TABLET));
  await settle();
};

beforeEach(() => {
  jest.useFakeTimers();
  listed = [idle];
  requests = [];
  refuse = null;
  devices = [];
  records = [];
  answers = [];
  ends = [];
  native = NO_REMOTE_TARGET;
  controller = createPlayOnController({
    createServer: () => server,
    native: {
      setDevices: async (next) => {
        devices = next;
      },
      publish: async (record) => {
        records.push(record);
      },
      answerLoad: async (requestId, result) => {
        answers.push({ requestId, result });
      },
      endSession: async (deviceId, error) => {
        ends.push({ deviceId, error });
      },
      connect: async () => true,
      target: () => native,
    },
    imageUrl: (_account, item) => `image of ${item.Id}`,
    language: () => "en",
  });
  controller.configure(account);
});

afterEach(() => {
  controller.configure(null);
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("looking for devices", () => {
  test("asks nothing while no one looks and none is controlled", async () => {
    await pass(60_000);
    expect(requests).toEqual([]);
  });

  test("lists them for as long as the sheet looks", async () => {
    await controller.handle({
      deviceId: null,
      action: { type: "discover", active: true },
    });
    expect(devices.map(({ id }) => id)).toEqual([TABLET]);

    listed = [];
    await pass(6_000);
    expect(devices).toEqual([]);

    await controller.handle({
      deviceId: null,
      action: { type: "discover", active: false },
    });
    const before = reads();
    await pass(60_000);
    expect(reads()).toBe(before);
  });

  test("another account's devices go with it", async () => {
    await controller.handle({
      deviceId: null,
      action: { type: "discover", active: true },
    });
    await connect();
    listed = [];
    controller.configure({ ...account, userId: "user-2" });
    expect(devices).toEqual([]);
    expect(ends).toEqual([{ deviceId: TABLET, error: null }]);
    expect(controller.target()).toBeNull();
  });

  // The native side outlives a reload of the app's JS, and names its target before the account is there.
  test("the first account takes up the device native holds", async () => {
    controller.configure(null);
    follow(playOnDoubleTarget(TABLET));
    ends = [];
    listed = [playing("film", 30)];
    controller.configure(account);
    await settle();
    expect(ends).toEqual([]);
    expect(shown()).toMatchObject({ phase: "playing", itemId: "film" });
  });

  // The app builds its api anew when the server answers at another address.
  test("a new address for the same account keeps the device", async () => {
    await connect();
    controller.configure({ ...account });
    expect(ends).toEqual([]);
    expect(controller.target()).toBe(TABLET);
  });
});

describe("following the device", () => {
  test("shows what it plays at once", async () => {
    listed = [playing("film", 30)];
    await connect();
    expect(shown()).toMatchObject({
      deviceId: TABLET,
      phase: "playing",
      itemId: "film",
      positionSec: 30,
      durationSec: 600,
      volume: 0.5,
      imageUrl: "image of film",
      queueItemIds: [],
      playingIndex: -1,
    });
  });

  // The sheet offers the pad for a device that plays nothing, from what it takes.
  test("says at once what a device at rest can do", async () => {
    await controller.handle({
      deviceId: null,
      action: { type: "discover", active: true },
    });
    follow(playOnDoubleTarget(TABLET));
    expect(shown()).toMatchObject({
      phase: "none",
      itemId: null,
      capabilities: { volume: true, navigate: false },
    });
  });

  // Its engine can be a new one, which knows nothing of the device until it is told.
  test("tells native again with each answer, changed or not, and the app only of a change", async () => {
    const heard = jest.fn();
    controller.subscribe(heard);
    await connect();
    const [told, changes] = [records.length, heard.mock.calls.length];
    await pass(PLAY_ON_LIST_INTERVAL_MS);
    expect(records.length).toBe(told + 1);
    expect(heard).toHaveBeenCalledTimes(changes);
  });

  test("reads it each second where the server sends no frames", async () => {
    listed = [playing("film", 30)];
    await connect();
    const before = reads();
    await pass(5_000);
    expect(reads() - before).toBe(5);
  });

  test("reads one at rest as seldom as the list", async () => {
    await connect();
    const before = reads();
    await pass(10_000);
    expect(reads() - before).toBe(2);
  });

  test("lets frames stand in for the reads, until they stop", async () => {
    const open = socket();
    controller.setSocket(open);
    listed = [playing("film", 30)];
    await connect();
    expect(open.sent).toEqual(["SessionsStart"]);
    const before = reads();
    for (let second = 1; second <= 10; second++) {
      open.frame(playing("film", 30 + second));
      await pass(1_000);
    }
    expect(shown().positionSec).toBe(40);
    expect(reads()).toBe(before);

    listed = [playing("film", 50)];
    await pass(PLAY_ON_SOCKET_QUIET_MS);
    expect(shown().positionSec).toBe(50);
  });

  test("asks for frames again on a new socket, and stops them with the device", async () => {
    const first = socket();
    controller.setSocket(first);
    await connect();
    controller.setSocket(null);
    expect(first.listening()).toBe(0);

    const second = socket();
    controller.setSocket(second);
    expect(second.sent).toEqual(["SessionsStart"]);
    follow(NO_REMOTE_TARGET);
    expect(second.sent).toEqual(["SessionsStart", "SessionsStop"]);
    expect(second.listening()).toBe(0);
  });

  test("one failed read says nothing, a run of them says it is out of reach", async () => {
    listed = [playing("film", 30)];
    await connect();
    listed = new Error("network");
    await pass(1_000);
    expect(shown().reconnecting).toBe(false);
    await pass(PLAY_ON_UNREAD_MS + 1_000);
    expect(shown()).toMatchObject({ reconnecting: true, itemId: "film" });
    expect(ends).toEqual([]);

    listed = [playing("film", 60)];
    await pass(1_000);
    expect(shown().reconnecting).toBe(false);
  });

  test("a device that reconnects under a new session keeps its place", async () => {
    listed = [playing("film", 30)];
    await connect();
    listed = [];
    await pass(PLAY_ON_GONE_MS - 2_000);
    expect(shown().reconnecting).toBe(true);
    listed = [{ ...playing("film", 45), Id: "session-2" }];
    await pass(1_000);
    expect(shown()).toMatchObject({ reconnecting: false, positionSec: 45 });
    expect(ends).toEqual([]);

    await act({ type: "next" });
    expect(asked()).toEqual([
      ["playstate", "session-2", PlaystateCommand.NextTrack],
    ]);
  });

  test("a device gone for good ends its session", async () => {
    listed = [playing("film", 30)];
    await connect();
    listed = [];
    await pass(PLAY_ON_GONE_MS + 2_000);
    expect(ends).toEqual([{ deviceId: TABLET, error: PLAY_ON_DEVICE_GONE }]);
    expect(controller.state()).toBeNull();
    const before = reads();
    await pass(10_000);
    expect(reads()).toBe(before);
  });
});

describe("presses", () => {
  beforeEach(async () => {
    listed = [playing("film", 30)];
    await connect();
  });

  test.each<[PlayOnAction, unknown[]]>([
    [{ type: "stop" }, ["playstate", "session-1", "Stop"]],
    [{ type: "next" }, ["playstate", "session-1", "NextTrack"]],
    [{ type: "previous" }, ["playstate", "session-1", "PreviousTrack"]],
    [
      { type: "seek", positionSec: 61.5 },
      ["playstate", "session-1", "Seek", 61.5 * TICKS],
    ],
    [
      { type: "audio", index: 2 },
      ["command", "session-1", "SetAudioStreamIndex", { Index: "2" }],
    ],
    [
      { type: "subtitle", index: -1 },
      ["command", "session-1", "SetSubtitleStreamIndex", { Index: "-1" }],
    ],
    [{ type: "mute", muted: true }, ["command", "session-1", "Mute"]],
    [{ type: "mute", muted: false }, ["command", "session-1", "Unmute"]],
    [{ type: "command", name: "MoveUp" }, ["command", "session-1", "MoveUp"]],
    [
      { type: "text", text: "alien" },
      ["command", "session-1", "SendString", { String: "alien" }],
    ],
    [{ type: "message", text: "Dinner" }, ["message", "session-1", "Dinner"]],
  ])("%j goes out as the server knows it", async (action, request) => {
    await act(action);
    expect(asked()).toEqual([request]);
  });

  test("a pause shows at once, and stands until the device confirms it", async () => {
    await act({ type: "pause" });
    expect(shown().phase).toBe("paused");
    await pass(1_000);
    expect(shown().phase).toBe("paused");
    listed = [playing("film", 31, { IsPaused: true })];
    await pass(1_000);
    // Confirmed: from here on the device speaks for itself.
    listed = [playing("film", 32)];
    await pass(PLAY_ON_LIST_INTERVAL_MS);
    expect(shown().phase).toBe("playing");
  });

  test("a pause the device does not take is let go of", async () => {
    await act({ type: "pause" });
    await pass(PLAY_ON_ECHO_WAIT_MS + 1_000);
    expect(shown().phase).toBe("playing");
  });

  test("an echo of an earlier volume does not move the level back", async () => {
    await act({ type: "volume", level: 0.8 });
    expect(shown().volume).toBe(0.8);
    listed = [playing("film", 31, { VolumeLevel: 60 })];
    await pass(1_000);
    expect(shown().volume).toBe(0.8);
    listed = [playing("film", 32, { VolumeLevel: 80 })];
    await pass(1_000);
    listed = [playing("film", 33, { VolumeLevel: 20 })];
    await pass(1_000);
    expect(shown().volume).toBe(0.2);
  });

  // Two requests at once can reach the server swapped, and a drag would leave a queue of them behind it.
  test("a drag of the volume sends its last level", async () => {
    await Promise.all(
      [0.1, 0.2, 0.3, 0.42].map((level) => act({ type: "volume", level })),
    );
    await settle();
    expect(asked()).toEqual([
      ["command", "session-1", "SetVolume", { Volume: "42" }],
    ]);
  });

  /** The next command of the server hangs until this is called. */
  const holdNext = (method: "command" | "playstate" | "playLast") => {
    let answer = () => {};
    jest.spyOn(server, method).mockImplementationOnce(async (...args) => {
      requests.push([method, ...args]);
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
    });
    return () => answer();
  };

  test("a level asked while one is on its way is the one that goes next", async () => {
    const answer = holdNext("command");
    void act({ type: "volume", level: 0.5 });
    await settle();
    void act({ type: "volume", level: 0.8 });
    void act({ type: "volume", level: 0.9 });
    answer();
    await settle();
    expect(asked().map(([, , , more]) => more)).toEqual([
      { Volume: "50" },
      { Volume: "90" },
    ]);
  });

  test("a volume the last account asked for does not take the next one's along", async () => {
    const answer = holdNext("playstate");
    void act({ type: "pause" });
    await settle();
    void act({ type: "volume", level: 0.2 });
    controller.configure({ ...account, userId: "user-2" });
    void act({ type: "volume", level: 0.9 });
    answer();
    await settle();
    expect(asked()).toEqual([
      ["playstate", "session-1", "Pause"],
      ["command", "session-1", "SetVolume", { Volume: "90" }],
    ]);
  });

  test("what one account asked does not go out under the next", async () => {
    const refused = jest.fn();
    controller.onRefused(refused);
    const answer = holdNext("playstate");
    void act({ type: "pause" });
    await settle();
    void act({ type: "next" });
    // This one may control the device too.
    controller.configure({ ...account, userId: "user-2" });
    answer();
    await settle();
    expect(asked()).toEqual([["playstate", "session-1", "Pause"]]);
    // Nor is it the next one's to hear of.
    expect(refused).not.toHaveBeenCalled();
  });

  // The address changes between home and away.
  test("a new address of the server keeps what waits", async () => {
    const answer = holdNext("playstate");
    void act({ type: "pause" });
    await settle();
    void act({ type: "next" });
    controller.configure({ ...account });
    answer();
    await settle();
    expect(asked()).toHaveLength(2);
  });

  test("a stop closes the remote at once and ends with what the device plays", async () => {
    await act({ type: "stop" });
    expect(shown()).toMatchObject({ phase: "playing", stopRequested: true });
    listed = [idle];
    await pass(1_000);
    expect(shown()).toMatchObject({ phase: "stopped", stopRequested: true });
  });

  // At rest it is read seldom: a press must not wait for that.
  test("a stop while it is paused shows within a second", async () => {
    listed = [playing("film", 30, { IsPaused: true })];
    await pass(2_000);
    await act({ type: "stop" });
    listed = [idle];
    await pass(1_000);
    expect(shown().phase).toBe("stopped");
  });

  test("a stop made on the device is one too, once no next item came", async () => {
    listed = [idle];
    await pass(1_000);
    expect(shown()).toMatchObject({ phase: "between", stopRequested: false });
    await pass(PLAY_ON_BETWEEN_ITEMS_MS + 1_000);
    expect(shown()).toMatchObject({ phase: "stopped", stopRequested: true });
  });

  test("a play after a stop goes on where the item stopped", async () => {
    await act({ type: "stop" });
    listed = [idle];
    await pass(1_000);
    requests = [];
    void act({ type: "play" });
    await settle();
    expect(asked()).toMatchObject([
      [
        "play",
        "session-1",
        { items: [{ id: "film" }], startPositionTicks: 30 * TICKS },
      ],
    ]);
  });

  test("a press the server refuses is said of its device, and the next one goes", async () => {
    const refused = jest.fn();
    controller.onRefused(refused);
    refuse = new Error("403");
    await act({ type: "next" });
    expect(refused.mock.calls).toEqual([[TABLET]]);
    refuse = null;
    await act({ type: "next" });
    expect(asked()).toHaveLength(1);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  test("a play after a stop that the server refuses is said too", async () => {
    await act({ type: "stop" });
    listed = [idle];
    await pass(1_000);
    requests = [];
    const refused = jest.fn();
    controller.onRefused(refused);
    refuse = new Error("404");
    await act({ type: "play" });
    expect(refused.mock.calls).toEqual([[TABLET]]);
  });

  test("sets what the device repeats", async () => {
    await controller.setRepeat("RepeatAll");
    expect(asked()).toEqual([
      ["command", "session-1", "SetRepeatMode", { RepeatMode: "RepeatAll" }],
    ]);
  });

  // A report from before the seek would bring the bar back, and a second skip would start from there.
  test("a sought position stands until the device is near it", async () => {
    await act({ type: "seek", positionSec: 100 });
    expect(shown().positionSec).toBe(100);
    listed = [playing("film", 31)];
    await pass(1_000);
    expect(shown().positionSec).toBe(100);
    listed = [playing("film", 96)];
    await pass(1_000);
    expect(shown().positionSec).toBe(96);
    listed = [playing("film", 97)];
    await pass(1_000);
    expect(shown().positionSec).toBe(97);
  });

  test("one the device does not take is let go of", async () => {
    await act({ type: "seek", positionSec: 100 });
    await pass(PLAY_ON_SEEK_HOLD_MS);
    expect(shown().positionSec).toBe(30);
  });

  test("one is of its item only", async () => {
    await act({ type: "seek", positionSec: 100 });
    listed = [playing("next", 2)];
    await pass(1_000);
    expect(shown()).toMatchObject({ itemId: "next", positionSec: 2 });
  });

  // The command of the first waits behind another when the second is chosen.
  test("a volume waiting for one device is not another's", async () => {
    const command = jest.spyOn(server, "command");
    let answer = () => {};
    command.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    void act({ type: "command", name: "MoveUp" });
    await settle();
    void act({ type: "volume", level: 0.2 });
    listed = [idle, { ...idle, Id: "session-2", DeviceId: "laptop" }];
    follow(playOnDoubleTarget("playon:laptop"));
    void controller.handle({
      deviceId: "playon:laptop",
      action: { type: "volume", level: 0.9 },
    });
    answer();
    await settle();
    command.mockRestore();
    expect(asked()).toEqual([
      ["command", "session-1", "SetVolume", { Volume: "20" }],
      ["command", "session-2", "SetVolume", { Volume: "90" }],
    ]);
  });
});

describe("a load", () => {
  const load = (more = {}) =>
    act({
      type: "load",
      requestId: "r1",
      request: { items: [{ id: "film", isFolder: false }], ...more },
    });

  test("is loaded once the device shows the item, not once the server took it", async () => {
    await connect();
    const loading = load({
      items: [
        { id: "one", name: "One", isFolder: false },
        { id: "two", name: "Two", isFolder: false },
      ],
      startIndex: 1,
      startPositionTicks: 90 * TICKS,
    });
    await settle();
    expect(asked()).toHaveLength(1);
    expect(shown()).toMatchObject({
      phase: "loading",
      itemId: "two",
      title: "Two",
      positionSec: 90,
    });
    await pass(2_000);
    expect(answers).toEqual([]);

    listed = [playing("two", 91)];
    await pass(1_000);
    await loading;
    expect(answers).toEqual([
      { requestId: "r1", result: { outcome: "loaded" } },
    ]);
    expect(shown()).toMatchObject({
      phase: "playing",
      queueItemIds: ["one", "two"],
      playingIndex: 1,
    });
  });

  // The device is on its login page: the server accepts the play all the same.
  test("the device never acts on times out before native gives up", async () => {
    await connect();
    const loading = load();
    await pass(PLAY_ON_LOAD_TIMEOUT_MS + 1_000);
    await loading;
    expect(answers[0].result.outcome).toBe("timedOut");
    expect(shown().phase).toBe("none");
  });

  test("the server refuses fails at once", async () => {
    await connect();
    refuse = new Error("404");
    await load();
    expect(answers[0].result.outcome).toBe("failed");
  });

  test("gives way to a newer one", async () => {
    await connect();
    const first = controller.load({ items: [{ id: "a", isFolder: false }] });
    const second = controller.load({ items: [{ id: "b", isFolder: false }] });
    await settle();
    expect(await first).toEqual({ outcome: "superseded" });
    listed = [playing("b", 0)];
    await pass(1_000);
    expect(await second).toEqual({ outcome: "loaded" });
  });

  test("is not sent to a device that is not the target", async () => {
    await load();
    expect(answers[0].result.outcome).toBe("notSent");
    expect(asked()).toEqual([]);
  });

  test("sends a window of a long list, with the item asked in it", async () => {
    await connect();
    const items = Array.from({ length: 300 }, (_, index) => ({
      id: `track-${index}`,
      isFolder: false,
    }));
    void controller.load({ items, startIndex: 290 });
    await settle();
    const [, , request] = asked()[0] as [
      string,
      string,
      { items: { id: string }[]; startIndex: number },
    ];
    expect(request.items).toHaveLength(PLAY_ON_MAX_QUEUE_ITEMS);
    expect(request.items[request.startIndex].id).toBe("track-290");
  });

  test("the list goes once the device plays something else", async () => {
    await connect();
    void controller.load({
      items: [
        { id: "one", isFolder: false },
        { id: "two", isFolder: false },
      ],
    });
    listed = [playing("one", 0)];
    await pass(1_000);
    listed = [playing("two", 0)];
    await pass(1_000);
    expect(shown()).toMatchObject({
      playingIndex: 1,
      queueItemIds: ["one", "two"],
    });
    listed = [playing("other", 0)];
    await pass(1_000);
    expect(shown()).toMatchObject({ playingIndex: -1, queueItemIds: [] });
  });

  test("a new subtitle plays the item again where it is, in its list", async () => {
    await connect();
    void controller.load({
      items: [
        { id: "one", isFolder: false },
        { id: "two", isFolder: false },
      ],
      startIndex: 1,
    });
    listed = [playing("two", 50, { MediaSourceId: "v2", AudioStreamIndex: 1 })];
    await pass(1_000);
    requests = [];
    void controller.reload({ subtitleIndex: 4 });
    await settle();
    expect(asked()).toMatchObject([
      [
        "play",
        "session-1",
        {
          items: [{ id: "one" }, { id: "two" }],
          startIndex: 1,
          startPositionTicks: 50 * TICKS,
          mediaSourceId: "v2",
          audioStreamIndex: 1,
          subtitleStreamIndex: 4,
        },
      ],
    ]);
  });
});

describe("a play of what the device already plays", () => {
  const again = (more = {}) =>
    controller.load({ items: [{ id: "film", isFolder: false }], ...more });
  const outcome = async (loading: Promise<RemoteLoadResult>) =>
    (await Promise.race([loading, Promise.resolve({ outcome: "pending" })]))
      .outcome;

  test("is loaded once it plays from where it was asked", async () => {
    listed = [playing("film", 500)];
    await connect();
    const loading = again({ startPositionTicks: 0 });
    await pass(2_000);
    expect(await outcome(loading)).toBe("pending");
    listed = [playing("film", 1)];
    await pass(1_000);
    expect(await outcome(loading)).toBe("loaded");
  });

  test("is loaded once it plays with the tracks asked", async () => {
    listed = [playing("film", 50, { SubtitleStreamIndex: 2 })];
    await connect();
    const loading = controller.reload({ subtitleIndex: 4 });
    await pass(2_000);
    expect(await outcome(loading)).toBe("pending");
    listed = [playing("film", 51, { SubtitleStreamIndex: 4 })];
    await pass(1_000);
    expect(await outcome(loading)).toBe("loaded");
  });

  test("is loaded once it gave the item up and shows it again", async () => {
    listed = [playing("film", 500)];
    await connect();
    const loading = again({ startPositionTicks: 0 });
    listed = [idle];
    await pass(1_000);
    // It starts where it likes.
    listed = [playing("film", 300)];
    await pass(1_000);
    expect(await outcome(loading)).toBe("loaded");
  });

  // Its page has another subtitle than the one asked, or none: it plays all the same.
  test("did start where it plays without the tracks asked", async () => {
    listed = [playing("film", 50, { SubtitleStreamIndex: 2 })];
    await connect();
    const loading = controller.reload({ subtitleIndex: 4 });
    for (let second = 1; second <= 29; second++) {
      listed = [playing("film", 50 + second, { SubtitleStreamIndex: -1 })];
      await pass(1_000);
    }
    expect(await outcome(loading)).toBe("loaded");
  });

  test("did not start on a device that plays on as before", async () => {
    listed = [playing("film", 500)];
    await connect();
    const loading = again({ startPositionTicks: 0 });
    await pass(29_000);
    expect(await outcome(loading)).toBe("timedOut");
  });
});

// A server can put an intro or a trailer first: nothing of ours plays yet, and the device took the play.
test("a play that starts with something else is loaded, its list shown once it comes", async () => {
  await connect();
  const loading = controller.load({
    items: [{ id: "film", name: "Film", isFolder: false }],
  });
  await settle();
  listed = [playing("intro", 1)];
  await pass(1_000);
  expect(await loading).toEqual({ outcome: "loaded" });
  expect(shown()).toMatchObject({
    phase: "playing",
    itemId: "intro",
    queueItemIds: [],
  });
  listed = [playing("film", 1)];
  await pass(1_000);
  expect(shown()).toMatchObject({
    itemId: "film",
    queueItemIds: ["film"],
    playingIndex: 0,
  });
});

// A read that took long left the server before the frame that came meanwhile.
test("an answer older than the last frame changes nothing", async () => {
  const open = socket();
  controller.setSocket(open);
  await connect();
  let answer: (list: SessionInfoDto[]) => void = () => {};
  jest.spyOn(server, "sessions").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const asking = controller.ask();
  await settle();
  const loading = controller.load({
    items: ["b", "c"].map((id) => ({ id, isFolder: false })),
  });
  await settle();
  open.frame(playing("b", 1));
  expect(await loading).toEqual({ outcome: "loaded" });
  answer([playing("a", 90)]);
  expect(await asking).toMatchObject({ item: { Id: "b" } });
  expect(shown()).toMatchObject({ itemId: "b", queueItemIds: ["b", "c"] });
});

// The technical info reads the stream there, which the record native gets does not have.
test("the state has the session as last read, also when nothing shown changed", async () => {
  const paused = playing("film", 30, { IsPaused: true });
  listed = [paused];
  await connect();
  const heard = jest.fn();
  controller.subscribe(heard);
  listed = [{ ...paused, TranscodingInfo: { Bitrate: 4_000_000 } }];
  await pass(6_000);
  expect(controller.state()?.session.TranscodingInfo?.Bitrate).toBe(4_000_000);
  expect(heard).not.toHaveBeenCalled();
});

describe("adding to the queue this phone sent", () => {
  const plays = async (itemId: string) => {
    listed = [playing(itemId, 1)];
    await pass(1_000);
  };
  beforeEach(async () => {
    await connect();
    void controller.load({ items: [{ id: "a", isFolder: false }] });
    await settle();
    await plays("a");
  });

  // Two songs added one right after the other.
  test("keeps what was added while another addition was on its way", async () => {
    let answer = () => {};
    jest.spyOn(server, "playLast").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const adding = [controller.playLast(["b"]), controller.playLast(["c"])];
    await settle();
    // The device goes on meanwhile.
    await pass(1_000);
    answer();
    await Promise.all(adding);
    await plays("c");
    expect(shown()).toMatchObject({
      queueItemIds: ["a", "b", "c"],
      playingIndex: 2,
    });
  });

  test("says when there is no such queue any more", async () => {
    await plays("theirs");
    await expect(controller.playLast(["b"])).rejects.toThrow();
    expect(asked().filter(([name]) => name === "playLast")).toEqual([]);
  });
});

describe("a device that ignores a play", () => {
  const outcome = async (request: ReceiverPlayRequest) => {
    const loading = controller.load(request);
    await settle();
    return loading;
  };

  // Its own queue goes on meanwhile; only before a video does something else come first.
  test("did not start music because its own went on to the next track", async () => {
    const song = (id: string) =>
      ({
        ...playing(id, 10),
        NowPlayingItem: {
          Id: id,
          MediaType: "Audio",
          RunTimeTicks: 200 * TICKS,
        },
      }) as SessionInfoDto;
    listed = [song("theirs")];
    await connect();
    const loading = outcome({
      items: [{ id: "ours", mediaType: "Audio", isFolder: false }],
    });
    listed = [song("their next")];
    await pass(29_000);
    expect(await loading).toEqual({ outcome: "timedOut" });
  });

  test("did not start another item because its own is as far as that one would be", async () => {
    listed = [playing("theirs", 1)];
    await connect();
    const loading = outcome({ items: [{ id: "ours", isFolder: false }] });
    for (let second = 1; second <= 29; second++) {
      listed = [playing("theirs", 1 + second)];
      await pass(1_000);
    }
    expect(await loading).toEqual({ outcome: "timedOut" });
  });
});

test("an item started there after something else played is not of the list this phone sent", async () => {
  await connect();
  const loading = controller.load({ items: [{ id: "film", isFolder: false }] });
  await settle();
  listed = [playing("film", 1)];
  await pass(1_000);
  await loading;
  expect(shown().queueItemIds).toEqual(["film"]);
  for (const itemId of ["theirs", "film"]) {
    listed = [playing(itemId, 1)];
    await pass(1_000);
  }
  expect(shown()).toMatchObject({ itemId: "film", queueItemIds: [] });
});

// An administrator's frames hold every session, an ordinary user's their own only.
test("frames without the device say nothing of it: it is read on", async () => {
  const open = socket();
  controller.setSocket(open);
  listed = [playing("film", 30)];
  await connect();
  for (let second = 1; second <= 20; second++) {
    open.frame({ ...idle, Id: "mine", DeviceId: "here" });
    listed = [playing("film", 30 + second)];
    await pass(1_000);
    expect(shown()).toMatchObject({
      reconnecting: false,
      positionSec: 30 + second,
    });
  }
  expect(ends).toEqual([]);
});

// A phone that slept heard nothing: its clock says nothing of the device until the server answered again.
describe("the phone asleep for a minute", () => {
  const sleep = () => jest.setSystemTime(Date.now() + 60_000);

  test("does not take a play that started meanwhile for one that did not", async () => {
    await connect();
    const loading = controller.load({
      items: [{ id: "film", isFolder: false }],
    });
    await settle();
    sleep();
    listed = [playing("film", 55)];
    await pass(1_000);
    expect(await loading).toEqual({ outcome: "loaded" });
  });

  test("does not take a device that played on for one that hangs", async () => {
    listed = [{ ...playing("film", 30), LastPlaybackCheckIn: "1" }];
    await connect();
    const from = records.length;
    sleep();
    listed = [{ ...playing("film", 90), LastPlaybackCheckIn: "2" }];
    await pass(1_000);
    expect(records.slice(from).map(({ reconnecting }) => reconnecting)).toEqual(
      records.slice(from).map(() => false),
    );
    expect(shown().positionSec).toBe(90);
  });

  test("does not take one that was missing for a moment for one that is gone", async () => {
    listed = [playing("film", 30)];
    await connect();
    listed = [];
    await pass(1_000);
    sleep();
    listed = [playing("film", 90)];
    await pass(1_000);
    expect(ends).toEqual([]);
    expect(shown()).toMatchObject({ reconnecting: false, positionSec: 90 });
  });

  // Right before a wait ran out, the first beat after it must not end what the read is about to say.
  test("does not judge a play about to run out before it asked", async () => {
    await connect();
    const loading = controller.load({
      items: [{ id: "film", isFolder: false }],
    });
    await pass(27_000);
    sleep();
    listed = [playing("film", 55)];
    await pass(1_000);
    expect(await loading).toEqual({ outcome: "loaded" });
  });

  test("asks at once when it wakes", async () => {
    await connect();
    await pass(1_000);
    const before = reads();
    sleep();
    await pass(1_000);
    expect(reads()).toBe(before + 1);
  });
});

describe("asked where the device is", () => {
  test("says what it plays now, nothing, or that the server did not answer", async () => {
    listed = [playing("film", 30)];
    await connect();
    listed = [playing("film", 75)];
    expect(await controller.ask()).toMatchObject({ positionSec: 75 });
    listed = [idle];
    expect(await controller.ask()).toBeNull();
    listed = new Error("network");
    expect(await controller.ask()).toBe("unanswered");
  });
});

// The sheet's "This phone" lets the device go right after it asked it to stop, and a switch stops the one it left.
test("a stop reaches a device that is no longer the target, under the session it had last", async () => {
  const open = socket();
  controller.setSocket(open);
  listed = [playing("film", 30)];
  await connect();
  open.frame({ ...playing("film", 31), Id: "session-2" });
  follow(NO_REMOTE_TARGET);
  await controller.stop(TABLET);
  expect(asked()).toEqual([["playstate", "session-2", "Stop"]]);
});

describe("choosing a device by its Jellyfin id", () => {
  test("says it is only controlled, until it is let go of or another is chosen", async () => {
    expect(await controller.connect("tablet")).toBe(true);
    follow(playOnDoubleTarget(TABLET));
    expect(controller.isOnlyControlled(TABLET)).toBe(true);
    follow(NO_REMOTE_TARGET);
    follow(playOnDoubleTarget(TABLET));
    expect(controller.isOnlyControlled(TABLET)).toBe(false);
  });

  test("a connection that failed leaves nothing to a later choice of the device", async () => {
    expect(await controller.connect("tablet")).toBe(true);
    // Native tried, and is back at none.
    follow(NO_REMOTE_TARGET);
    follow(playOnDoubleTarget(TABLET));
    expect(controller.isOnlyControlled(TABLET)).toBe(false);
  });

  test("lists it natively first, and refuses one the server does not list", async () => {
    expect(await controller.connect("tablet")).toBe(true);
    expect(devices.map(({ id }) => id)).toEqual([TABLET]);
    expect(await controller.connect("other")).toBe(false);
  });
});

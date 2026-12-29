import { SWITCH_LOAD_WINDOW_MS } from "@/constants/Cast";
import {
  type CastMediaStatus,
  NO_REMOTE_TARGET,
  type RemoteTarget,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast";
import { choosePlay, currentPlayChoice } from "./playTarget";
import {
  currentSwitchBack,
  markSwitchCarried,
  switchBackInFlight,
  watchSwitchBack,
} from "./switchBack";

const tv = (id: string, name: string): RemoteTarget => ({
  kind: "cast",
  id,
  name,
  capabilities: { volume: true },
});
const LIVING_ROOM = tv("living-room", "Living room");
// The item the TV left was playing, which a switch carrier takes to the next one.
const CARRIED = "film";
const BEDROOM = tv("bedroom", "Bedroom");

const on = (
  state: RemoteTargetState["state"],
  target: RemoteTarget,
): RemoteTargetState => ({ ...NO_REMOTE_TARGET, state, target });
// How the module reports a failure: the cause, and the TV it belongs to.
const failure = (target: RemoteTarget) => ({
  error: "The receiver never answered the connection",
  failedTarget: target,
});
// A connection that failed: nothing held, with its failure.
const failed = (target: RemoteTarget): RemoteTargetState => ({
  ...NO_REMOTE_TARGET,
  ...failure(target),
});

let listeners: ((state: RemoteTargetState) => void)[] = [];
let mediaListeners: ((status: CastMediaStatus | null) => void)[] = [];
let current: RemoteTargetState = NO_REMOTE_TARGET;
// The network this phone is on, as the app tells one from another.
let network = (_key: string) => {};
const connect = jest.fn(async (_id: string) => true);
const tell = jest.fn();
let stop = () => {};

const publish = (...states: RemoteTargetState[]) => {
  for (const state of states) {
    current = state;
    for (const listener of [...listeners]) listener(state);
  }
};

// A status of the Jellyfin receiver, which names the item it plays.
const media = (
  playerState: CastMediaStatus["playerState"],
  itemId = CARRIED,
) => {
  for (const listener of [...mediaListeners])
    listener({
      playerState,
      mediaInfo: { contentId: null, customData: { itemId }, metadata: null },
    } as unknown as CastMediaStatus);
};

const watch = (initial: RemoteTargetState = on("connected", LIVING_ROOM)) => {
  current = initial;
  stop = watchSwitchBack({
    tell,
    read: () => current,
    listen: (listener) => {
      listeners.push(listener);
      return {
        remove: () => {
          listeners = listeners.filter((l) => l !== listener);
        },
      };
    },
    listenMedia: (listener) => {
      mediaListeners.push(listener);
      return {
        remove: () => {
          mediaListeners = mediaListeners.filter((l) => l !== listener);
        },
      };
    },
    listenNetwork: (listener) => {
      network = listener;
      listener("wifi");
      return () => {
        network = () => {};
      };
    },
    connect,
  });
};

// "Change" to the bedroom from the living room: the living room's session ends, then the bedroom connects.
const change = () =>
  publish(on("ending", LIVING_ROOM), on("connecting", BEDROOM));

beforeEach(() => {
  listeners = [];
  mediaListeners = [];
  connect.mockImplementation(async () => true);
});

afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

// A Change the next TV never took left nothing playing anywhere (the Streamer unplugged as it was tapped, 03/12):
// the app goes back to the TV left, once.
test("a Change the next TV fails goes back to the TV left, once, and says so", async () => {
  watch();
  change();
  publish(failed(BEDROOM));
  await Promise.resolve();

  expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
  expect(tell.mock.calls).toEqual([[LIVING_ROOM]]);
  const wayBack = switchBackInFlight();
  publish(on("connecting", LIVING_ROOM), on("connected", LIVING_ROOM));

  await expect(wayBack).resolves.toMatchObject({
    state: "connected",
    target: { id: LIVING_ROOM.id },
  });
  expect(switchBackInFlight()).toBeNull();
  // Reached, it stays readable for a carrier still reading the item while the app is on that TV; not once it leaves.
  expect(currentSwitchBack()).toBe(wayBack);
  publish(on("ending", LIVING_ROOM));
  expect(currentSwitchBack()).toBeNull();
});

// Over before its request is answered, the way back says nothing.
test.each([
  ["the watcher stopped", () => stop()],
  ["another TV asked for", () => publish(on("connecting", BEDROOM))],
])(
  "a way back over before its request is answered says nothing: %s",
  async (_name, end) => {
    let accept = (_accepted: boolean) => {};
    connect.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve;
        }),
    );
    watch();
    change();
    publish(failed(BEDROOM));
    end();
    accept(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
    expect(tell).not.toHaveBeenCalled();
  },
);

// Never a loop: a way back that fails leaves things as a failed connection does.
test.each([
  ["the TV left fails too", () => publish(failed(LIVING_ROOM))],
  ["the connection is cancelled", () => publish(NO_REMOTE_TARGET)],
])("the way back ends with nothing when %s", async (_name, end) => {
  watch();
  change();
  publish(failed(BEDROOM));
  const wayBack = switchBackInFlight();
  publish(on("connecting", LIVING_ROOM));
  end();

  await expect(wayBack).resolves.toBeNull();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(switchBackInFlight()).toBeNull();
});

test("a way back the module refuses ends with nothing", async () => {
  connect.mockImplementation(async () => false);
  watch();
  change();
  publish(failed(BEDROOM));

  await expect(switchBackInFlight()).resolves.toBeNull();
  expect(switchBackInFlight()).toBeNull();
  // Nothing follows a message that would say so: the failure stays as a failed connection shows it.
  expect(tell).not.toHaveBeenCalled();
});

// The sheet closed drops the failure it showed, which reads as nothing held, before the TV left is connecting.
test("the failure cleared before the TV left connects keeps the way back", async () => {
  watch();
  change();
  publish(failed(BEDROOM));
  const wayBack = switchBackInFlight();
  publish(
    NO_REMOTE_TARGET,
    on("connecting", LIVING_ROOM),
    on("connected", LIVING_ROOM),
  );

  await expect(wayBack).resolves.toMatchObject({ state: "connected" });
});

test.each([
  ["a Change that connects", () => publish(on("connected", BEDROOM))],
  ["a Change cancelled from the sheet", () => publish(NO_REMOTE_TARGET)],
  // The module refused the next TV at once: the TV left still holds the session, and plays on.
  [
    "a Change refused while the TV left still holds",
    () => publish({ ...on("connected", LIVING_ROOM), ...failure(BEDROOM) }),
  ],
])("%s does not go back", (_name, end) => {
  watch();
  publish(on("connecting", BEDROOM));
  end();

  expect(connect).not.toHaveBeenCalled();
  expect(tell).not.toHaveBeenCalled();
  expect(switchBackInFlight()).toBeNull();
});

// A first connection that fails has no TV to go back to.
test("a connection that fails with nothing held before does not go back", () => {
  watch(NO_REMOTE_TARGET);
  publish(on("connecting", BEDROOM), failed(BEDROOM));

  expect(connect).not.toHaveBeenCalled();
  expect(tell).not.toHaveBeenCalled();
});

// T4a (bench 7, 03/12): the Change took, then the next TV's app closed 3 s after the tap, before it played. Nothing
// was played anywhere: a next TV lost while it loads failed the Change as much as one that never connected.
// The film or the queue the TV left played, taken by a switch carrier, marks the Change.
test("a next TV lost while it loads goes back to the TV left, once, and says so", async () => {
  watch();
  change();
  markSwitchCarried(CARRIED);
  publish(on("connected", BEDROOM));
  media("buffering");
  // A receiver lost comes with an error that names it, as a connection that failed does.
  publish(failed(BEDROOM));
  await Promise.resolve();

  expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
  expect(tell.mock.calls).toEqual([[LIVING_ROOM]]);
  const wayBack = switchBackInFlight();
  publish(on("connecting", LIVING_ROOM), on("connected", LIVING_ROOM));
  await expect(wayBack).resolves.toMatchObject({
    target: { id: LIVING_ROOM.id },
  });
});

// A next TV that played and drops later was lost (correctifs 6): the user hears so, and nothing goes back. A Play
// chosen since the carry won over it (review of #2580): the TV left has nothing to go back with either.
test.each([
  ["once it played", () => media("playing")],
  [
    "once a Play chosen since plays another item",
    () => {
      choosePlay();
      media("playing", "film-2");
    },
  ],
  [
    "past the bound of a load",
    () => {
      const now = Date.now();
      jest.spyOn(Date, "now").mockReturnValue(now + SWITCH_LOAD_WINDOW_MS + 1);
    },
  ],
])("a next TV lost %s does not go back", (_name, meanwhile) => {
  watch();
  change();
  markSwitchCarried(CARRIED, currentPlayChoice());
  publish(on("connected", BEDROOM));
  meanwhile();
  publish(failed(BEDROOM));

  expect(connect).not.toHaveBeenCalled();
  expect(tell).not.toHaveBeenCalled();
  expect(switchBackInFlight()).toBeNull();
});

// A next TV already playing something else (another phone's cast) has not taken the Change until it plays what was
// carried: lost before, it still goes back.
test("a next TV lost while it plays another item goes back to the TV left", async () => {
  watch();
  change();
  markSwitchCarried(CARRIED);
  publish(on("connected", BEDROOM));
  media("playing", "another-phone's-film");
  publish(failed(BEDROOM));
  await Promise.resolve();

  expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
  expect(tell.mock.calls).toEqual([[LIVING_ROOM]]);
});

test("a next TV the user stops while it loads does not go back", () => {
  watch();
  change();
  markSwitchCarried(CARRIED);
  publish(on("connected", BEDROOM), on("ending", BEDROOM), NO_REMOTE_TARGET);

  expect(connect).not.toHaveBeenCalled();
});

// The way back is for what the TV left played: a TV left that played nothing has nothing to go back with.
test("a next TV lost while it loads, with nothing carried from the TV left, does not go back", () => {
  watch();
  change();
  publish(on("connected", BEDROOM), failed(BEDROOM));

  expect(connect).not.toHaveBeenCalled();
  expect(tell).not.toHaveBeenCalled();
});

// The next TV unplugged 0.9 s after it was sent the music (27/12): the SDK says reconnecting 19 s after it connected, and
// the loss 34 s after, past the bound of a load.
const cutNextTv = { ...on("connecting", BEDROOM), reconnecting: true };
const loadOnNextTv = () => {
  let now = 1_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  watch();
  change();
  markSwitchCarried(CARRIED, currentPlayChoice());
  publish(on("connected", BEDROOM));
  return (ms: number) => {
    now += ms;
  };
};

test.each([
  ["within the bound of a load", 5_000],
  ["past it", 15_000],
])(
  "a next TV cut while it loads, then lost %s, goes back to the TV left, once",
  async (_name, lostAfter) => {
    const wait = loadOnNextTv();
    wait(18_700);
    publish(cutNextTv);
    wait(lostAfter);
    publish(failed(BEDROOM));
    await Promise.resolve();

    expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
    expect(tell.mock.calls).toEqual([[LIVING_ROOM]]);
    publish(on("connecting", LIVING_ROOM), on("connected", LIVING_ROOM));
    publish({ ...on("connecting", LIVING_ROOM), reconnecting: true });
    publish(failed(LIVING_ROOM));
    expect(connect).toHaveBeenCalledTimes(1);
  },
);

// This phone lost the next TV, which may well play on: going back would leave two TVs playing. A phone off its Wi-Fi
// can be on mobile data, and back on the Wi-Fi before the SDK gives up.
test.each([
  ["without a network as it is cut", ["none"], []],
  ["on mobile data before it is lost", [], ["cellular"]],
  ["off its Wi-Fi and back before it is lost", [], ["none", "wifi"]],
  ["off its Wi-Fi and back before it is cut", ["cellular", "wifi"], []],
])(
  "a next TV this phone loses while it loads does not go back: %s",
  (_name, beforeCut, beforeLoss) => {
    loadOnNextTv();
    for (const key of beforeCut) network(key);
    publish(cutNextTv);
    for (const key of beforeLoss) network(key);
    publish(failed(BEDROOM));

    expect(connect).not.toHaveBeenCalled();
    expect(tell).not.toHaveBeenCalled();
  },
);

// NetInfo says the network again on every change of its signal, and a VPN stays one.
test("a network said again keeps the way back", () => {
  loadOnNextTv();
  network("wifi");
  publish(cutNextTv);
  network("wifi");
  publish(failed(BEDROOM));

  expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
});

test.each([
  ["played before the cut", () => media("playing"), () => {}],
  [
    "came back and played",
    () => {},
    () => {
      publish(on("connected", BEDROOM));
      media("playing");
      publish(cutNextTv);
    },
  ],
])("a next TV that %s does not go back", (_name, before, after) => {
  loadOnNextTv();
  before();
  publish(cutNextTv);
  after();
  publish(failed(BEDROOM));

  expect(connect).not.toHaveBeenCalled();
});

test("a next TV cut past the bound of a load does not go back", () => {
  const wait = loadOnNextTv();
  wait(SWITCH_LOAD_WINDOW_MS + 1);
  publish(cutNextTv, failed(BEDROOM));

  expect(connect).not.toHaveBeenCalled();
});

// Back in time, the next TV has the bound of a load again to play what was carried.
test("a next TV that came back keeps the Change, until it is lost before it plays", () => {
  const wait = loadOnNextTv();
  wait(18_700);
  publish(cutNextTv);
  wait(10_000);
  publish(on("connected", BEDROOM));
  expect(connect).not.toHaveBeenCalled();
  wait(SWITCH_LOAD_WINDOW_MS - 1);
  publish(failed(BEDROOM));

  expect(connect.mock.calls).toEqual([[LIVING_ROOM.id]]);
});

// Never a loop: the TV left, reached again, is not a Change of its own.
test("the TV left lost while it loads on the way back does not go back again", async () => {
  watch();
  change();
  markSwitchCarried(CARRIED);
  publish(failed(BEDROOM));
  publish(on("connecting", LIVING_ROOM), on("connected", LIVING_ROOM));
  publish(failed(LIVING_ROOM));
  await Promise.resolve();

  expect(connect).toHaveBeenCalledTimes(1);
});

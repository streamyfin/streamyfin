import {
  NO_REMOTE_TARGET,
  type RemoteTarget,
  type RemoteTargetState,
} from "@/modules/mpv-player/src/cast";
import { switchBackInFlight, watchSwitchBack } from "./switchBack";

const tv = (id: string, name: string): RemoteTarget => ({
  kind: "cast",
  id,
  name,
  capabilities: { volume: true },
});
const LIVING_ROOM = tv("living-room", "Living room");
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
let current: RemoteTargetState = NO_REMOTE_TARGET;
const connect = jest.fn(async (_id: string) => true);
const tell = jest.fn();
let stop = () => {};

const publish = (...states: RemoteTargetState[]) => {
  for (const state of states) {
    current = state;
    for (const listener of [...listeners]) listener(state);
  }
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
    connect,
  });
};

// "Change" to the bedroom from the living room: the living room's session ends, then the bedroom connects.
const change = () =>
  publish(on("ending", LIVING_ROOM), on("connecting", BEDROOM));

beforeEach(() => {
  listeners = [];
  connect.mockImplementation(async () => true);
});

afterEach(() => stop());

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
});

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

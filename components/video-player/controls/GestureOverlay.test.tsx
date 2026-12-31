import { act, fireEvent, render } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { defaultValues, settingsAtom } from "@/utils/atoms/settings";

/** How long the system takes to answer a brightness change. */
const mockAnswerMs = 24;
jest.mock("expo-brightness", () => ({
  getBrightnessAsync: async () => 0.5,
  setBrightnessAsync: () =>
    new Promise<void>((answer) => setTimeout(answer, mockAnswerMs)),
}));

// Required here rather than imported: an import runs before the mock's delay
// exists.
const { GestureOverlay } =
  require("./GestureOverlay") as typeof import("./GestureOverlay");

// The hold's start and end run on the next animation frame, and its feedback
// fades out on a timer: fake timers run both, and none is left behind.
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

const flush = () =>
  act(async () => {
    jest.runOnlyPendingTimers();
  });

const renderOverlay = async ({ showControls = true } = {}) => {
  const store = createStore();
  store.set(settingsAtom, { ...defaultValues, enableHoldToSpeed: true });
  const onHoldSpeedStart = jest.fn();
  const onHoldSpeedEnd = jest.fn();
  const view = await render(
    <JotaiProvider store={store}>
      <GestureOverlay
        showControls={showControls}
        onToggleControls={() => undefined}
        onSkipForward={() => undefined}
        onSkipBackward={() => undefined}
        onHoldSpeedStart={onHoldSpeedStart}
        onHoldSpeedEnd={onHoldSpeedEnd}
        isPlaying
      />
    </JotaiProvider>,
  );
  const startHold = async () => {
    // With the controls shown, the hold is the overlay's own long press.
    await fireEvent(view.getByTestId("player-gesture-overlay"), "longPress");
    await flush();
    expect(onHoldSpeedStart).toHaveBeenCalledTimes(1);
  };
  const changeSettings = (change: Partial<typeof defaultValues>) =>
    act(async () => {
      store.set(settingsAtom, { ...store.get(settingsAtom), ...change });
    });
  return { view, startHold, changeSettings, onHoldSpeedStart, onHoldSpeedEnd };
};

describe("the player's hold to speed", () => {
  // Turned off mid-hold (a plugin refresh locking the master switch), the
  // release no longer reached the hold's end: playback stayed at the hold
  // speed and every later hold returned early.
  test.each([
    ["the master switch", { enablePlayerGestures: false }],
    ["its own switch", { enableHoldToSpeed: false }],
  ])("ends a hold when %s turns off", async (_name, change) => {
    const { view, startHold, changeSettings, onHoldSpeedEnd } =
      await renderOverlay();
    await startHold();

    await changeSettings(change);
    await flush();

    expect(onHoldSpeedEnd).toHaveBeenCalledTimes(1);
    await view.unmount();
    await flush();
  });

  // With the controls hidden, the long press timer kept the start of the
  // render that armed it: turned off within the delay, the hold still began
  // and the release had no end to call, so playback stayed at the hold speed.
  test.each([
    ["begins and ends", { holdToSpeedRate: 3 }, 1],
    [
      "never begins once turned off during the delay",
      { enablePlayerGestures: false },
      0,
    ],
  ])("with the controls hidden, a hold %s", async (_name, change, holds) => {
    const { view, changeSettings, onHoldSpeedStart, onHoldSpeedEnd } =
      await renderOverlay({ showControls: false });
    const surface = view.getByTestId("player-gesture-surface");
    const touch = { nativeEvent: { pageX: 100, pageY: 600 } };

    await fireEvent(surface, "touchStart", touch);
    await changeSettings(change);
    // The delay, then the frame the hold starts on
    await flush();
    await flush();
    expect(onHoldSpeedStart).toHaveBeenCalledTimes(holds);

    await fireEvent(surface, "touchEnd", touch);
    await flush();
    expect(onHoldSpeedEnd).toHaveBeenCalledTimes(holds);
    await view.unmount();
    await flush();
  });

  test("leaves a hold running while the setting stays on", async () => {
    const { view, startHold, changeSettings, onHoldSpeedEnd } =
      await renderOverlay();
    await startHold();

    await changeSettings({ holdToSpeedRate: 3 });
    await flush();

    expect(onHoldSpeedEnd).not.toHaveBeenCalled();
    await view.unmount();
    await flush();
  });
});

describe("the player's brightness icon", () => {
  const wait = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });

  // Of two quick drags, the first one's icon finished fading as the second
  // ended. A change answered just before that end was drawn after it, which
  // cancelled the hide: the icon stayed for good. Only one moment does it, so
  // every gap over a few frames is tried.
  test("leaves after two quick drags, whatever the time between them", async () => {
    const stuck: number[] = [];
    for (let gap = 0; gap <= 80; gap += 1) {
      const { view } = await renderOverlay({ showControls: false });
      const surface = view.getByTestId("player-gesture-surface");
      let shown = false;
      const drag = async (moves: number) => {
        const touch = (pageY: number) => ({
          nativeEvent: { pageX: 100, pageY },
        });
        await fireEvent(surface, "touchStart", touch(600));
        for (let move = 1; move <= moves; move++) {
          await fireEvent(surface, "touchMove", touch(600 - move * 12));
          await wait(8);
        }
        shown = view.queryByText(/%$/) !== null;
        await fireEvent(surface, "touchEnd", touch(600 - moves * 12));
      };

      await drag(16);
      expect(shown).toBe(true);
      await wait(gap);
      await drag(10);
      await wait(2000);

      if (view.queryByText(/%$/)) stuck.push(gap);
      await view.unmount();
    }
    expect(stuck).toEqual([]);
  });
});

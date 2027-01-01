import { act, render, renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import {
  ControlsHoldProvider,
  useControlsHold,
} from "./contexts/ControlsHoldContext";
import { useControlsTimeout } from "./useControlsTimeout";

const TIMEOUT = 4000;
const onHideControls = jest.fn();

const shown = {
  showControls: true,
  isSliding: false,
  episodeView: false,
  onHideControls,
  timeout: TIMEOUT,
};

const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("useControlsTimeout", () => {
  test("hides the controls once nothing was touched for the whole delay", async () => {
    await renderHook(() => useControlsTimeout(shown));

    await pass(TIMEOUT - 1);
    expect(onHideControls).not.toHaveBeenCalled();
    await pass(1);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  test("a touch starts the delay over", async () => {
    const { result } = await renderHook(() => useControlsTimeout(shown));

    await pass(TIMEOUT - 1);
    await act(async () => result.current.handleControlsInteraction());
    await pass(TIMEOUT - 1);
    expect(onHideControls).not.toHaveBeenCalled();
    await pass(1);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // A second finger on the controls armed the timer under the first one's drag.
  test("a touch during a drag on the bar does not hide them under the finger", async () => {
    const { result } = await renderHook(() =>
      useControlsTimeout({ ...shown, isSliding: true }),
    );

    await act(async () => result.current.handleControlsInteraction());
    await pass(TIMEOUT * 3);

    expect(onHideControls).not.toHaveBeenCalled();
  });

  test("the whole delay is given again when what held them is over", async () => {
    const { result } = await renderHook(() => useControlsTimeout(shown));

    await pass(TIMEOUT - 1);
    let release = () => {};
    await act(async () => {
      release = result.current.holdControls();
    });
    // Touches keep coming while a menu is open: none may arm the delay.
    await act(async () => result.current.handleControlsInteraction());
    await pass(TIMEOUT * 5);
    expect(onHideControls).not.toHaveBeenCalled();

    await act(async () => release());
    await pass(TIMEOUT - 1);
    expect(onHideControls).not.toHaveBeenCalled();
    await pass(1);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // The size panel opens from a menu that closes: the two overlap.
  test("two holds: the first one to end does not let go of the second", async () => {
    const { result } = await renderHook(() => useControlsTimeout(shown));

    let releaseMenu = () => {};
    let releasePanel = () => {};
    await act(async () => {
      releaseMenu = result.current.holdControls();
      releasePanel = result.current.holdControls();
      releaseMenu();
      // Said twice, it still counts once.
      releaseMenu();
    });
    await pass(TIMEOUT * 2);
    expect(onHideControls).not.toHaveBeenCalled();

    await act(async () => releasePanel());
    await pass(TIMEOUT);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });
});

describe("useControlsHold", () => {
  let setHeld: (held: boolean) => void = () => {};
  const Menu = () => {
    setHeld = useControlsHold();
    return null;
  };
  const Player = ({ children }: { children?: ReactNode }) => {
    const { holdControls } = useControlsTimeout(shown);
    return (
      <ControlsHoldProvider value={holdControls}>
        {children}
      </ControlsHoldProvider>
    );
  };

  test("holds from open to closed, however many times each is said", async () => {
    await render(
      <Player>
        <Menu />
      </Player>,
    );

    await act(async () => {
      setHeld(true);
      setHeld(true);
    });
    await pass(TIMEOUT * 2);
    expect(onHideControls).not.toHaveBeenCalled();

    await act(async () => setHeld(false));
    await pass(TIMEOUT);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // An episode change takes the header away with its menu open: nothing is
  // left to say that it closed.
  test("lets go when what was open is removed", async () => {
    const { rerender } = await render(
      <Player>
        <Menu />
      </Player>,
    );
    await act(async () => setHeld(true));

    await rerender(<Player />);
    await pass(TIMEOUT);

    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // Picture in picture removes the whole overlay. The controls it comes back
  // with are the page's: a timer left behind would hide them.
  test("the player leaving with a menu open leaves no timer behind", async () => {
    const { unmount } = await render(
      <Player>
        <Menu />
      </Player>,
    );
    await act(async () => setHeld(true));

    await unmount();
    await pass(TIMEOUT * 2);

    expect(onHideControls).not.toHaveBeenCalled();
  });
});

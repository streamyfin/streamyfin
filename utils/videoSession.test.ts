import { act, renderHook } from "@testing-library/react-native";
import {
  enterVideoSession,
  isVideoSessionOpen,
  msSinceVideoSession,
  useIsVideoSessionOpen,
} from "./videoSession";

describe("the video session", () => {
  test("counts the time since the last player left", () => {
    jest.useFakeTimers();
    expect(msSinceVideoSession()).toBe(Number.POSITIVE_INFINITY);

    const leavePage = enterVideoSession();
    const leaveNative = enterVideoSession();
    jest.advanceTimersByTime(300);
    leavePage();
    jest.advanceTimersByTime(300);
    expect(msSinceVideoSession()).toBe(0);

    leaveNative();
    expect(msSinceVideoSession()).toBe(0);
    jest.advanceTimersByTime(300);
    expect(msSinceVideoSession()).toBe(300);
    jest.useRealTimers();
  });

  test("is open from the moment a player enters until it leaves", () => {
    expect(isVideoSessionOpen()).toBe(false);
    const leave = enterVideoSession();
    expect(isVideoSessionOpen()).toBe(true);
    leave();
    expect(isVideoSessionOpen()).toBe(false);
  });

  // The page player and the native one overlap while one hands over to the
  // other: the first to leave must not close it under the second.
  test("stays open until the last player has left", () => {
    const leavePage = enterVideoSession();
    const leaveNative = enterVideoSession();

    leavePage();
    expect(isVideoSessionOpen()).toBe(true);
    // An effect cleanup that runs twice counts once.
    leavePage();
    expect(isVideoSessionOpen()).toBe(true);

    leaveNative();
    expect(isVideoSessionOpen()).toBe(false);
  });

  test("renders the pages that wait for it when it opens and closes", async () => {
    let renders = 0;
    const { result } = await renderHook(() => {
      renders += 1;
      return useIsVideoSessionOpen();
    });
    expect(result.current).toBe(false);

    let leavePage = () => {};
    let leaveNative = () => {};
    await act(async () => {
      leavePage = enterVideoSession();
    });
    expect(result.current).toBe(true);
    const rendersOnceOpen = renders;

    // A second player and the first one leaving change nothing for a page.
    await act(async () => {
      leaveNative = enterVideoSession();
      leavePage();
    });
    expect(result.current).toBe(true);
    expect(renders).toBe(rendersOnceOpen);

    await act(async () => leaveNative());
    expect(result.current).toBe(false);
  });
});

import { act, renderHook } from "@testing-library/react-native";
import {
  enterVideoSession,
  isVideoSessionOpen,
  useIsVideoSessionOpen,
} from "./videoSession";

describe("the video session", () => {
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

  // The mini player steps aside for a film: it renders from this.
  test("tells what renders from it as players enter and leave", async () => {
    const { result } = await renderHook(() => useIsVideoSessionOpen());
    expect(result.current).toBe(false);

    let leavePage = () => {};
    await act(async () => {
      leavePage = enterVideoSession();
    });
    expect(result.current).toBe(true);

    let leaveNative = () => {};
    await act(async () => {
      leaveNative = enterVideoSession();
      leavePage();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      leaveNative();
    });
    expect(result.current).toBe(false);
  });
});

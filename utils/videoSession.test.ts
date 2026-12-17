import {
  enterVideoSession,
  isVideoSessionOpen,
  onVideoSessionOpened,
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

  // #1727: the music went on under a video; the audio session listens here.
  test("tells its listeners each time a video player enters", () => {
    const opened = jest.fn();
    const unsubscribe = onVideoSessionOpened(opened);
    const leaveFirst = enterVideoSession();
    const leaveSecond = enterVideoSession();
    expect(opened).toHaveBeenCalledTimes(2);

    unsubscribe();
    const leaveThird = enterVideoSession();
    expect(opened).toHaveBeenCalledTimes(2);
    for (const leave of [leaveFirst, leaveSecond, leaveThird]) leave();
  });

  test("a listener that throws does not keep the others from hearing", () => {
    const after = jest.fn();
    const unsubscribeThrowing = onVideoSessionOpened(() => {
      throw new Error("listener failed");
    });
    const unsubscribeAfter = onVideoSessionOpened(after);
    const leave = enterVideoSession();
    expect(after).toHaveBeenCalledTimes(1);
    expect(isVideoSessionOpen()).toBe(true);
    leave();
    unsubscribeThrowing();
    unsubscribeAfter();
  });
});

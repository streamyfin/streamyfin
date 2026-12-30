import { renderHook } from "@testing-library/react-native";
import type { GestureResponderEvent } from "react-native";
import { useGestureDetection } from "./useGestureDetection";

// The hold is a timer, and the tap and the swipe read the clock
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

/**
 * Plays one touch on the default 400 x 800 window and returns what the player
 * heard of it, in order. `path` is where the finger is at each move, as "x,y"
 * from its start, and it lifts at the last one.
 */
const playTouch = async (
  path: string,
  { startY = 400, msPerMove = 16 } = {},
) => {
  const heard: string[] = [];
  const { result, unmount } = await renderHook(() =>
    useGestureDetection({
      onSwipeLeft: () => heard.push("swipe left"),
      onSwipeRight: () => heard.push("swipe right"),
      onVerticalDragStart: (side) => heard.push(`${side} drag`),
      onVerticalDragEnd: (side) => heard.push(`${side} drag end`),
      onTap: () => heard.push("tap"),
      onLongPressStart: () => heard.push("hold"),
      onLongPressEnd: () => heard.push("hold end"),
    }),
  );
  const at = (point: string) => {
    const [x, y] = point.split(",").map(Number);
    return {
      nativeEvent: { pageX: 100 + x, pageY: startY + y },
    } as GestureResponderEvent;
  };

  const moves = path.split(" ");
  result.current.handleTouchStart(at("0,0"));
  for (const point of moves) {
    jest.advanceTimersByTime(msPerMove);
    result.current.handleTouchMove(at(point));
  }
  result.current.handleTouchEnd(at(moves[moves.length - 1]));
  await unmount();
  return heard;
};

describe("a touch on the player's surface", () => {
  // The direction was decided once, at the first move past 8 points, while a
  // side swipe asked for more than 10: one that began slowly was lost.
  test.each([
    ["skips on a slow start to the right", "9,0 30,2 60,4", ["swipe right"]],
    ["skips on a slow start to the left", "-9,0 -30,2 -60,4", ["swipe left"]],
    ["skips on a start on the diagonal", "10,10 60,12", ["swipe right"]],
    [
      "drags after a slip sideways",
      "9,0 9,-30",
      ["left drag", "left drag end"],
    ],
  ])("%s", async (_name, path, heard) => {
    expect(await playTouch(path)).toEqual(heard);
  });

  test.each([
    ["starts a drag at once", "0,-9", ["left drag", "left drag end"]],
    [
      "keeps a drag that turns sideways",
      "0,-9 60,-9",
      ["left drag", "left drag end"],
    ],
    ["keeps a swipe that turns upwards", "20,0 60,-80 90,-80", ["swipe right"]],
    ["does nothing on a diagonal to the end", "10,10 60,60", []],
    ["takes a still finger for a tap", "3,2", ["tap"]],
  ])("%s", async (_name, path, heard) => {
    expect(await playTouch(path)).toEqual(heard);
  });

  test("holds only while the finger has not moved", async () => {
    expect(await playTouch("0,0", { msPerMove: 600 })).toEqual([
      "hold",
      "hold end",
    ]);
    // 9 points settle no direction yet, and still end the hold
    expect(await playTouch("9,0 9,0 9,0", { msPerMove: 300 })).toEqual([]);
  });

  test("ignores a swipe that takes too long or starts at the edge", async () => {
    expect(await playTouch("9,0 60,0 90,0", { msPerMove: 300 })).toEqual([]);
    expect(await playTouch("9,0 60,0 90,0", { startY: 50 })).toEqual([]);
  });
});

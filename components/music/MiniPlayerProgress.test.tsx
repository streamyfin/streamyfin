import { act, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import {
  castNativeModule,
  loadFilm,
  movePosition,
  moveTv,
  players,
  resetPlayers,
  tv,
} from "@/test-utils/miniPlayer";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";
import { MiniPlayerProgress } from "./MiniPlayerProgress";

jest.mock(
  "@/providers/AudiobookPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").audiobookPlayerModule,
);
jest.mock(
  "@/services/audio/AudioSession",
  () => jest.requireActual("@/test-utils/miniPlayer").audioSessionModule,
);

const width = () =>
  StyleSheet.flatten(
    screen.getByTestId("mini-player-progress", { includeHiddenElements: true })
      .props.style,
  ).width;

jest.mock(
  "@/modules/mpv-player/src/cast/CastModule",
  () => jest.requireActual("@/test-utils/miniPlayer").castNativeModule,
);

beforeEach(resetPlayers);
afterEach(() => jest.useRealTimers());

test.each<[MiniPlayerKind, number, number, string]>([
  ["music", 0, 200, "0%"],
  ["music", 100, 200, "50%"],
  ["music", 250, 200, "100%"],
  ["music", 10, 0, "0%"],
  ["book", 100, 200, "50%"],
  ["book", 10, 0, "0%"],
])("%s at %i of %i seconds", async (kind, position, duration, expected) => {
  Object.assign(players, { position, duration });
  await render(<MiniPlayerProgress kind={kind} />);

  expect(width()).toBe(expected);
});

test("follows the position without its parent drawing again", async () => {
  players.duration = 200;
  let parentDraws = 0;
  const Parent = () => {
    parentDraws += 1;
    return <MiniPlayerProgress kind='music' />;
  };
  await render(<Parent />);
  await act(async () => movePosition(100));

  expect(width()).toBe("50%");
  expect(parentDraws).toBe(1);
});

describe("a film on the TV", () => {
  const { getRemotePlayback } = castNativeModule.CastNative;
  const seconds = (count: number) =>
    act(async () => jest.advanceTimersByTime(count * 1000));

  // The TV sends no event while only its position moves.
  test("asks where the TV is each second while it plays", async () => {
    jest.useFakeTimers();
    loadFilm({ positionSec: 600, durationSec: 1200 });
    await render(<MiniPlayerProgress kind='remoteVideo' />);
    expect(width()).toBe("50%");

    getRemotePlayback.mockClear();
    tv.remotePlayback = { ...tv.remotePlayback, positionSec: 900 };
    await seconds(3);

    expect(width()).toBe("75%");
    expect(getRemotePlayback).toHaveBeenCalledTimes(3);
  });

  test("asks nothing while it is paused, and follows what it says", async () => {
    jest.useFakeTimers();
    loadFilm({ phase: "paused", positionSec: 600 });
    await render(<MiniPlayerProgress kind='remoteVideo' />);
    getRemotePlayback.mockClear();
    await seconds(3);
    expect(getRemotePlayback).not.toHaveBeenCalled();

    await act(async () => moveTv({ positionSec: 300 }));
    expect(width()).toBe("25%");
  });

  test("stops asking once it is gone", async () => {
    jest.useFakeTimers();
    loadFilm();
    const { unmount } = await render(<MiniPlayerProgress kind='remoteVideo' />);
    await unmount();
    getRemotePlayback.mockClear();
    await seconds(3);

    expect(getRemotePlayback).not.toHaveBeenCalled();
  });
});

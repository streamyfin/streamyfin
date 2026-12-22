import { act, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { movePosition, players, resetPlayers } from "@/test-utils/miniPlayer";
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

beforeEach(resetPlayers);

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

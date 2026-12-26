import { act, renderHook } from "@testing-library/react-native";
import { runOnJS, type SharedValue } from "react-native-reanimated";
import { makeSharedValue } from "@/test-utils/reanimated";
import { msToTicks } from "@/utils/time";
import { useChapterNavigation } from "./useChapterNavigation";

jest.mock("react-native-reanimated", () => {
  const { reanimatedModule } = jest.requireActual("@/test-utils/reanimated");
  return { ...reanimatedModule, runOnJS: jest.fn(reanimatedModule.runOnJS) };
});

const chapters = [
  { Name: "Opening", StartPositionTicks: msToTicks(10_000) },
  { Name: "Finale", StartPositionTicks: msToTicks(30_000) },
];

const renderNavigation = async (position: number) => {
  const progress = makeSharedValue(position) as SharedValue<number>;
  const seek = jest.fn();
  const rendered = await renderHook(
    (entries: typeof chapters) =>
      useChapterNavigation({
        chapters: entries,
        progress,
        maxMs: 60_000,
        seek,
      }),
    { initialProps: chapters },
  );
  return { ...rendered, progress, seek };
};

test("updates chapter availability on a jump and re-enables Next after Previous", async () => {
  const { result, progress, seek } = await renderNavigation(0);
  const { goToPreviousChapter, goToNextChapter } = result.current;
  expect(result.current.hasPreviousChapter).toBe(false);
  expect(result.current.currentChapter).toBeNull();

  await act(async () => {
    progress.value = 31_000;
  });
  expect(result.current.currentChapter).toBe(chapters[1]);
  expect(result.current.hasNextChapter).toBe(false);
  expect(result.current.hasPreviousChapter).toBe(true);

  await act(async () => goToPreviousChapter());
  expect(seek).toHaveBeenLastCalledWith(10_000);
  expect(result.current.currentChapterIndex).toBe(0);
  expect(result.current.hasNextChapter).toBe(true);

  await act(async () => goToNextChapter());
  expect(seek).toHaveBeenLastCalledWith(30_000);
  expect(result.current.hasNextChapter).toBe(false);
});

test("only crosses to JS when progress reaches another chapter", async () => {
  const { progress } = await renderNavigation(10_000);
  jest.mocked(runOnJS).mockClear();

  await act(async () => {
    progress.value = 29_999;
  });
  expect(runOnJS).not.toHaveBeenCalled();

  await act(async () => {
    progress.value = 30_000;
  });
  expect(runOnJS).toHaveBeenCalledTimes(1);
});

test("updates the index when chapter data changes at a stationary playhead", async () => {
  const { result, rerender } = await renderNavigation(31_000);
  expect(result.current.currentChapterIndex).toBe(1);

  await rerender([chapters[1]]);
  expect(result.current.currentChapterIndex).toBe(0);
  expect(result.current.currentChapter).toBe(chapters[1]);
});

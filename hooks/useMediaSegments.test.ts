import { act, renderHook } from "@testing-library/react-native";
import type { SharedValue } from "react-native-reanimated";
import type { MediaTimeSegment } from "@/providers/Downloads/types";
import type { SegmentBuckets } from "@/utils/segments";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
const mockSettings = { skipIntro: "ask" };
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: mockSettings }),
}));

import { makeSharedValue } from "@/test-utils/reanimated";
import { useMediaSegments } from "./useMediaSegments";

const intro: MediaTimeSegment = { startTime: 0, endTime: 90, text: "Intro" };
const recap: MediaTimeSegment = { startTime: 30, endTime: 60, text: "Recap" };

const buckets = (over: Partial<SegmentBuckets> = {}): SegmentBuckets => ({
  introSegments: [],
  creditSegments: [],
  recapSegments: [],
  commercialSegments: [],
  previewSegments: [],
  ...over,
});

const renderSegments = async (progressMs: number) => {
  const progress = makeSharedValue(progressMs);
  const props = {
    progress: progress as SharedValue<number>,
    maxMs: 600_000,
    seek: jest.fn(),
    play: jest.fn(),
    isPlaying: true,
  };
  const rendered = await renderHook(
    ({ segments }: { segments: SegmentBuckets | undefined }) =>
      useMediaSegments({ ...props, segments }),
    { initialProps: { segments: undefined } },
  );
  return { ...rendered, progress, seek: props.seek };
};

describe("useMediaSegments", () => {
  describe("when auto-skip arms before the segment lists arrive", () => {
    beforeEach(() => {
      jest.useFakeTimers();
      mockSettings.skipIntro = "auto";
    });

    afterEach(() => {
      mockSettings.skipIntro = "ask";
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    test("does not rewind or announce a skip for a passed intro", async () => {
      const { result, progress, rerender, seek } = await renderSegments(0);
      await act(async () => {
        progress.value = 120_000;
        jest.advanceTimersByTime(2000);
      });
      await rerender({ segments: buckets({ introSegments: [intro] }) });

      expect(seek).not.toHaveBeenCalled();
      expect(result.current.skippedNotice).toBeNull();
    });
  });

  // Segments resolve after playback starts; the position then must reflect
  // the live playhead, not the sample taken when the lists were still empty.
  test("reports the live position when segments arrive mid-playback", async () => {
    const { result, progress, rerender } = await renderSegments(0);

    // While the lists are empty the reaction reports nothing, so the state
    // keeps its first sample.
    await act(async () => {
      progress.value = 120_000;
    });
    await act(async () => {
      rerender({ segments: buckets({ introSegments: [intro] }) });
    });

    // 120s is past the 0-90 intro: it must not surface as skippable.
    expect(result.current.activeSegment).toBeNull();
    expect(result.current.showSkipButton).toBe(false);
  });

  test("surfaces the segment containing the position on arrival", async () => {
    const { result, progress, rerender } = await renderSegments(0);

    await act(async () => {
      progress.value = 45_000;
    });
    await act(async () => {
      rerender({ segments: buckets({ recapSegments: [recap] }) });
    });

    expect(result.current.activeSegment?.type).toBe("Recap");
    expect(result.current.showSkipButton).toBe(true);
  });

  test("keeps reporting boundary crossings after arrival", async () => {
    const { result, progress, rerender } = await renderSegments(0);

    await act(async () => {
      progress.value = 30_000;
    });
    await act(async () => {
      rerender({ segments: buckets({ introSegments: [intro] }) });
    });
    expect(result.current.activeSegment?.type).toBe("Intro");

    await act(async () => {
      progress.value = 95_000;
    });
    expect(result.current.activeSegment).toBeNull();
    expect(result.current.showSkipButton).toBe(false);
  });
});

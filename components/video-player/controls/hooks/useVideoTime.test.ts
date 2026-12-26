import { act, renderHook } from "@testing-library/react-native";
import type { SharedValue } from "react-native-reanimated";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

import { makeSharedValue } from "@/test-utils/reanimated";
import { useVideoTime } from "./useVideoTime";

const TAIL_MS = 10_000;
const MAX_MS = 120_000;

const renderVideoTime = async (enabled: boolean, max = MAX_MS) => {
  const progress = makeSharedValue(0);
  const maxValue = makeSharedValue(max);
  const isSeeking = makeSharedValue(false);
  const rendered = await renderHook(() =>
    useVideoTime({
      progress: progress as SharedValue<number>,
      max: maxValue as SharedValue<number>,
      isSeeking: isSeeking as SharedValue<boolean>,
      enabled,
      liveNearEndMs: TAIL_MS,
    }),
  );
  return { ...rendered, progress, max: maxValue, isSeeking };
};

describe("useVideoTime", () => {
  test("a hidden clock only emits the zero crossing, not every second", async () => {
    const { result, progress } = await renderVideoTime(false);

    await act(async () => {
      progress.value = 1_000;
    });
    expect(result.current.currentTime).toBe(1_000);
    expect(result.current.remainingTime).toBe(119_000);

    await act(async () => {
      progress.value = 30_000;
    });
    expect(result.current.currentTime).toBe(1_000);
    expect(result.current.remainingTime).toBe(119_000);
  });

  test("a hidden clock emits again inside the tail window", async () => {
    const { result, progress } = await renderVideoTime(false);

    await act(async () => {
      progress.value = 1_000;
    });
    await act(async () => {
      progress.value = 115_000;
    });
    expect(result.current.currentTime).toBe(115_000);
    expect(result.current.remainingTime).toBe(5_000);

    // While inside, every tick stays live: the countdown reads this value.
    await act(async () => {
      progress.value = 116_000;
    });
    expect(result.current.remainingTime).toBe(4_000);
  });

  test.each([
    ["into the tail window", 1_000, 115_000],
    ["out of the tail window", 115_000, 30_000],
    ["back to zero", 30_000, 0],
    ["away from zero", 0, 30_000],
  ] as const)(
    "a hidden clock updates as soon as a seek %s settles",
    async (_, from, to) => {
      const { result, progress, isSeeking } = await renderVideoTime(false);

      await act(async () => {
        progress.value = from;
      });
      await act(async () => {
        isSeeking.value = true;
        progress.value = to;
      });
      expect(result.current.currentTime).toBe(from);

      await act(async () => {
        isSeeking.value = false;
      });
      expect(result.current.currentTime).toBe(to);
      expect(result.current.remainingTime).toBe(MAX_MS - to);
    },
  );

  test("a hidden clock emits when the duration arrives inside the tail", async () => {
    const { result, progress, max } = await renderVideoTime(false, 0);

    await act(async () => {
      progress.value = 115_000;
    });
    expect(result.current.remainingTime).toBe(-115_000);

    await act(async () => {
      max.value = MAX_MS;
    });
    expect(result.current.remainingTime).toBe(5_000);
  });

  test("a live stream (max of 0) is never inside the tail", async () => {
    const { result, progress } = await renderVideoTime(false, 0);

    await act(async () => {
      progress.value = 1_000;
    });
    expect(result.current.remainingTime).toBe(-1_000);

    await act(async () => {
      progress.value = 30_000;
    });
    expect(result.current.remainingTime).toBe(-1_000);
  });

  test("an enabled clock emits every tick", async () => {
    const { result, progress } = await renderVideoTime(true);

    await act(async () => {
      progress.value = 1_000;
    });
    await act(async () => {
      progress.value = 3_000;
    });
    expect(result.current.currentTime).toBe(3_000);
    expect(result.current.remainingTime).toBe(117_000);
  });
});

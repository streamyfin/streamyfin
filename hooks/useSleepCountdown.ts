import { useEffect, useState } from "react";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";

const SLEEP_COUNTDOWN_TICK_MS = 1_000;

/**
 * What is left of a duration timer, counted down on screen; the engine keeps
 * the real one, which counts played time only: the countdown stops with the
 * music, and a timer set again (`generation`) starts over. What it has counted
 * is read from `readElapsedMs`, which outlives the screens.
 */
export const useSleepCountdown = (
  timer: SleepTimer,
  playing: boolean,
  generation: number,
  readElapsedMs: () => number,
): SleepTimer => {
  const [elapsedMs, setElapsedMs] = useState(readElapsedMs);
  const remaining = timer.mode === "duration" ? timer.remainingMs : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies(generation): a new timer starts the count over
  useEffect(() => {
    const read = () => setElapsedMs(readElapsedMs());
    // At once too: a new timer, even of the same time, starts the count over.
    read();
    if (remaining === null || !playing) return;
    const interval = setInterval(read, SLEEP_COUNTDOWN_TICK_MS);
    return () => clearInterval(interval);
  }, [generation, remaining, playing, readElapsedMs]);
  if (timer.mode !== "duration") return timer;
  return {
    ...timer,
    remainingMs: Math.max(0, timer.remainingMs - elapsedMs),
  };
};

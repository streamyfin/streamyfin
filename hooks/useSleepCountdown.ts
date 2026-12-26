import { useEffect, useState } from "react";
import type { SleepTimer } from "@/utils/audiobooks/sleepTimer";

const SLEEP_COUNTDOWN_TICK_MS = 1_000;

/**
 * What is left of a duration timer, counted down on screen; the engine keeps
 * the real one, which counts played time only: the countdown stops with the
 * music, and a timer set again (`generation`) starts over.
 */
export const useSleepCountdown = (
  timer: SleepTimer,
  playing: boolean,
  generation: number,
): SleepTimer => {
  const [elapsedMs, setElapsedMs] = useState(0);
  const remaining = timer.mode === "duration" ? timer.remainingMs : null;
  // A new timer, even of the same time, starts the count over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new timer starts the count over
  useEffect(() => {
    setElapsedMs(0);
  }, [generation, remaining]);
  useEffect(() => {
    if (remaining === null || !playing) return;
    // Counted from the clock: in the background the ticks stop, the music not.
    let last = Date.now();
    const interval = setInterval(() => {
      const now = Date.now();
      const step = now - last;
      last = now;
      setElapsedMs((elapsed) => elapsed + step);
    }, SLEEP_COUNTDOWN_TICK_MS);
    return () => clearInterval(interval);
  }, [remaining, playing]);
  if (timer.mode !== "duration") return timer;
  return {
    ...timer,
    remainingMs: Math.max(0, timer.remainingMs - elapsedMs),
  };
};

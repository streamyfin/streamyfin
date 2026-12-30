import { useEffect, useState } from "react";
import { DOWNLOAD_STALL_AFTER_MS } from "@/constants/Downloads";
import type { JobStatus } from "@/providers/Downloads/types";

/**
 * Whether a running download has gone quiet. A stall sends no event, so nothing re-renders the
 * card and it would keep showing the last speed for as long as the stall lasts: only a timer can
 * notice. Holding the update it fired for, and not a flag, clears the stall on the next event.
 */
export function useDownloadStalled(process: JobStatus): boolean {
  // Until the first byte, quiet is counted from startTime, or timestamp for
  // restored and pre-start jobs: a preparing transcode sends nothing at all.
  const lastUpdate = (
    process.lastProgressUpdateTime ??
    process.startTime ??
    process.timestamp
  )?.getTime();
  const isRunning = process.status === "downloading";
  const remaining =
    lastUpdate !== undefined
      ? lastUpdate + DOWNLOAD_STALL_AFTER_MS - Date.now()
      : undefined;
  // Report an already-elapsed stall on first render to avoid a one-frame flash
  // of stale speed and skip scheduling a timer with a negative delay.
  const isAlreadyStalled = remaining !== undefined && remaining <= 0;
  const [stalledForTimestamp, setStalledForTimestamp] = useState<number>();

  // biome-ignore lint/correctness/useExhaustiveDependencies(isAlreadyStalled): changes once, when remaining reaches zero
  // biome-ignore lint/correctness/useExhaustiveDependencies(remaining): remaining is new on every render and would restart the timer
  useEffect(() => {
    if (
      !isRunning ||
      lastUpdate === undefined ||
      remaining === undefined ||
      remaining <= 0
    ) {
      return;
    }

    const timeout = setTimeout(
      () => setStalledForTimestamp(lastUpdate),
      remaining,
    );
    return () => clearTimeout(timeout);
  }, [isRunning, lastUpdate, isAlreadyStalled]);

  return (
    isRunning &&
    lastUpdate !== undefined &&
    (isAlreadyStalled || stalledForTimestamp === lastUpdate)
  );
}

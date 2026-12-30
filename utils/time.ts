import {
  JELLYFIN_TICKS_PER_MS,
  JELLYFIN_TICKS_PER_SECOND,
} from "@/constants/Jellyfin";

const TICKS_PER_MINUTE = 60 * JELLYFIN_TICKS_PER_SECOND;
const TICKS_PER_HOUR = 60 * TICKS_PER_MINUTE;

/**
 * Converts ticks to a formatted string of hours and minutes.
 * Jellyfin ticks are 100 ns each.
 *
 * @param ticks The duration in Jellyfin ticks.
 * @returns A string formatted as "Xh Ym" where X is hours and Y is minutes.
 */
export const runtimeTicksToMinutes = (
  ticks: number | null | undefined,
): string => {
  if (!ticks) return "0h 0m";

  const hours = Math.floor(ticks / TICKS_PER_HOUR);
  const minutes = Math.floor((ticks % TICKS_PER_HOUR) / TICKS_PER_MINUTE);

  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
};

export const runtimeTicksToSeconds = (
  ticks: number | null | undefined,
): string => {
  if (!ticks) return "0h 0m";

  const hours = Math.floor(ticks / TICKS_PER_HOUR);
  const minutes = Math.floor((ticks % TICKS_PER_HOUR) / TICKS_PER_MINUTE);
  const seconds = Math.floor(
    (ticks % TICKS_PER_MINUTE) / JELLYFIN_TICKS_PER_SECOND,
  );

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
};

// t: ms
export const formatTimeString = (
  t: number | null | undefined,
  unit: "s" | "ms" | "tick" = "ms",
): string => {
  if (t === null || t === undefined || !Number.isFinite(t)) return "0:00";

  let seconds: number;
  switch (unit) {
    case "s":
      seconds = Math.floor(t);
      break;
    case "ms":
      seconds = Math.floor(t / 1000);
      break;
    case "tick":
      seconds = Math.floor(t / JELLYFIN_TICKS_PER_SECOND);
      break;
    default:
      seconds = Math.floor(t / 1000); // Default to ms if an invalid type is provided
  }

  if (seconds < 0) return "0:00";

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.floor(seconds % 60);

  if (hours > 0) {
    return `${hours}h ${minutes}m ${remainingSeconds}s`;
  }
  return `${minutes}m ${remainingSeconds}s`;
};

export const secondsToTicks = (seconds?: number | undefined) => {
  if (!seconds) return 0;
  return Math.floor(seconds * JELLYFIN_TICKS_PER_SECOND);
};

export const ticksToSeconds = (ticks?: number | undefined) => {
  if (!ticks) return 0;
  return Math.floor(ticks / JELLYFIN_TICKS_PER_SECOND);
};

export const msToTicks = (ms?: number | undefined) => {
  if (!ms) return 0;
  return Math.floor(ms * JELLYFIN_TICKS_PER_MS);
};

export const ticksToMs = (ticks?: number | undefined) => {
  if (!ticks) return 0;
  return Math.floor(ticks / JELLYFIN_TICKS_PER_MS);
};

export const secondsToMs = (seconds?: number | undefined) => {
  if (!seconds) return 0;
  return Math.floor(seconds * 1000);
};

export const msToSeconds = (ms?: number | undefined) => {
  if (!ms) return 0;
  return Math.floor(ms / 1000);
};

/**
 * Formats ticks to a compact duration string (MM:SS or HH:MM:SS).
 * Useful for music track durations.
 */
export const formatDuration = (ticks: number | null | undefined): string => {
  if (!ticks) return "0:00";

  const totalSeconds = Math.floor(ticks / JELLYFIN_TICKS_PER_SECOND);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

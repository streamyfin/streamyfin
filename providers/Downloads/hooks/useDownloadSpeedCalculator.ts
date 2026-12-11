import {
  DOWNLOAD_ETA_EMA_ALPHA,
  DOWNLOAD_ETA_EMA_RESET_RATIO,
  DOWNLOAD_SPEED_MAX_BYTES_PER_SECOND,
  DOWNLOAD_SPEED_MIN_ELAPSED_MS,
  DOWNLOAD_SPEED_WINDOW_MS,
} from "@/constants/Downloads";

interface SpeedDataPoint {
  timestamp: number;
  bytesDownloaded: number;
}

// Private state
const dataPoints = new Map<string, SpeedDataPoint[]>();

function isValidBytes(bytes: number): boolean {
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0;
}

function isValidTimestamp(timestamp: number): boolean {
  return (
    typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0
  );
}

export function addSpeedDataPoint(
  processId: string,
  bytesDownloaded: number,
): void {
  // Validate input
  if (!isValidBytes(bytesDownloaded)) {
    console.warn(
      `[SpeedCalc] Invalid bytes value for ${processId}: ${bytesDownloaded}`,
    );
    return;
  }

  const now = Date.now();

  if (!isValidTimestamp(now)) {
    console.warn(`[SpeedCalc] Invalid timestamp: ${now}`);
    return;
  }

  if (!dataPoints.has(processId)) {
    dataPoints.set(processId, []);
  }

  const points = dataPoints.get(processId)!;

  // Validate that bytes are increasing (or at least not decreasing)
  if (points.length > 0) {
    const lastPoint = points[points.length - 1];
    if (bytesDownloaded < lastPoint.bytesDownloaded) {
      console.warn(
        `[SpeedCalc] Bytes decreased for ${processId}: ${lastPoint.bytesDownloaded} -> ${bytesDownloaded}. Resetting.`,
      );
      // Reset the data for this process
      points.length = 0;
      emaETA.delete(processId);
    }
  }

  // Add new data point
  points.push({
    timestamp: now,
    bytesDownloaded,
  });

  // Remove data points older than the window
  const cutoffTime = now - DOWNLOAD_SPEED_WINDOW_MS;
  let evicted = false;
  while (points.length > 0 && points[0].timestamp < cutoffTime) {
    points.shift();
    evicted = true;
  }
  if (evicted && points.length === 1) {
    emaETA.delete(processId);
  }
}

// Bytes over elapsed time, and not an average of the gaps between events: progress arrives in
// bursts, and a weighted average of the gaps let the last few events of a lull decide the number.
export function calculateSpeed(processId: string): number | undefined {
  const points = dataPoints.get(processId);

  // Two points give a rate; how far apart they are decides whether it can be trusted. A count
  // of events would not: native reports only when bytes arrive, so a slow transcode sends few.
  if (!points || points.length < 2) {
    return undefined;
  }

  const oldest = points[0];
  const newest = points[points.length - 1];

  // Validate data points
  if (
    !isValidBytes(oldest.bytesDownloaded) ||
    !isValidBytes(newest.bytesDownloaded) ||
    !isValidTimestamp(oldest.timestamp) ||
    !isValidTimestamp(newest.timestamp)
  ) {
    console.warn(`[SpeedCalc] Invalid data points for ${processId}`);
    return undefined;
  }

  const timeDelta = (newest.timestamp - oldest.timestamp) / 1000; // seconds
  const bytesDelta = newest.bytesDownloaded - oldest.bytesDownloaded;

  if (timeDelta * 1000 < DOWNLOAD_SPEED_MIN_ELAPSED_MS) {
    return undefined;
  }

  if (bytesDelta < 0) {
    console.warn(
      `[SpeedCalc] Negative bytes delta for ${processId}: ${bytesDelta}`,
    );
    return undefined;
  }

  const speed = bytesDelta / timeDelta; // bytes per second

  // Sanity check: if speed is unrealistically high, something is wrong
  if (
    !Number.isFinite(speed) ||
    speed < 0 ||
    speed > DOWNLOAD_SPEED_MAX_BYTES_PER_SECOND
  ) {
    console.warn(`[SpeedCalc] Unrealistic speed for ${processId}: ${speed}`);
    return undefined;
  }

  return speed;
}

// Calculate ETA in seconds
export function calculateETA(
  processId: string,
  bytesDownloaded: number,
  totalBytes: number,
): number | undefined {
  const speed = calculateSpeed(processId);

  if (!speed || speed <= 0 || !totalBytes || totalBytes <= 0) {
    return undefined;
  }

  const bytesRemaining = totalBytes - bytesDownloaded;
  if (bytesRemaining <= 0) {
    return 0;
  }

  const secondsRemaining = bytesRemaining / speed;

  // Sanity check
  if (!Number.isFinite(secondsRemaining) || secondsRemaining < 0) {
    return undefined;
  }

  return secondsRemaining;
}

// Calculate smoothed ETA using Exponential Moving Average (EMA)
// This provides much smoother ETA estimates, reducing jumpy time estimates
const emaETA = new Map<string, number>();

export function calculateSmoothedETA(
  processId: string,
  bytesDownloaded: number,
  totalBytes: number,
): number | undefined {
  const currentETA = calculateETA(processId, bytesDownloaded, totalBytes);

  if (currentETA === undefined) {
    return undefined;
  }

  const previousEma = emaETA.get(processId);

  if (
    previousEma === undefined ||
    previousEma > currentETA * DOWNLOAD_ETA_EMA_RESET_RATIO ||
    currentETA > previousEma * DOWNLOAD_ETA_EMA_RESET_RATIO
  ) {
    emaETA.set(processId, currentETA);
    return currentETA;
  }

  // EMA formula: EMA(t) = α * current + (1 - α) * EMA(t-1)
  // Lower alpha = smoother but slower to respond
  const smoothed =
    DOWNLOAD_ETA_EMA_ALPHA * currentETA +
    (1 - DOWNLOAD_ETA_EMA_ALPHA) * previousEma;

  emaETA.set(processId, smoothed);
  return smoothed;
}

export function clearSpeedData(processId: string): void {
  dataPoints.delete(processId);
  emaETA.delete(processId);
}

export function resetAllSpeedData(): void {
  dataPoints.clear();
  emaETA.clear();
}

// Debug function to inspect current state
export function getSpeedDataDebug(
  processId: string,
): SpeedDataPoint[] | undefined {
  return dataPoints.get(processId);
}

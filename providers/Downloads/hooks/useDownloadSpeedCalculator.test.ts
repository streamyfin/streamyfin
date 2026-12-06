import {
  DOWNLOAD_ETA_EMA_ALPHA,
  DOWNLOAD_ETA_EMA_RESET_RATIO,
  DOWNLOAD_SPEED_MIN_ELAPSED_MS,
  DOWNLOAD_SPEED_WINDOW_MS,
} from "@/constants/Downloads";
import {
  addSpeedDataPoint,
  calculateETA,
  calculateSmoothedETA,
  calculateSpeed,
  resetAllSpeedData,
} from "./useDownloadSpeedCalculator";

const KB = 1024;
const MB = 1024 * 1024;
const ID = "item";

describe("download speed", () => {
  let now: number;

  /** Feeds one progress event, the way native delivers them. */
  const report = (afterMs: number, bytes: number) => {
    now += afterMs;
    addSpeedDataPoint(ID, bytes);
  };

  beforeEach(() => {
    now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    resetAllSpeedData();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reads a steady transfer at its real rate", () => {
    let bytes = 0;
    for (let i = 0; i < 40; i++) {
      bytes += 2.5 * MB;
      report(500, bytes);
    }

    expect(calculateSpeed(ID)! / MB).toBeCloseTo(5, 1);
  });

  it("holds a bursty transfer near its average through the lull", () => {
    // A 49 MB burst and then 4.5 s of trickle, 10 MB/s overall. The card read 2.52 MB/s here
    // when the newest few events outweighed the burst before them.
    let bytes = 0;
    for (let cycle = 0; cycle < 8; cycle++) {
      bytes += 49 * MB;
      report(500, bytes);
      for (let i = 0; i < 9; i++) {
        bytes += MB / 9;
        report(500, bytes);
      }
    }

    expect(calculateSpeed(ID)! / MB).toBeGreaterThan(8);
  });

  it("follows a real slowdown once it has lasted the window", () => {
    let bytes = 0;
    for (let i = 0; i < 100; i++) {
      bytes += 2.5 * MB;
      report(500, bytes);
    }
    for (let i = 0; i < 40; i++) {
      bytes += 0.05 * MB;
      report(500, bytes);
    }

    expect(calculateSpeed(ID)! / MB).toBeCloseTo(0.1, 1);
  });

  it("projects the ETA from the same speed the card shows", () => {
    // 56 MB left at 2.5 MB/s, with a lull at the end that must not turn it into half an hour.
    let bytes = 300 * MB;
    for (let cycle = 0; cycle < 8; cycle++) {
      bytes += 24 * MB;
      report(500, bytes);
      for (let i = 0; i < 9; i++) {
        bytes += MB / 9;
        report(500, bytes);
      }
    }

    const speed = calculateSpeed(ID)!;
    const eta = calculateETA(ID, bytes, bytes + 56 * MB)!;

    expect(eta).toBeCloseTo((56 * MB) / speed, 3);
    expect(eta).toBeLessThan(60);
  });

  it("reads a slow transcode whose events arrive seconds apart", () => {
    // Native reports only when bytes arrive, so a slow transcode put fewer than five events in
    // the window and the card showed no speed at all while it downloaded (The Hobbit at ~0.3 MB/s).
    let bytes = 0;
    for (let i = 0; i < 10; i++) {
      bytes += MB;
      report(4000, bytes);
    }

    expect(calculateSpeed(ID)! / MB).toBeCloseTo(0.25, 2);
  });

  it("has no speed until there are enough samples to trust", () => {
    report(500, MB);
    report(500, 2 * MB);

    expect(calculateSpeed(ID)).toBeUndefined();
  });

  it("resets smoothed ETA after a stall longer than the speed window", () => {
    // Blending 80% of a pre-stall EMA after a long gap keeps a stale ETA
    // on screen instead of reflecting the rate when progress resumes.
    const totalBytes = 200 * MB;
    const elapsedSec = DOWNLOAD_SPEED_MIN_ELAPSED_MS / 1000;

    // Fast transfer before the stall (10 MB/s) seeds the smoothed ETA.
    let bytes = 0;
    report(0, bytes);
    bytes = 10 * MB * elapsedSec;
    report(DOWNLOAD_SPEED_MIN_ELAPSED_MS, bytes);
    expect(calculateSmoothedETA(ID, bytes, totalBytes)).toBeCloseTo(
      (totalBytes - bytes) / (10 * MB),
      2,
    );

    // Stall past the speed window, then resume at 1 MB/s.
    bytes += MB;
    report(DOWNLOAD_SPEED_WINDOW_MS + 1000, bytes);
    expect(calculateSmoothedETA(ID, bytes, totalBytes)).toBeUndefined();

    bytes += MB * elapsedSec;
    report(DOWNLOAD_SPEED_MIN_ELAPSED_MS, bytes);

    expect(calculateSmoothedETA(ID, bytes, totalBytes)).toBeCloseTo(
      (totalBytes - bytes) / MB,
      2,
    );
  });

  it("keeps the reset sample when reported bytes decrease", () => {
    // A retry restarts progress from 0. Dropping the triggering sample leaves
    // the fresh window empty so the next event cannot produce a speed yet.
    jest.spyOn(console, "warn").mockImplementation(() => {});

    const totalBytes = 200 * MB;
    const elapsedSec = DOWNLOAD_SPEED_MIN_ELAPSED_MS / 1000;
    report(0, 0);
    report(DOWNLOAD_SPEED_MIN_ELAPSED_MS, 20 * MB * elapsedSec);
    expect(
      calculateSmoothedETA(ID, 20 * MB * elapsedSec, totalBytes),
    ).toBeDefined();

    // Retry restarts from 0, then transfers at 2 MB/s.
    report(500, 0);
    const nextBytes = 2 * MB * elapsedSec;
    report(DOWNLOAD_SPEED_MIN_ELAPSED_MS, nextBytes);

    expect(calculateSpeed(ID)! / MB).toBeCloseTo(2, 2);
    expect(calculateSmoothedETA(ID, nextBytes, totalBytes)).toBeCloseTo(
      (totalBytes - nextBytes) / (2 * MB),
      2,
    );
  });

  it("keeps speed and smoothed ETA coherent across early lulls of an anchored bursty transfer", () => {
    // First 8 KiB chunk anchors t=0; each 5 s cycle delivers a 10 MiB burst in 500 ms
    // followed by 4.5 s of 10 KiB / 500 ms trickle (~2 MB/s average).
    const totalBytes = 120 * MB;
    let bytes = 8 * KB;
    report(0, bytes);

    const lullEndSpeeds: number[] = [];
    const lullEndEtas: number[] = [];

    for (let cycle = 0; cycle < 3; cycle++) {
      bytes += 10 * MB;
      report(500, bytes);
      calculateSmoothedETA(ID, bytes, totalBytes);

      let lastEta: number | undefined;
      for (let i = 0; i < 9; i++) {
        bytes += 10 * KB;
        report(500, bytes);
        lastEta = calculateSmoothedETA(ID, bytes, totalBytes);
        if (cycle >= 1) {
          expect(lastEta).toBeDefined();
          expect(lastEta!).toBeLessThan(90);
        }
      }

      lullEndSpeeds.push(calculateSpeed(ID)! / MB);
      lullEndEtas.push(lastEta!);
    }

    // Lull-2 and lull-3 hold near the ~2 MB/s average and keep ETA well under 90 s.
    expect(lullEndSpeeds[1]).toBeCloseTo(2, 1);
    expect(lullEndSpeeds[2]).toBeCloseTo(2, 1);
    expect(lullEndEtas[1]).toBeLessThan(90);
    expect(lullEndEtas[2]).toBeLessThan(90);
  });

  it("snaps smoothed ETA when raw ETA shifts past the reset ratio", () => {
    const totalBytes = 200 * MB;

    // Slow -> fast recovery: seed EMA at a slow rate, then burst within the same window.
    let bytes = 0;
    report(0, bytes);
    for (let i = 0; i < 3; i++) {
      bytes += 0.1 * MB;
      report(1000, bytes);
    }
    const slowEta = calculateSmoothedETA(ID, bytes, totalBytes)!;

    bytes += 40 * MB;
    report(1000, bytes);
    const fastRawEta = calculateETA(ID, bytes, totalBytes)!;
    expect(slowEta).toBeGreaterThan(fastRawEta * DOWNLOAD_ETA_EMA_RESET_RATIO);
    expect(calculateSmoothedETA(ID, bytes, totalBytes)).toBeCloseTo(
      fastRawEta,
      5,
    );

    // Fast -> slow drop: seed EMA at a fast rate, then slide the window to a slow rate.
    resetAllSpeedData();
    const dropTotalBytes = 500 * MB;
    bytes = 0;
    report(0, bytes);
    for (let i = 0; i < 15; i++) {
      bytes += 10 * MB;
      report(1000, bytes);
    }
    const fastEta = calculateSmoothedETA(ID, bytes, dropTotalBytes)!;

    for (let i = 0; i < 15; i++) {
      bytes += 0.5 * MB;
      report(1000, bytes);
    }
    const slowRawEta = calculateETA(ID, bytes, dropTotalBytes)!;
    expect(slowRawEta).toBeGreaterThan(fastEta * DOWNLOAD_ETA_EMA_RESET_RATIO);
    expect(calculateSmoothedETA(ID, bytes, dropTotalBytes)).toBeCloseTo(
      slowRawEta,
      5,
    );
  });

  it("applies EMA smoothing when raw ETA shifts stay within the reset ratio", () => {
    const totalBytes = 200 * MB;

    report(0, 0);
    report(2000, 20 * MB);
    const first = calculateSmoothedETA(ID, 20 * MB, totalBytes)!;

    // Slight slowdown: stays within DOWNLOAD_ETA_EMA_RESET_RATIO, so EMA blends it.
    report(2000, 30 * MB);
    const secondRaw = calculateETA(ID, 30 * MB, totalBytes)!;
    expect(secondRaw).toBeLessThanOrEqual(first * DOWNLOAD_ETA_EMA_RESET_RATIO);
    const second = calculateSmoothedETA(ID, 30 * MB, totalBytes)!;
    expect(second).toBeCloseTo(
      DOWNLOAD_ETA_EMA_ALPHA * secondRaw + (1 - DOWNLOAD_ETA_EMA_ALPHA) * first,
      5,
    );

    // Slight speedup: also stays within ratio and continues EMA smoothing.
    report(1000, 45 * MB);
    const thirdRaw = calculateETA(ID, 45 * MB, totalBytes)!;
    expect(second).toBeLessThanOrEqual(thirdRaw * DOWNLOAD_ETA_EMA_RESET_RATIO);
    const third = calculateSmoothedETA(ID, 45 * MB, totalBytes)!;
    expect(third).toBeCloseTo(
      DOWNLOAD_ETA_EMA_ALPHA * thirdRaw + (1 - DOWNLOAD_ETA_EMA_ALPHA) * second,
      5,
    );
  });
});

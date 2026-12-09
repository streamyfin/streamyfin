import type { RepeatMode } from "./queue";

/**
 * Playback reports go to the server one at a time, in the order they were
 * made: a stop sent after the next start would end the new session. No JS
 * timer anywhere, since Android freezes them while the screen is locked; the
 * time limit of a report is the timeout of its own request, set by `send`.
 */

export interface PlaybackReport {
  kind: "start" | "progress" | "stop";
  /** The queue entry the report is about. */
  key: string;
  itemId: string;
  playSessionId: string | null;
  mediaSourceId: string | null;
  positionTicks: number;
  isPaused: boolean;
  playMethod: "DirectPlay" | "DirectStream" | "Transcode";
  /** The queue's modes, which a remote control shows from the reports. */
  repeat?: RepeatMode;
  shuffled?: boolean;
}

export interface ReportQueue {
  push(report: PlaybackReport): void;
  /** Resolves once everything pushed so far has been sent or dropped. */
  settled(): Promise<void>;
  clear(): void;
}

interface Numbered {
  seq: number;
  report: PlaybackReport;
}

export const createReportQueue = (
  send: (report: PlaybackReport) => Promise<void>,
): ReportQueue => {
  const waiting: Numbered[] = [];
  const waiters: Array<{ upTo: number; resolve: () => void }> = [];
  let inFlight: Numbered | null = null;
  let lastSeq = 0;

  const isDoneUpTo = (upTo: number) =>
    (!inFlight || inFlight.seq > upTo) &&
    waiting.every((numbered) => numbered.seq > upTo);

  const resolveWaiters = () => {
    for (let at = waiters.length - 1; at >= 0; at--) {
      if (isDoneUpTo(waiters[at].upTo)) {
        waiters[at].resolve();
        waiters.splice(at, 1);
      }
    }
  };

  const finish = () => {
    inFlight = null;
    sendNext();
  };

  const sendNext = () => {
    const next = waiting.shift();
    if (!next) {
      resolveWaiters();
      return;
    }
    inFlight = next;
    resolveWaiters();
    let sending: Promise<void>;
    try {
      sending = Promise.resolve(send(next.report));
    } catch (error) {
      sending = Promise.reject(error);
    }
    // A failed report is dropped: the next one carries the newer state.
    sending.then(finish, finish);
  };

  return {
    push(report) {
      const numbered = { seq: ++lastSeq, report };
      const last = waiting[waiting.length - 1];
      // Only the newest waiting progress of the same entry gives way, so a
      // progress never jumps over a start or a stop.
      if (
        report.kind === "progress" &&
        last?.report.kind === "progress" &&
        last.report.key === report.key
      ) {
        waiting[waiting.length - 1] = numbered;
      } else {
        waiting.push(numbered);
      }
      if (!inFlight) sendNext();
    },
    settled() {
      if (isDoneUpTo(lastSeq)) return Promise.resolve();
      return new Promise<void>((resolve) =>
        waiters.push({ upTo: lastSeq, resolve }),
      );
    },
    clear() {
      waiting.length = 0;
      resolveWaiters();
    },
  };
};

import { PLAYBACK_REPORT_TIMEOUT_MS } from "@/constants/Playback";

type ReportKind = "start" | "progress" | "final-progress" | "stop";

/**
 * Jellyfin maintains one playback state per device, including across media
 * sessions. Preserve native event order across every Start/Progress/Stop write.
 */
export class NativePlaybackReportQueue {
  private tail: Promise<void> = Promise.resolve();
  private inFlight?: { session: object; cancel: () => void };
  private closedSessions = new WeakSet<object>();
  private waiting = 0;
  private latestProgress = new WeakMap<object, object>();

  constructor(private readonly timeoutMs = PLAYBACK_REPORT_TIMEOUT_MS) {}

  /**
   * The queue moves on and the caller sees a failure. The request is
   * cancelled first: one still on its way could reach the server after the
   * reports behind it and put an older state back.
   */
  private bounded(
    session: object,
    report: (signal: AbortSignal) => Promise<unknown>,
  ) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      report(controller.signal),
      new Promise<void>((resolve, reject) => {
        this.inFlight = {
          session,
          cancel: () => {
            controller.abort();
            resolve();
          },
        };
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("Playback report timed out"));
        }, this.timeoutMs);
      }),
    ]).finally(() => {
      clearTimeout(timer);
      this.inFlight = undefined;
    });
  }

  cancelInFlight(session: object) {
    if (this.inFlight?.session === session) this.inFlight.cancel();
  }

  closeSession(session: object) {
    this.closedSessions.add(session);
  }

  /**
   * Keeps every report queued after this behind `wait`: a new film's start
   * and progress wait for the music's or the book's pause to reach the
   * server. The caller bounds the wait; a rejection holds no longer.
   */
  hold(wait: Promise<unknown>) {
    this.tail = this.tail
      .then(() => wait)
      .then(
        () => {},
        () => {},
      );
  }

  enqueue<T extends object>(
    session: object,
    kind: ReportKind,
    snapshot: T,
    report: (snapshot: T, signal: AbortSignal) => Promise<unknown>,
  ): Promise<void> {
    // Native reporting DTOs contain scalar session fields. Copy before any
    // subsequent decoder tick, drift correction or ref replacement can run.
    const payload = { ...snapshot };
    if (kind === "stop") this.closeSession(session);
    const queuedBehindAnother = this.waiting > 0;
    this.waiting++;
    if (kind === "progress") this.latestProgress.set(session, payload);
    const request = this.tail.then(async () => {
      try {
        if (kind === "progress") {
          if (this.closedSessions.has(session)) return;
          // The SDK client has no timeout. Behind a server that stopped
          // answering, ticks would otherwise pile up and drain one per
          // timeout: only the newest position is still worth sending.
          if (
            queuedBehindAnother &&
            this.latestProgress.get(session) !== payload
          )
            return;
        }
        await this.bounded(session, (signal) => report(payload, signal));
      } finally {
        this.waiting--;
      }
    });
    // A failed HTTP write must not suppress a later pause, Stop or new Start.
    this.tail = request.catch(() => {});
    return request;
  }
}

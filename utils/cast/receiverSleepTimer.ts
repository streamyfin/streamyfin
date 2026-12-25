import {
  type JellyfinCastSession,
  type ReceiverMessage,
  sendJellyfinCastCommand,
} from "./jellyfinReceiver";

/**
 * Our receiver keeps a sleep timer itself, so it holds with the phone asleep
 * or gone: after a time played, at the end of the item playing, or at a
 * position of it. At its end the TV does what Stop does. It tells every sender
 * of the timer on every change, at its end, and after each answer to
 * GetCapabilities while one runs. See
 * `e2e/fixtures/receiver-protocol/sleep-timer.json`.
 */

/** SetSleepTimer, in one of four forms: it replaces the timer the TV runs. */
export type ReceiverSleepTimerRequest =
  | { mode: "duration"; seconds: number }
  | { mode: "endOfItem" }
  | { mode: "position"; positionSeconds: number }
  | { mode: "off" };

export type ReceiverSleepTimerMode = ReceiverSleepTimerRequest["mode"];

/** The timer the TV says it runs, or that it ended (`expired`). */
export interface ReceiverSleepTimer {
  mode: ReceiverSleepTimerMode;
  /** The time played a duration has left; null for the other modes. */
  remainingSeconds: number | null;
  expired: boolean;
}

export const RECEIVER_SLEEP_OFF: ReceiverSleepTimerRequest = { mode: "off" };
export const RECEIVER_SLEEP_AT_END: ReceiverSleepTimerRequest = {
  mode: "endOfItem",
};

/** A duration, in whole seconds: never under one, as the receiver refuses no time. */
export const receiverSleepDuration = (
  durationMs: number,
): ReceiverSleepTimerRequest => ({
  mode: "duration",
  seconds: Math.max(1, Math.round(durationMs / 1000)),
});

/** A position of the item playing, in seconds. */
export const receiverSleepAtPosition = (
  seconds: number,
): ReceiverSleepTimerRequest => ({
  mode: "position",
  positionSeconds: Math.max(0, seconds),
});

const MODES: readonly string[] = ["duration", "endOfItem", "position", "off"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the receiver's sleep timer message; null for any other message, or one that does not read. */
export const parseReceiverSleepTimer = (
  message: ReceiverMessage,
): ReceiverSleepTimer | null => {
  if (
    !isObject(message) ||
    message.type !== "sleepTimer" ||
    !isObject(message.data)
  ) {
    return null;
  }
  const { mode, remainingSeconds, expired } = message.data;
  if (typeof mode !== "string" || !MODES.includes(mode)) return null;
  if (typeof expired !== "boolean") return null;
  if (mode !== "duration") {
    return {
      mode: mode as ReceiverSleepTimerMode,
      remainingSeconds: null,
      expired,
    };
  }
  if (
    typeof remainingSeconds !== "number" ||
    !Number.isFinite(remainingSeconds) ||
    remainingSeconds < 0
  ) {
    return null;
  }
  return { mode, remainingSeconds, expired };
};

export const sendReceiverSleepTimer = (
  session: JellyfinCastSession,
  request: ReceiverSleepTimerRequest,
  isStale?: () => boolean,
): Promise<boolean> =>
  sendJellyfinCastCommand("SetSleepTimer", session, request, isStale);

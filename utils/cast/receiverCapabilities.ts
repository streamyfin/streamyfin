import { RECEIVER_STATUS_TIMEOUT_MS } from "@/constants/Cast";
import { currentCastSession } from "@/modules/mpv-player/src/cast";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import {
  isUnknownCommandAnswer,
  type JellyfinCastSession,
  type ReceiverMessage,
  sendJellyfinCastCommand,
  subscribeToJellyfinReceiverMessages,
} from "./jellyfinReceiver";

/** What the receiver says it can do beyond the commands every receiver takes. */
export interface ReceiverCapabilities {
  /** The version it reports to the server; null when it said nothing. */
  version: string | null;
  /** One key per function it has, with its details. */
  features: {
    queueEdit?: Record<string, unknown>;
    sleepTimer?: Record<string, unknown>;
    m4b?: Record<string, unknown>;
    playbackRate?: { min: number; max: number };
  };
}

/**
 * The speed the TV plays when asked for `rate`: the receiver clamps it to the
 * range it announces (`playbackRate`). See
 * `e2e/fixtures/receiver-protocol/playback-rate.json`.
 */
export const receiverRateWithin = (
  rate: number,
  range: { min: number; max: number },
): number => Math.min(Math.max(rate, range.min), range.max);

/** A receiver that did not answer, or does not know the question. */
export const NO_RECEIVER_CAPABILITIES: ReceiverCapabilities = {
  version: null,
  features: {},
};

type Features = ReceiverCapabilities["features"];

/** The features whose details this app reads as they come; the speed range is checked on its own. */
const DETAIL_FEATURES = ["queueEdit", "sleepTimer", "m4b"] as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSpeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Reads the receiver's capabilities answer; null for any other message. A
 * feature this app does not know is left out, and so is one whose details do
 * not read: either would show a control nothing here drives.
 */
export const parseReceiverCapabilities = (
  message: ReceiverMessage,
): ReceiverCapabilities | null => {
  if (
    !isObject(message) ||
    message.type !== "capabilities" ||
    !isObject(message.data)
  ) {
    return null;
  }
  const { version, features } = message.data;
  const given = isObject(features) ? features : {};
  const read: Features = {};
  for (const name of DETAIL_FEATURES) {
    const details = given[name];
    if (isObject(details)) read[name] = details;
  }
  const rate = given.playbackRate;
  if (
    isObject(rate) &&
    isSpeed(rate.min) &&
    isSpeed(rate.max) &&
    rate.min <= rate.max
  ) {
    read.playbackRate = { min: rate.min, max: rate.max };
  }
  return {
    version: typeof version === "string" ? version : null,
    features: read,
  };
};

let capabilities = NO_RECEIVER_CAPABILITIES;
/** The Cast session last asked, and the answer on its way. */
let asked: {
  castSessionId: string;
  answer: Promise<ReceiverCapabilities>;
} | null = null;
const listeners = new Set<(capabilities: ReceiverCapabilities) => void>();
let listening = false;

/** Keeps what the receiver of the session asked said, and tells the listeners when it changed. */
const keep = (castSessionId: string, next: ReceiverCapabilities) => {
  if (asked?.castSessionId !== castSessionId) return;
  if (JSON.stringify(next) === JSON.stringify(capabilities)) return;
  capabilities = next;
  for (const listener of [...listeners]) listener(next);
};

/** The receiver sends its answer again after a load that changed its features. */
const listen = () => {
  if (listening) return;
  listening = true;
  subscribeToJellyfinReceiverMessages((message) => {
    const answer = parseReceiverCapabilities(message);
    const castSessionId = currentCastSession()?.id;
    if (answer && castSessionId) keep(castSessionId, answer);
  });
};

const ask = (
  session: JellyfinCastSession,
  castSessionId: string,
): Promise<ReceiverCapabilities> =>
  new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let stopListening = () => {};
    const settle = (result: ReceiverCapabilities, how: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopListening();
      writeInfoLog("Cast receiver capabilities", { how, ...result });
      keep(castSessionId, result);
      resolve(result);
    };
    // A send that did not go out is asked again by the next request.
    const forget = () => {
      if (asked?.castSessionId === castSessionId) asked = null;
      settle(NO_RECEIVER_CAPABILITIES, "not_sent");
    };
    stopListening = subscribeToJellyfinReceiverMessages((message) => {
      const answer = parseReceiverCapabilities(message);
      if (answer) settle(answer, "answer");
      else if (isUnknownCommandAnswer(message, "GetCapabilities")) {
        settle(NO_RECEIVER_CAPABILITIES, "unknown_command");
      }
    });
    sendJellyfinCastCommand("GetCapabilities", session).then(
      (sent) => {
        if (!sent) forget();
        else if (!settled) {
          timer = setTimeout(
            () => settle(NO_RECEIVER_CAPABILITIES, "no_answer"),
            RECEIVER_STATUS_TIMEOUT_MS,
          );
        }
      },
      (error) => {
        writeErrorLog("Cast GetCapabilities failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        forget();
      },
    );
  });

/** Asks once per Cast session, right after the channel opens; empty on no answer. */
export const requestReceiverCapabilities = (
  session: JellyfinCastSession,
): Promise<ReceiverCapabilities> => {
  const castSessionId = session.castSessionId ?? currentCastSession()?.id;
  if (!castSessionId) return Promise.resolve(NO_RECEIVER_CAPABILITIES);
  if (asked?.castSessionId === castSessionId) return asked.answer;
  listen();
  // Everything the question waits for comes later: the session is the one asked from here.
  asked = { castSessionId, answer: ask(session, castSessionId) };
  // What another TV said is not this one's.
  keep(castSessionId, NO_RECEIVER_CAPABILITIES);
  return asked.answer;
};

/** What the receiver of the current Cast session said; nothing for a session not asked yet. */
export const receiverCapabilities = (): ReceiverCapabilities =>
  asked && asked.castSessionId === currentCastSession()?.id
    ? capabilities
    : NO_RECEIVER_CAPABILITIES;

/**
 * Hears every change of what the receiver said, the reset of a new session
 * included once it is asked. A session that ended reads as nothing through
 * `receiverCapabilities()`.
 */
export const onReceiverCapabilitiesChanged = (
  listener: (capabilities: ReceiverCapabilities) => void,
): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

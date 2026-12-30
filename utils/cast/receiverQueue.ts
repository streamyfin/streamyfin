import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  type JellyfinCastSession,
  type ReceiverMessage,
  sendJellyfinCastCommand,
  slimItem,
} from "./jellyfinReceiver";

/**
 * Our receiver holds the queue it plays and publishes it after every change:
 * the version of its items, the item playing, and the ids in order. A sender
 * edits it with the version it computed the edit on, so an edit made on a queue
 * another sender changed meanwhile is refused instead of applied to the wrong
 * items. See `e2e/fixtures/receiver-protocol/queue-edit.json`.
 */
export interface ReceiverQueue {
  /** Counts changes of the items, not of the index. */
  version: number;
  /** The item playing; -1 when the queue is empty. */
  index: number;
  ids: string[];
}

export interface ReceiverQueueRejection {
  /** The version the receiver holds. */
  version: number;
  /** stale: computed on another version; range: names no such place. */
  reason: "stale" | "range";
}

export type ReceiverQueueEdit =
  // Appends, as it always has, with no version: only for entries wanted last.
  | { command: "PlayLast"; options: { items: BaseItemDto[] } }
  | { command: "QueueInsertNext"; options: { items: BaseItemDto[] } }
  | { command: "QueueRemove"; options: { index: number; id: string } }
  | { command: "QueueMove"; options: { from: number; to: number; id: string } };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const dataOf = (message: ReceiverMessage, type: string) =>
  isObject(message) && message.type === type && isObject(message.data)
    ? message.data
    : null;

/** Reads the queue the receiver published; null for any other message, or one that does not read. */
export const parseReceiverQueue = (
  message: ReceiverMessage,
): ReceiverQueue | null => {
  const data = dataOf(message, "queue");
  if (!data || !Number.isInteger(data.version) || !Array.isArray(data.items)) {
    return null;
  }
  const ids = data.items.map((item: unknown) =>
    isObject(item) && typeof item.id === "string" ? item.id : null,
  );
  const index = data.index;
  if (
    ids.includes(null) ||
    !Number.isInteger(index) ||
    (index as number) < -1 ||
    (index as number) >= ids.length
  ) {
    return null;
  }
  return {
    version: data.version as number,
    index: index as number,
    ids: ids as string[],
  };
};

/** Reads the receiver's refusal of an edit; the queue follows it on the bus. */
export const parseReceiverQueueRejection = (
  message: ReceiverMessage,
): ReceiverQueueRejection | null => {
  const data = dataOf(message, "queueRejected");
  if (
    !data ||
    !Number.isInteger(data.version) ||
    (data.reason !== "stale" && data.reason !== "range")
  ) {
    return null;
  }
  return { version: data.version as number, reason: data.reason };
};

/** The places of the longest run of `order` that goes up: the entries already in order. */
const longestRising = (order: number[]): Set<number> => {
  const length = order.map(() => 1);
  const before = order.map(() => -1);
  let end = -1;
  for (let at = 0; at < order.length; at++) {
    for (let prior = 0; prior < at; prior++) {
      if (order[prior] < order[at] && length[prior] + 1 > length[at]) {
        length[at] = length[prior] + 1;
        before[at] = prior;
      }
    }
    if (end < 0 || length[at] > length[end]) end = at;
  }
  const kept = new Set<number>();
  for (let at = end; at >= 0; at = before[at]) kept.add(order[at]);
  return kept;
};

/**
 * The fewest edits that turn what the receiver holds after the item playing
 * (`held` from `index + 1`) into `wanted`, entries told apart by their keys, so
 * the same track twice is two entries. What comes before the item playing stays
 * there, except the entries `wanted` after it: a shuffle puts the item playing
 * first, and those move after it rather than come again as copies, so a key
 * names one place. Removals go first, from the end so each index still names
 * its item; then every entry the receiver lacks in one PlayLast when they all
 * come last, else in one insert after the item playing; then one move for each
 * entry out of the longest run already in order. After the last item, the
 * insert does the same as PlayLast and names its version, so a second copy of
 * it is refused; not when the queue comes round (`loops`), where the item
 * playing may be the first one by the time it arrives. `steps` holds the queue
 * after each edit, `result` the queue once the receiver applied them all.
 */
export const planReceiverQueueEdits = <
  T extends { key: string; item: BaseItemDto },
>(
  held: T[],
  index: number,
  wanted: T[],
  loops = false,
): { edits: ReceiverQueueEdit[]; steps: T[][]; result: T[] } => {
  const queue = [...held];
  // The item playing, which moves as entries before it leave.
  let playing = index;
  const wantedKeys = new Set(wanted.map((entry) => entry.key));
  const edits: ReceiverQueueEdit[] = [];
  const steps: T[][] = [];
  const push = (edit: ReceiverQueueEdit) => {
    edits.push(edit);
    steps.push([...queue]);
  };

  for (let at = queue.length - 1; at > playing; at--) {
    if (!wantedKeys.has(queue[at].key)) {
      const [removed] = queue.splice(at, 1);
      push({
        command: "QueueRemove",
        options: { index: at, id: removed.item.Id ?? "" },
      });
    }
  }

  const heldKeys = new Set(queue.map((entry) => entry.key));
  const missing = wanted.filter((entry) => !heldKeys.has(entry.key));
  if (missing.length > 0) {
    const last = wanted.slice(wanted.length - missing.length);
    const items = missing.map((entry) => entry.item);
    const playsLast = playing === queue.length - 1;
    if (
      (loops || !playsLast) &&
      last.every((entry, at) => entry === missing[at])
    ) {
      queue.push(...missing);
      push({ command: "PlayLast", options: { items } });
    } else {
      queue.splice(playing + 1, 0, ...missing);
      push({ command: "QueueInsertNext", options: { items } });
    }
  }

  const place = new Map(wanted.map((entry, at) => [entry.key, at]));
  const kept = longestRising(
    queue.slice(playing + 1).map((entry) => place.get(entry.key) ?? -1),
  );
  wanted.forEach((entry, at) => {
    if (kept.has(at)) return;
    // Right after the entry wanted before it, which is in place already.
    const from = queue.findIndex((held) => held.key === entry.key);
    const [moved] = queue.splice(from, 1);
    if (from < playing) playing -= 1;
    const to =
      at === 0
        ? playing + 1
        : queue.findIndex((held) => held.key === wanted[at - 1].key) + 1;
    queue.splice(to, 0, moved);
    push({
      command: "QueueMove",
      options: { from, to, id: moved.item.Id ?? "" },
    });
  });

  return { edits, steps, result: queue };
};

/** Asks the receiver for its queue; it answers on the bus, to every sender. */
export const requestReceiverQueue = (
  session: JellyfinCastSession,
  isStale?: () => boolean,
): Promise<boolean> =>
  sendJellyfinCastCommand("GetQueue", session, {}, isStale);

/** Sends one edit, computed on the queue of `baseVersion`; PlayLast goes without it. */
export const sendReceiverQueueEdit = (
  session: JellyfinCastSession,
  edit: ReceiverQueueEdit,
  baseVersion: number,
  isStale?: () => boolean,
): Promise<boolean> => {
  switch (edit.command) {
    case "PlayLast":
      return sendJellyfinCastCommand(
        "PlayLast",
        session,
        { items: edit.options.items.map(slimItem) },
        isStale,
      );
    case "QueueInsertNext":
      return sendJellyfinCastCommand(
        "QueueInsertNext",
        session,
        { items: edit.options.items.map(slimItem), baseVersion },
        isStale,
      );
    default:
      return sendJellyfinCastCommand(
        edit.command,
        session,
        { ...edit.options, baseVersion },
        isStale,
      );
  }
};

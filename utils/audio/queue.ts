/**
 * The play queue as plain values: every edit returns a new queue and leaves
 * the one it was given alone. No React, no native code.
 *
 * Each entry has its own key, so the same track twice is two entries and the
 * player names which one it reached. While shuffled, `original` keeps the
 * order to come back to; otherwise it is the same array as `entries`.
 */

export type RepeatMode = "off" | "all" | "one";

export interface QueueEntry<T> {
  key: string;
  item: T;
}

export interface AudioQueue<T> {
  entries: QueueEntry<T>[];
  original: QueueEntry<T>[];
  index: number;
  repeat: RepeatMode;
  shuffled: boolean;
}

export interface QueueOptions {
  index?: number;
  repeat?: RepeatMode;
  nextKey?: () => string;
}

// The time prefix keeps keys made after a restart apart from the keys of a
// queue restored from storage.
const keyPrefix = `q${Date.now().toString(36)}`;
let keyCounter = 0;
const defaultNextKey = () => `${keyPrefix}-${keyCounter++}`;

const toEntries = <T>(items: T[], nextKey: () => string): QueueEntry<T>[] =>
  items.map((item) => ({ key: nextKey(), item }));

const isIndexIn = (length: number, index: number) =>
  Number.isInteger(index) && index >= 0 && index < length;

/** Rebuilds a queue around new entries, keeping the current entry's key current. */
const withEntries = <T>(
  queue: AudioQueue<T>,
  entries: QueueEntry<T>[],
  original: QueueEntry<T>[],
  index: number,
): AudioQueue<T> => ({
  ...queue,
  entries,
  original: queue.shuffled ? original : entries,
  index,
});

export const createQueue = <T>(
  items: T[],
  options: QueueOptions = {},
): AudioQueue<T> => {
  const entries = toEntries(items, options.nextKey ?? defaultNextKey);
  const index = isIndexIn(entries.length, options.index ?? 0)
    ? (options.index ?? 0)
    : 0;
  return {
    entries,
    original: entries,
    index,
    repeat: options.repeat ?? "off",
    shuffled: false,
  };
};

export const currentEntry = <T>(queue: AudioQueue<T>): QueueEntry<T> | null =>
  queue.entries[queue.index] ?? null;

/** What plays after the current entry, in order, at most `limit` entries. */
export const upcomingEntries = <T>(
  queue: AudioQueue<T>,
  limit: number,
): QueueEntry<T>[] => {
  const { entries, index, repeat } = queue;
  const current = entries[index];
  if (!current || limit <= 0) return [];
  const upcoming: QueueEntry<T>[] = [];
  if (repeat === "one") {
    while (upcoming.length < limit) upcoming.push(current);
    return upcoming;
  }
  for (let step = 1; upcoming.length < limit; step++) {
    const at = index + step;
    if (at < entries.length) {
      upcoming.push(entries[at]);
    } else if (repeat === "all") {
      upcoming.push(entries[at % entries.length]);
    } else {
      break;
    }
  }
  return upcoming;
};

export const previousIndex = <T>(
  queue: Pick<AudioQueue<T>, "entries" | "index" | "repeat">,
): number | null => {
  if (queue.entries.length === 0) return null;
  if (queue.index > 0) return queue.index - 1;
  return queue.repeat === "all" ? queue.entries.length - 1 : null;
};

/** The player reached the entry with this key. */
export const advanceTo = <T>(
  queue: AudioQueue<T>,
  key: string,
): AudioQueue<T> => {
  const index = queue.entries.findIndex((entry) => entry.key === key);
  if (index === -1 || index === queue.index) return queue;
  return { ...queue, index };
};

export const jumpToIndex = <T>(
  queue: AudioQueue<T>,
  index: number,
): AudioQueue<T> => {
  if (!isIndexIn(queue.entries.length, index) || index === queue.index) {
    return queue;
  }
  return { ...queue, index };
};

export const insertNext = <T>(
  queue: AudioQueue<T>,
  items: T[],
  nextKey: () => string = defaultNextKey,
): AudioQueue<T> => {
  if (items.length === 0) return queue;
  const added = toEntries(items, nextKey);
  const current = currentEntry(queue);
  if (!current) return withEntries(queue, added, added, 0);
  const entries = [
    ...queue.entries.slice(0, queue.index + 1),
    ...added,
    ...queue.entries.slice(queue.index + 1),
  ];
  // In the original order the new entries also follow the current one.
  const at = queue.original.findIndex((entry) => entry.key === current.key);
  const original = [
    ...queue.original.slice(0, at + 1),
    ...added,
    ...queue.original.slice(at + 1),
  ];
  return withEntries(queue, entries, original, queue.index);
};

export const append = <T>(
  queue: AudioQueue<T>,
  items: T[],
  nextKey: () => string = defaultNextKey,
): AudioQueue<T> => {
  if (items.length === 0) return queue;
  const added = toEntries(items, nextKey);
  return withEntries(
    queue,
    [...queue.entries, ...added],
    [...queue.original, ...added],
    queue.index,
  );
};

export const removeAt = <T>(
  queue: AudioQueue<T>,
  index: number,
): AudioQueue<T> => {
  if (!isIndexIn(queue.entries.length, index)) return queue;
  const removed = queue.entries[index];
  const entries = queue.entries.filter((_, at) => at !== index);
  const original = queue.original.filter((entry) => entry !== removed);
  let next = queue.index;
  if (index < queue.index) {
    next = queue.index - 1;
  } else if (index === queue.index && next >= entries.length) {
    // The last entry went while current: round to the first with repeat all,
    // otherwise the one before it stays.
    next = queue.repeat === "all" ? 0 : Math.max(0, entries.length - 1);
  }
  return withEntries(queue, entries, original, next);
};

export const move = <T>(
  queue: AudioQueue<T>,
  from: number,
  to: number,
): AudioQueue<T> => {
  const { length } = queue.entries;
  if (!isIndexIn(length, from) || !isIndexIn(length, to) || from === to) {
    return queue;
  }
  const current = queue.entries[queue.index];
  const entries = [...queue.entries];
  const [moved] = entries.splice(from, 1);
  entries.splice(to, 0, moved);
  // A move is a choice of order made in the shuffled list; the original
  // order stays as it was.
  const index = entries.indexOf(current);
  return withEntries(queue, entries, queue.original, index);
};

export const clearUpcoming = <T>(queue: AudioQueue<T>): AudioQueue<T> => {
  if (queue.index + 1 >= queue.entries.length) return queue;
  const kept = queue.entries.slice(0, queue.index + 1);
  const keptKeys = new Set(kept.map((entry) => entry.key));
  const original = queue.original.filter((entry) => keptKeys.has(entry.key));
  return withEntries(queue, kept, original, queue.index);
};

/**
 * Takes `entries`, `index` being the one playing, from a player that holds a
 * window of the queue, in place of the `held` ones. What it never held stays
 * where it was, after the same entry inside the window, or around it.
 */
export const replaceHeld = <T>(
  queue: AudioQueue<T>,
  held: string[],
  entries: QueueEntry<T>[],
  index: number,
): AudioQueue<T> => {
  const playing = entries[index];
  const kept = new Set(entries.map((entry) => entry.key));
  const window = new Set([...held, ...kept]);
  const inWindow = (entry: QueueEntry<T>) => window.has(entry.key);
  const first = Math.max(queue.entries.findIndex(inWindow), 0);
  const end = queue.entries.findLastIndex(inWindow) + 1;
  const inside = [...entries];
  let after: string | null = null;
  for (const entry of queue.entries.slice(first, end)) {
    if (!window.has(entry.key)) {
      const place = inside.findIndex((other) => other.key === after) + 1;
      inside.splice(place, 0, entry);
    } else if (!kept.has(entry.key)) {
      continue;
    }
    after = entry.key;
  }
  const next = [
    ...queue.entries.slice(0, first),
    ...inside,
    ...queue.entries.slice(end),
  ];

  // The original order keeps what is left of it. As with an edit made here,
  // what was added next follows the entry playing, the rest goes at the end.
  const known = new Set(queue.original.map((entry) => entry.key));
  const isKnown = (entry: QueueEntry<T>) => known.has(entry.key);
  const upcoming = entries.slice(index + 1);
  const run = upcoming.findIndex(isKnown);
  const addedNext = run < 0 ? upcoming : upcoming.slice(0, run);
  const addedLast = entries.filter(
    (entry) => !isKnown(entry) && !addedNext.includes(entry),
  );
  const original = queue.original
    .filter((entry) => !window.has(entry.key) || kept.has(entry.key))
    .flatMap((entry) =>
      entry.key === playing.key ? [entry, ...addedNext] : [entry],
    );
  return withEntries(
    queue,
    next,
    [...original, ...addedLast],
    next.indexOf(playing),
  );
};

/**
 * Shuffled: the current entry first, every other entry after it in a random
 * order. Back: the original order, on the entry that was current.
 */
export const setShuffled = <T>(
  queue: AudioQueue<T>,
  shuffled: boolean,
  random: () => number = Math.random,
): AudioQueue<T> => {
  if (shuffled === queue.shuffled) return queue;
  const current = currentEntry(queue);
  if (!shuffled) {
    const index = current
      ? queue.original.findIndex((entry) => entry.key === current.key)
      : 0;
    return {
      ...queue,
      entries: queue.original,
      index: Math.max(0, index),
      shuffled: false,
    };
  }
  const rest = queue.entries.filter((entry) => entry !== current);
  // Fisher-Yates
  for (let at = rest.length - 1; at > 0; at--) {
    const other = Math.floor(random() * (at + 1));
    [rest[at], rest[other]] = [rest[other], rest[at]];
  }
  return {
    ...queue,
    entries: current ? [current, ...rest] : rest,
    original: queue.entries,
    index: 0,
    shuffled: true,
  };
};

export const setRepeat = <T>(
  queue: AudioQueue<T>,
  repeat: RepeatMode,
): AudioQueue<T> => (repeat === queue.repeat ? queue : { ...queue, repeat });

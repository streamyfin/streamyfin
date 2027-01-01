import type { SessionEntry } from "./output";

/** The repeat of a device that holds the queue itself, by Jellyfin's own names. */
export type ReceiverRepeat = "RepeatNone" | "RepeatOne" | "RepeatAll";

/**
 * The receiver's repeat and what it plays in a line after the current entry,
 * read from the session's upcoming list: only the current entry is repeat one,
 * a way back to it or before it is repeat all.
 */
export const receiverPlan = (
  currentKey: string,
  upcoming: SessionEntry[],
  behind: ReadonlySet<string>,
): { repeat: ReceiverRepeat; linear: SessionEntry[] } => {
  if (upcoming.length > 0 && upcoming.every((e) => e.key === currentKey)) {
    return { repeat: "RepeatOne", linear: [] };
  }
  const wrap = upcoming.findIndex(
    (entry) => entry.key === currentKey || behind.has(entry.key),
  );
  return wrap < 0
    ? { repeat: "RepeatNone", linear: upcoming }
    : { repeat: "RepeatAll", linear: upcoming.slice(0, wrap) };
};

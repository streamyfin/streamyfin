import {
  advanceTo,
  append,
  clearUpcoming,
  createQueue,
  currentEntry,
  insertNext,
  jumpToIndex,
  move,
  previousIndex,
  type QueueEntry,
  removeAt,
  replaceHeld,
  setRepeat,
  setShuffled,
  upcomingEntries,
} from "./queue";

const keys = (entries: QueueEntry<string>[]) =>
  entries.map((entry) => entry.key);
const queueOf = (...items: string[]) => {
  let n = 0;
  return createQueue(items, { nextKey: () => `k${n++}` });
};

describe("audio queue", () => {
  it("gives what comes next for each repeat mode", () => {
    const last = jumpToIndex(queueOf("a", "b", "c"), 2);
    expect(upcomingEntries(last, 2)).toEqual([]);
    expect(keys(upcomingEntries(setRepeat(last, "all"), 2))).toEqual([
      "k0",
      "k1",
    ]);
    expect(keys(upcomingEntries(setRepeat(last, "one"), 2))).toEqual([
      "k2",
      "k2",
    ]);
  });

  it("stops at the limit, even when repeat all goes round a short queue", () => {
    const queue = setRepeat(queueOf("a", "b"), "all");
    expect(keys(upcomingEntries(queue, 5))).toEqual([
      "k1",
      "k0",
      "k1",
      "k0",
      "k1",
    ]);
    expect(upcomingEntries(queueOf("a", "b", "c"), 0)).toEqual([]);
  });

  it("keeps the same track twice as two entries, and advances by one", () => {
    const queue = queueOf("a", "a", "b");
    expect(new Set(keys(queue.entries)).size).toBe(3);
    expect(advanceTo(queue, "k1").index).toBe(1);
  });

  it("ignores an advance to a key the queue no longer holds", () => {
    const queue = queueOf("a", "b");
    expect(advanceTo(queue, "gone")).toBe(queue);
  });

  it("shuffles around the current entry and comes back to the original order on it", () => {
    const shuffled = setShuffled(
      jumpToIndex(queueOf("a", "b", "c", "d"), 2),
      true,
      () => 0,
    );
    expect(currentEntry(shuffled)?.key).toBe("k2");
    expect(shuffled.index).toBe(0);
    const back = setShuffled(shuffled, false);
    expect(keys(back.entries)).toEqual(["k0", "k1", "k2", "k3"]);
    expect(back.index).toBe(2);
  });

  it("keeps edits made while shuffled when the original order comes back", () => {
    const shuffled = setShuffled(queueOf("a", "b", "c"), true, () => 0);
    const edited = append(
      insertNext(removeAt(shuffled, 2), ["x"], () => "kx"),
      ["y"],
      () => "ky",
    );
    const removedKey = shuffled.entries[2].key;
    const back = setShuffled(edited, false);
    expect(keys(back.entries)).toEqual(
      ["k0", "kx", "k1", "k2", "ky"].filter((key) => key !== removedKey),
    );
    expect(currentEntry(back)?.key).toBe("k0");
  });

  // [entries, held by the player, its queue, playing in it] -> [entries, index]
  it.each([
    ["keeps what lies around", "ab", "ba", 1, "bacde", 1],
    [
      "keeps an entry inside after the one before it",
      "acd",
      "ad",
      0,
      "abde",
      0,
    ],
    ["follows the entry before it where it went", "acd", "dca", 2, "dcabe", 2],
    ["takes entries it did not hold", "abc", "axc", 0, "axcde", 0],
  ])("a player's window %s", (_name, held, window, playing, result, index) => {
    const letters = (word: string) =>
      [...word].map((letter) => ({ key: letter, item: letter }));
    let at = 0;
    const queue = createQueue([..."abcde"], { nextKey: () => "abcde"[at++] });
    const next = replaceHeld(queue, [...held], letters(window), playing);
    expect(keys(next.entries).join("")).toBe(result);
    expect(next.original).toBe(next.entries);
    expect(next.index).toBe(index);
  });

  it("keeps the current entry current through an insert, a removal before it and a move", () => {
    const queue = jumpToIndex(queueOf("a", "b", "c"), 1);
    expect(keys(insertNext(queue, ["x"], () => "kx").entries)).toEqual([
      "k0",
      "k1",
      "kx",
      "k2",
    ]);
    expect(currentEntry(removeAt(queue, 0))?.key).toBe("k1");
    expect(currentEntry(move(queue, 1, 2))?.key).toBe("k1");
    expect(currentEntry(move(queue, 0, 2))?.key).toBe("k1");
  });

  it("makes the next entry current when the current one is removed", () => {
    expect(
      currentEntry(removeAt(jumpToIndex(queueOf("a", "b", "c"), 1), 1))?.key,
    ).toBe("k2");
  });

  it.each([
    ["off", "k1"],
    ["all", "k0"],
  ] as const)(
    "removing the last entry while current, with repeat %s, makes %s current",
    (repeat, expected) => {
      const queue = setRepeat(jumpToIndex(queueOf("a", "b", "c"), 2), repeat);
      expect(currentEntry(removeAt(queue, 2))?.key).toBe(expected);
    },
  );

  it("drops only what comes after the current entry", () => {
    const cleared = clearUpcoming(jumpToIndex(queueOf("a", "b", "c", "d"), 1));
    expect(keys(cleared.entries)).toEqual(["k0", "k1"]);
    expect(upcomingEntries(cleared, 3)).toEqual([]);
  });

  it.each([
    ["off", 0, null],
    ["off", 2, 1],
    ["all", 0, 2],
    ["one", 1, 0],
  ] as const)(
    "previous with repeat %s from %i is %p",
    (repeat, index, expected) => {
      const queue = setRepeat(
        jumpToIndex(queueOf("a", "b", "c"), index),
        repeat,
      );
      expect(previousIndex(queue)).toBe(expected);
    },
  );

  it("holds nothing current when it is empty, and an insert fills it", () => {
    const empty = queueOf();
    expect(currentEntry(empty)).toBeNull();
    expect(upcomingEntries(setRepeat(empty, "all"), 3)).toEqual([]);
    expect(previousIndex(empty)).toBeNull();
    expect(currentEntry(insertNext(empty, ["x"], () => "kx"))?.key).toBe("kx");
  });

  it("leaves the queue as it is for an index out of range", () => {
    const queue = queueOf("a", "b");
    expect(jumpToIndex(queue, 5)).toBe(queue);
    expect(removeAt(queue, -1)).toBe(queue);
    expect(move(queue, 0, 2)).toBe(queue);
  });

  it("gives every entry a unique key by default, across queues", () => {
    const first = createQueue(["a", "a"]);
    const second = createQueue(["a"]);
    const all = [...first.entries, ...second.entries].map((entry) => entry.key);
    expect(new Set(all).size).toBe(3);
  });
});

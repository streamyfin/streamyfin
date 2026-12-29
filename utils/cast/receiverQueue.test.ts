import {
  parseReceiverQueue,
  parseReceiverQueueRejection,
  planReceiverQueueEdits,
  type ReceiverQueueEdit,
} from "./receiverQueue";

interface Entry {
  key: string;
  item: { Id: string };
}

const entry = (key: string, id = key): Entry => ({ key, item: { Id: id } });
const entries = (keys: string) => keys.split("").map((key) => entry(key));

/** The receiver's own edits, as its queueEdits.ts applies them, on ids. */
const applyOnReceiver = (
  ids: string[],
  index: number,
  edit: ReceiverQueueEdit,
): { ids: string[]; index: number } => {
  switch (edit.command) {
    case "PlayLast":
      return {
        ids: [...ids, ...edit.options.items.map((item) => item.Id ?? "")],
        index,
      };
    case "QueueInsertNext":
      return {
        ids: [
          ...ids.slice(0, index + 1),
          ...edit.options.items.map((item) => item.Id ?? ""),
          ...ids.slice(index + 1),
        ],
        index,
      };
    case "QueueRemove":
      expect(ids[edit.options.index]).toBe(edit.options.id);
      expect(edit.options.index).toBeGreaterThan(index);
      return { ids: ids.filter((_, at) => at !== edit.options.index), index };
    case "QueueMove": {
      expect(ids[edit.options.from]).toBe(edit.options.id);
      expect(edit.options.from).not.toBe(index);
      // The item playing stays current wherever the move puts it.
      const places = ids.map((_, at) => at);
      places.splice(edit.options.to, 0, ...places.splice(edit.options.from, 1));
      return { ids: places.map((at) => ids[at]), index: places.indexOf(index) };
    }
  }
};

const replay = (held: Entry[], index: number, edits: ReceiverQueueEdit[]) =>
  edits.reduce((queue, edit) => applyOnReceiver(queue.ids, queue.index, edit), {
    ids: held.map((e) => e.item.Id),
    index,
  });

describe("parseReceiverQueue", () => {
  const queue = (data: unknown) => ({ type: "queue", data });

  test("reads the version, the item playing and the ids", () => {
    expect(
      parseReceiverQueue(
        queue({ version: 4, index: 1, items: [{ id: "a" }, { id: "b" }] }),
      ),
    ).toEqual({ version: 4, index: 1, ids: ["a", "b"] });
  });

  test("an empty queue plays nothing", () => {
    expect(
      parseReceiverQueue(queue({ version: 2, index: -1, items: [] })),
    ).toEqual({ version: 2, index: -1, ids: [] });
  });

  test.each([
    ["another message", { type: "playbackstart", data: {} }],
    ["no data", { type: "queue" }],
    [
      "a version that is no integer",
      queue({ version: "4", index: 0, items: [] }),
    ],
    [
      "an index past the items",
      queue({ version: 4, index: 1, items: [{ id: "a" }] }),
    ],
    ["an item with no id", queue({ version: 4, index: 0, items: [{}] })],
    ["items that are no list", queue({ version: 4, index: 0, items: {} })],
    ["a string", "queue"],
  ])("reads nothing from %s", (_name, message) => {
    expect(parseReceiverQueue(message)).toBeNull();
  });
});

describe("parseReceiverQueueRejection", () => {
  test.each(["stale", "range"])("reads a %s refusal", (reason) => {
    expect(
      parseReceiverQueueRejection({
        type: "queueRejected",
        data: { version: 3, reason },
      }),
    ).toEqual({ version: 3, reason });
  });

  test("reads nothing from another message or reason", () => {
    expect(parseReceiverQueueRejection({ type: "queue", data: {} })).toBeNull();
    expect(
      parseReceiverQueueRejection({
        type: "queueRejected",
        data: { version: 3, reason: "busy" },
      }),
    ).toBeNull();
  });
});

describe("planReceiverQueueEdits", () => {
  test("sends nothing when the receiver holds what follows already", () => {
    const held = entries("abcd");
    expect(planReceiverQueueEdits(held, 1, held.slice(2)).edits).toEqual([]);
  });

  test("leaves what comes before the item playing alone", () => {
    const held = entries("abcd");
    const { edits, result } = planReceiverQueueEdits(held, 2, []);
    expect(edits).toEqual([
      { command: "QueueRemove", options: { index: 3, id: "d" } },
    ]);
    expect(result.map((e) => e.key)).toEqual(["a", "b", "c"]);
  });

  test("removes from the end, so each index still names its item", () => {
    const held = entries("abcde");
    const { edits } = planReceiverQueueEdits(held, 0, [entry("c")]);
    expect(edits).toEqual([
      { command: "QueueRemove", options: { index: 4, id: "e" } },
      { command: "QueueRemove", options: { index: 3, id: "d" } },
      { command: "QueueRemove", options: { index: 1, id: "b" } },
    ]);
  });

  test("a track played next is one insert", () => {
    const held = entries("abc");
    const { edits } = planReceiverQueueEdits(held, 0, [
      entry("x"),
      ...held.slice(1),
    ]);
    expect(edits).toEqual([
      { command: "QueueInsertNext", options: { items: [{ Id: "x" }] } },
    ]);
  });

  test("tracks added at the end are one PlayLast, as before", () => {
    const held = entries("abcd");
    const { edits } = planReceiverQueueEdits(held, 0, [
      ...held.slice(1),
      entry("x"),
      entry("y"),
    ]);
    expect(edits).toEqual([
      {
        command: "PlayLast",
        options: { items: [{ Id: "x" }, { Id: "y" }] },
      },
    ]);
  });

  // The insert names its version: a second copy of it is refused.
  test("a track added after the last one is an insert", () => {
    const { edits, result } = planReceiverQueueEdits(entries("ab"), 1, [
      entry("x"),
      entry("y"),
    ]);
    expect(edits).toEqual([
      {
        command: "QueueInsertNext",
        options: { items: [{ Id: "x" }, { Id: "y" }] },
      },
    ]);
    expect(result.map((held) => held.key).join("")).toBe("abxy");
  });

  // The TV may play the first one by the time an insert arrives.
  test("a track added after the last one of a queue that comes round is a PlayLast", () => {
    const { edits } = planReceiverQueueEdits(
      entries("ab"),
      1,
      [entry("x")],
      true,
    );
    expect(edits.map((edit) => edit.command)).toEqual(["PlayLast"]);
  });

  test("a track added among others is an insert and one move", () => {
    const held = entries("abcd");
    const { edits } = planReceiverQueueEdits(held, 0, [
      held[1],
      held[2],
      entry("x"),
      held[3],
    ]);
    expect(edits).toEqual([
      { command: "QueueInsertNext", options: { items: [{ Id: "x" }] } },
      { command: "QueueMove", options: { from: 1, to: 3, id: "x" } },
    ]);
  });

  test("gives the queue after each edit, for one to go at a time", () => {
    const held = entries("pab");
    const wanted = [entry("x"), held[2]];
    const { edits, steps } = planReceiverQueueEdits(held, 0, wanted);
    expect(edits.map((edit) => edit.command)).toEqual([
      "QueueRemove",
      "QueueInsertNext",
    ]);
    expect(steps.map((step) => step.map((e) => e.key).join(""))).toEqual([
      "pb",
      "pxb",
    ]);
  });

  test("moves only what is out of the longest run already in order", () => {
    // One move puts a at the end; moving b, c and d forward would take three.
    const held = entries("pabcd");
    const wanted = ["b", "c", "d", "a"].map((key) => entry(key));
    const { edits } = planReceiverQueueEdits(held, 0, wanted);
    expect(edits).toEqual([
      { command: "QueueMove", options: { from: 1, to: 4, id: "a" } },
    ]);
  });

  // Review Focus 5: each entry has its key; the index says which copy.
  test("tells the same track twice apart by its key", () => {
    const held = [entry("k0", "a"), entry("k1", "b"), entry("k2", "a")];
    const { edits } = planReceiverQueueEdits(held, 0, [held[1]]);
    expect(edits).toEqual([
      { command: "QueueRemove", options: { index: 2, id: "a" } },
    ]);
  });

  test.each([
    ["a shuffle", "pabcdefg", "gdafbec"],
    ["a reversal", "pabcd", "dcba"],
    ["removals, inserts and moves at once", "pabcdef", "xfbyd"],
    ["everything new", "pab", "xyz"],
  ])(
    "%s leaves the receiver holding what the session wants",
    (_name, from, to) => {
      const held = entries(from);
      const wanted = to.split("").map((key) => entry(key));
      const { edits, result } = planReceiverQueueEdits(held, 0, wanted);
      expect(replay(held, 0, edits)).toEqual({
        ids: ["p", ...to.split("")],
        index: 0,
      });
      expect(result.map((e) => e.key)).toEqual(["p", ...to.split("")]);
    },
  );

  // A shuffle puts the item playing first: what the receiver holds before it
  // is wanted after it, as the same entries, not as copies.
  test("an entry held before the item playing and wanted after it moves there", () => {
    const held = entries("abpcd");
    const wanted = [entry("b"), entry("c"), entry("a"), entry("d")];
    const { edits, result } = planReceiverQueueEdits(held, 2, wanted);
    expect(edits.map((edit) => edit.command)).toEqual([
      "QueueMove",
      "QueueMove",
    ]);
    expect(replay(held, 2, edits)).toEqual({
      ids: ["p", "b", "c", "a", "d"],
      index: 0,
    });
    expect(result.map((e) => e.key)).toEqual(["p", "b", "c", "a", "d"]);
  });

  test.each([
    ["a shuffle", "abpcdefg", 2, "fbgaecd", ""],
    ["shuffle turned off", "gfapbdce", 3, "bcde", "gfa"],
    ["a reversal with new entries", "abcpd", 3, "dxcbya", ""],
    ["part of the past wanted again", "abcpde", 3, "eb", "ac"],
  ])(
    "%s, the item playing past the first, leaves the receiver holding what the session wants",
    (_name, from, index, to, kept) => {
      const held = entries(from);
      const wanted = to.split("").map((key) => entry(key));
      const { edits, result } = planReceiverQueueEdits(held, index, wanted);
      const expected = [
        ...kept.split("").filter(Boolean),
        "p",
        ...to.split(""),
      ];
      expect(replay(held, index, edits)).toEqual({
        ids: expected,
        index: expected.indexOf("p"),
      });
      expect(result.map((e) => e.key)).toEqual(expected);
      // Each entry once: a key is one place on the receiver.
      expect(new Set(result.map((e) => e.key)).size).toBe(result.length);
    },
  );
});

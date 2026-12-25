import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { bookFromParts } from "./books";
import {
  bookProgress,
  isInProgress,
  isServerAhead,
  resolveResumePoint,
  serverResumePoint,
} from "./progress";

const HOUR = 3600;
const ticks = (seconds: number) => seconds * JELLYFIN_TICKS_PER_SECOND;

const part = (
  id: string,
  userData: Partial<NonNullable<BaseItemDto["UserData"]>> = {},
): BaseItemDto => ({
  Id: id,
  Name: id,
  Type: "AudioBook",
  ParentId: "folder",
  RunTimeTicks: ticks(HOUR),
  UserData: { Key: id, ...userData },
});

const threeParts = (
  a: Partial<NonNullable<BaseItemDto["UserData"]>> = {},
  b: Partial<NonNullable<BaseItemDto["UserData"]>> = {},
  c: Partial<NonNullable<BaseItemDto["UserData"]>> = {},
) => bookFromParts([part("p1", a), part("p2", b), part("p3", c)]);

describe("where the server has a book", () => {
  test("a book never played starts at the start", () => {
    expect(serverResumePoint(threeParts())).toEqual({
      partIndex: 0,
      partPosition: 0,
      finished: false,
      at: null,
    });
  });

  test("the part played last holds the position", () => {
    const point = serverResumePoint(
      threeParts(
        { Played: true, LastPlayedDate: "2026-11-01T10:00:00Z" },
        {
          PlaybackPositionTicks: ticks(600),
          LastPlayedDate: "2026-11-02T10:00:00Z",
        },
      ),
    );
    expect(point).toMatchObject({ partIndex: 1, partPosition: 600 });
    expect(point.at).toBe(Date.parse("2026-11-02T10:00:00Z"));
  });

  // Jellyfin marks a file played near its end and clears its position.
  test("a part the server marked played goes on at the next one", () => {
    const point = serverResumePoint(
      threeParts({}, { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" }),
    );
    expect(point).toMatchObject({ partIndex: 2, partPosition: 0 });
  });

  test("the last part played to the end finishes the book", () => {
    const point = serverResumePoint(
      threeParts(
        { Played: true, LastPlayedDate: "2026-11-01T10:00:00Z" },
        { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" },
        { Played: true, LastPlayedDate: "2026-11-03T10:00:00Z" },
      ),
    );
    expect(point.finished).toBe(true);
  });

  test("without dates, the first part with a position", () => {
    const point = serverResumePoint(
      threeParts({ Played: true }, { PlaybackPositionTicks: ticks(90) }),
    );
    expect(point).toMatchObject({ partIndex: 1, partPosition: 90 });
  });

  test("without dates or positions, the first part not played", () => {
    const point = serverResumePoint(threeParts({ Played: true }));
    expect(point).toMatchObject({ partIndex: 1, partPosition: 0 });
  });

  test("a single file marked played is finished", () => {
    const book = bookFromParts([part("only", { Played: true })]);
    expect(serverResumePoint(book).finished).toBe(true);
  });
});

describe("the newer of the device and the server", () => {
  const book = threeParts(
    {},
    {
      PlaybackPositionTicks: ticks(600),
      LastPlayedDate: "2026-11-02T10:00:00Z",
    },
  );

  test("the device wins when it listened later, offline say", () => {
    const point = resolveResumePoint(book, {
      bookId: book.id,
      partIndex: 2,
      partPosition: 30,
      updatedAt: Date.parse("2026-11-03T10:00:00Z"),
    });
    expect(point).toMatchObject({ partIndex: 2, partPosition: 30 });
  });

  test("the server wins when another device listened later", () => {
    const point = resolveResumePoint(book, {
      bookId: book.id,
      partIndex: 0,
      partPosition: 30,
      updatedAt: Date.parse("2026-11-01T10:00:00Z"),
    });
    expect(point).toMatchObject({ partIndex: 1, partPosition: 600 });
  });

  // Its own pause reaches the server a moment after this device saved it, and
  // the server keeps no position under five minutes into a part.
  test("the device wins over its own report, heard a moment after its save", () => {
    const point = resolveResumePoint(book, {
      bookId: book.id,
      partIndex: 1,
      partPosition: 640,
      updatedAt: Date.parse("2026-11-02T09:59:59.500Z"),
    });
    expect(point).toMatchObject({ partIndex: 1, partPosition: 640 });
  });

  // Reported on #2532 by CodeRabbit: Jellyfin 10.11 dates a part when its
  // playback starts only, so another device listening on in a part it started
  // before this device's save looked older than that save.
  // Only a book read from the server this moment tells where it is now: a
  // list or a download holds an older copy of its play state.
  describe("read from the server now, on one that dates a part only when it starts (10.11)", () => {
    // Saved after the other device's start, and told to the server.
    const saved = {
      bookId: book.id,
      partIndex: 1,
      partPosition: 300,
      updatedAt: Date.parse("2026-11-02T10:30:00Z"),
      told: { partIndex: 1, partPosition: 300 },
    };
    const further = (seconds: number) =>
      threeParts(
        {},
        {
          PlaybackPositionTicks: ticks(300 + seconds),
          LastPlayedDate: "2026-11-02T10:00:00Z",
        },
      );
    const ahead = (server: ReturnType<typeof threeParts>, local = saved) =>
      isServerAhead(server, serverResumePoint(server), local);

    test("a place moved past the server's own rounding is another device's", () => {
      expect(ahead(further(30 * 60))).toBe(true);
    });

    test.each([
      ["a few minutes further", further(4 * 60), saved],
      [
        "further, with a position saved offline",
        further(30 * 60),
        { ...saved, pendingSyncItemId: "p2" },
      ],
      // A chapter picked here after a restart: the server still has where
      // this device left it.
      [
        "where this device told it",
        further(0),
        {
          ...saved,
          partPosition: 3000,
          told: { partIndex: 1, partPosition: 300 },
        },
      ],
      // Reported reviewing #2532: a chapter picked here while paused, which
      // the server has not heard yet, was dropped for the other device's.
      [
        "further, with a place picked here since it last heard",
        further(30 * 60),
        { ...saved, partPosition: 1500 },
      ],
      // Reported on #2532 by CodeRabbit: picked within the server's rounding
      // of the place it heard, which alone cannot tell it was moved.
      [
        "further, with a place picked here near the one it heard",
        further(30 * 60),
        { ...saved, partPosition: 360, pickedAt: saved.updatedAt },
      ],
      // Reported by the Android bench of #2532 (L1): a book marked finished
      // and listened to again went back to its start after a pause.
      [
        "finished before this device listened again",
        threeParts(
          { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" },
          { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" },
          { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" },
        ),
        {
          ...saved,
          partIndex: 0,
          partPosition: 48,
          told: { partIndex: 0, partPosition: 43 },
        },
      ],
      // Reported by the iPhone bench of #2532: the first part listened to
      // its end, a later chapter, then back in the first part by a bookmark.
      // The server keeps no place five minutes into a part: its point fell
      // on the later chapter's start, and Play after a restart went there.
      [
        "on the start of a part this device left, keeping none of where it went back to",
        threeParts(
          { Played: true, LastPlayedDate: "2026-11-02T10:00:00Z" },
          {},
          { LastPlayedDate: "2026-11-02T10:10:00Z" },
        ),
        {
          ...saved,
          partIndex: 0,
          partPosition: 94,
          told: { partIndex: 0, partPosition: 94 },
        },
      ],
    ])("it is not when the server is %s", (_l, server, local) => {
      expect(ahead(server, local)).toBe(false);
    });

    test("a book finished on another device since this one saved still is", () => {
      const finished = threeParts(
        { Played: true, LastPlayedDate: "2026-11-02T11:00:00Z" },
        { Played: true, LastPlayedDate: "2026-11-02T11:00:00Z" },
        { Played: true, LastPlayedDate: "2026-11-02T11:00:00Z" },
      );
      expect(ahead(finished)).toBe(true);
    });
  });

  // Reported reviewing #2532: a list cached before this device's last
  // report, or a book downloaded before it, read as another device's place.
  test.each([
    ["an older copy of it", threeParts()],
    [
      "a copy without its play state",
      bookFromParts([
        { ...part("p1"), UserData: undefined },
        part("p2"),
        part("p3"),
      ]),
    ],
  ])("this device's told place wins over %s", (_l, copy) => {
    const local = {
      bookId: copy.id,
      partIndex: 1,
      partPosition: 1200,
      updatedAt: Date.parse("2026-11-02T10:30:00Z"),
      told: { partIndex: 1, partPosition: 1200 },
    };

    expect(resolveResumePoint(copy, local)).toMatchObject({
      partIndex: 1,
      partPosition: 1200,
    });
  });

  test("a device position for a part the book no longer has is clamped", () => {
    const point = resolveResumePoint(threeParts(), {
      bookId: "p1",
      partIndex: 9,
      partPosition: 10,
      updatedAt: 1,
    });
    expect(point.partIndex).toBe(2);
  });

  test("another book's device position is ignored", () => {
    const point = resolveResumePoint(threeParts(), {
      bookId: "other",
      partIndex: 2,
      partPosition: 10,
      updatedAt: Date.now(),
    });
    expect(point.partIndex).toBe(0);
  });
});

describe("how far into a book", () => {
  test("counts the parts before the one playing", () => {
    const book = threeParts();
    expect(
      bookProgress(book, {
        partIndex: 1,
        partPosition: HOUR / 2,
        finished: false,
        at: null,
      }),
    ).toEqual({ listened: 1.5 * HOUR, duration: 3 * HOUR, fraction: 0.5 });
  });

  test("a finished book is all listened", () => {
    expect(
      bookProgress(threeParts(), {
        partIndex: 0,
        partPosition: 0,
        finished: true,
        at: null,
      }).fraction,
    ).toBe(1);
  });

  test("in progress is started and not finished", () => {
    const at = null;
    expect(
      isInProgress({ partIndex: 0, partPosition: 0, finished: false, at }),
    ).toBe(false);
    expect(
      isInProgress({ partIndex: 0, partPosition: 5, finished: false, at }),
    ).toBe(true);
    expect(
      isInProgress({ partIndex: 1, partPosition: 0, finished: false, at }),
    ).toBe(true);
    expect(
      isInProgress({ partIndex: 1, partPosition: 5, finished: true, at }),
    ).toBe(false);
  });
});

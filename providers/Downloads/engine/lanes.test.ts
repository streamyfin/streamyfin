import { DOWNLOAD_RETRY_DELAYS_MS } from "@/constants/Downloads";
import type {
  DownloadRecord,
  DownloadRequest,
  DownloadRequestKind,
} from "../store/types";
import { laneFor, missingNetwork, recordsToStart } from "./lanes";

const NOW = 1_000_000;

const request = (
  kind: DownloadRequestKind,
  overrides: Partial<DownloadRequest> = {},
): DownloadRequest => ({
  id: `${kind}:x`,
  kind,
  itemId: "x",
  origin: "manual",
  allowMetered: false,
  createdAt: 1,
  ...overrides,
});

let created = 0;
const wanted = new Map<string, DownloadRequest[]>();

/** A record in the order it was asked for, wanted by one request of that kind. */
const record = (
  id: string,
  kind: DownloadRequestKind,
  overrides: Partial<DownloadRecord> = {},
  requests: DownloadRequest[] = [request(kind)],
): DownloadRecord => {
  created += 1;
  wanted.set(id, requests);
  return {
    id,
    itemId: id,
    mediaSourceId: id,
    state: "queued",
    files: [],
    attempts: 0,
    wantedBy: requests.map((each) => each.id),
    createdAt: created,
    updatedAt: created,
    ...overrides,
  };
};

const waitingForServer = (
  retryAt: number,
  tries = 1,
): Partial<DownloadRecord> => ({
  state: "waiting",
  waitReason: "server",
  resume: { retryAt, tries },
});
/** Past the quick tries: the server has been out of reach for a while. */
const GIVEN_UP_ITS_TURN = DOWNLOAD_RETRY_DELAYS_MS.length + 1;

const starts = (
  records: DownloadRecord[],
  overrides: Partial<Parameters<typeof recordsToStart>[1]> = {},
) =>
  recordsToStart(records, {
    requestsFor: ({ id }) => wanted.get(id) ?? [],
    network: "unmetered",
    paused: false,
    now: NOW,
    ...overrides,
  }).map(({ id }) => id);

beforeEach(() => {
  created = 0;
  wanted.clear();
});

it("runs one video at a time, in the order they were asked for", () => {
  const first = record("first", "movie");
  const second = record("second", "episode");

  expect(starts([second, first])).toEqual(["first"]);
  expect(starts([{ ...first, state: "running" }, second])).toEqual([]);
  expect(starts([{ ...first, state: "done" }, second])).toEqual(["second"]);
});

it("runs three audio files next to the video", () => {
  const film = record("film", "movie", { state: "running" });
  const tracks = ["a", "b", "c", "d"].map((id) => record(id, "album"));

  expect(starts([film, ...tracks])).toEqual(["a", "b", "c"]);
});

it("holds the queue while it is paused, except what playback caches ahead", () => {
  const records = [
    record("film", "movie"),
    record("track", "playlist"),
    record("next", "cache"),
  ];

  expect(starts(records, { paused: true })).toEqual(["next"]);
});

it("starts on mobile data only what was allowed to, and what playback caches", () => {
  const records = [
    record("film", "movie"),
    record("anyway", "movie", {}, [request("movie", { allowMetered: true })]),
    record("next", "cache"),
  ];

  expect(starts(records, { network: "metered" })).toEqual(["anyway", "next"]);
  expect(starts(records, { network: "none" })).toEqual([]);
});

it("lets a download allowed on mobile data pass one that waits for Wi-Fi", () => {
  const waiting = record("film", "movie", {
    state: "waiting",
    waitReason: "wifi",
  });
  const anyway = record("anyway", "movie", {}, [
    request("movie", { allowMetered: true }),
  ]);

  expect(starts([waiting, anyway], { network: "metered" })).toEqual(["anyway"]);
});

it("keeps the turn of a download between two tries", () => {
  const cut = record(
    "cut",
    "movie",
    waitingForServer(NOW + 1, DOWNLOAD_RETRY_DELAYS_MS.length),
  );
  const next = record("next", "movie");

  expect(starts([cut, next])).toEqual([]);
  expect(starts([cut, next], { now: NOW + 1 })).toEqual(["cut"]);
});

it("lets the queue go on while one title waits for the server for long", () => {
  const stuck = record(
    "stuck",
    "movie",
    waitingForServer(NOW + 1, GIVEN_UP_ITS_TURN),
  );
  const next = record("next", "movie");

  expect(starts([stuck, next])).toEqual(["next"]);
  // Due, it still comes after what has not been tried, or slow failures would eat every turn.
  expect(starts([stuck, next], { now: NOW + 1 })).toEqual(["next"]);
  expect(starts([stuck], { now: NOW + 1 })).toEqual(["stuck"]);
});

it("tries again when the clock went back since the last failure", () => {
  const cut = record("cut", "movie", waitingForServer(NOW + 7_200_000));

  expect(starts([cut])).toEqual(["cut"]);
});

it("tries titles that wait for long in turn, the one that waited most first", () => {
  const records = [
    record("early", "movie", waitingForServer(NOW, GIVEN_UP_ITS_TURN)),
    record("late", "movie", waitingForServer(NOW - 1, GIVEN_UP_ITS_TURN)),
  ];

  expect(starts(records)).toEqual(["late"]);
});

it("keeps the turn of a download that waits for space", () => {
  const full = record("full", "movie", {
    state: "waiting",
    waitReason: "space",
  });

  expect(starts([full, record("next", "movie")])).toEqual([]);
});

it("lets a download allowed on mobile data pass a Wi-Fi one between two tries", () => {
  const cut = record("cut", "movie", waitingForServer(NOW + 1));
  const anyway = record("anyway", "movie", {}, [
    request("movie", { allowMetered: true }),
  ]);

  expect(starts([cut, anyway], { network: "metered" })).toEqual(["anyway"]);
  expect(starts([cut, anyway])).toEqual([]);
});

// The disk is as full for the next one, which would spend mobile data to find out.
it("keeps the turn of a Wi-Fi download that waits for space on mobile data", () => {
  const full = record("full", "movie", {
    state: "waiting",
    waitReason: "space",
  });
  const anyway = record("anyway", "movie", {}, [
    request("movie", { allowMetered: true }),
  ]);

  expect(starts([full, anyway], { network: "metered" })).toEqual([]);
});

it("starts a due try before a download asked for earlier", () => {
  const earlier = record("earlier", "movie");
  const due = record("due", "movie", waitingForServer(NOW));

  expect(starts([earlier, due])).toEqual(["due"]);
});

// A track in the audio lane moves to the cache lane when playback wants it too, so that lane can
// hold more than its size.
it("does not lock a lane that holds more waiting downloads than it has room for", () => {
  const records = [
    record("one", "cache", waitingForServer(NOW)),
    record("two", "cache", waitingForServer(NOW)),
  ];

  expect(starts(records)).toEqual(["one"]);
});

it("starts nothing that no request wants, and nothing that is paused or failed", () => {
  expect(
    starts([
      record("unwanted", "movie", {}, []),
      record("paused", "movie", { state: "paused" }),
      record("failed", "movie", { state: "failed" }),
    ]),
  ).toEqual([]);
});

it.each([
  { state: "waiting", waitReason: "space" },
  { state: "running" },
] as const)(
  "does not let a track nothing wants any more hold a film: %j",
  (state) => {
    const left = record("left", "album", state, []);

    expect(starts([left, record("film", "movie")])).toEqual(["film"]);
  },
);

it("keeps an episode that a playlist wants too in the video lane", () => {
  expect(laneFor([request("playlist"), request("season")])).toBe("video");
});

it.each([
  ["movie", "video"],
  ["episode", "video"],
  ["season", "video"],
  ["series-rule", "video"],
  ["album", "audio"],
  ["playlist", "audio"],
  ["track", "audio"],
  ["book", "audio"],
  ["cache", "cache"],
] as const)("puts a %s in the %s lane", (kind, lane) => {
  expect(laneFor([request(kind)])).toBe(lane);
});

it("treats an album's track as cache while playback wants it", () => {
  const both = [request("album"), request("cache")];

  expect(laneFor(both)).toBe("cache");
  expect(missingNetwork(both, "metered")).toBeUndefined();
  expect(missingNetwork([request("album")], "metered")).toBe("wifi");
});

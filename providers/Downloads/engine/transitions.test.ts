import {
  DOWNLOAD_NETWORK_LOSS_GRACE_MS,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import type { DownloadRecord, DownloadRequest } from "../store/types";
import { recordsToStart } from "./lanes";
import { engineResume } from "./resume";
import {
  canRetry,
  nextRecord,
  type RecordContext,
  settleNetwork,
} from "./transitions";
import type { EngineEvent, TransferFailure } from "./types";

const NOW = 1_000_000;
const KEPT = 500;

const movie: DownloadRequest = {
  id: "movie:x",
  kind: "movie",
  itemId: "x",
  origin: "manual",
  allowMetered: false,
  createdAt: 1,
};

const context = (overrides: Partial<RecordContext> = {}): RecordContext => ({
  requests: [movie],
  network: "unmetered",
  transcoded: false,
  now: NOW,
  ...overrides,
});
const original = context();
const conversion = context({ transcoded: true });
const both = [
  ["an original", original, KEPT],
  ["a conversion", conversion, 0],
] as const;

const queued: DownloadRecord = {
  id: "x.s",
  itemId: "x",
  mediaSourceId: "s",
  state: "queued",
  files: [],
  attempts: 0,
  wantedBy: [movie.id],
  createdAt: 1,
  updatedAt: 1,
};
const running: DownloadRecord = { ...queued, state: "running" };

const failed = (
  failure: TransferFailure,
  keptBytes = KEPT,
): Extract<EngineEvent, { type: "failed" }> => ({
  type: "failed",
  failure,
  keptBytes,
});
const cut = failed({ kind: "cut" });
const http = (status: number) => failed({ kind: "http", status });

/** Runs the record again and makes the same thing happen, `times` in a row. */
const repeat = (
  record: DownloadRecord,
  event: EngineEvent,
  times: number,
  during: RecordContext,
) => {
  let current = record;
  for (let run = 0; run < times; run += 1) {
    current = nextRecord(current, { type: "started" }, during);
    current = nextRecord(current, event, during);
  }
  return current;
};

const startsAt = (record: DownloadRecord, now: number, during = original) =>
  recordsToStart([record], {
    requestsFor: () => during.requests,
    network: during.network,
    paused: false,
    now,
  }).length === 1;

describe("what happens, case by case", () => {
  it.each(both)(
    "network lost, %s: waits, counts nothing, and starts again when it is back",
    (_, online, kept) => {
      const offline = { ...online, network: "none" } as const;
      const lost = repeat(queued, cut, 1, offline).state;
      expect(lost).toBe("waiting");

      const waiting = nextRecord(running, cut, offline);
      expect(waiting).toMatchObject({
        state: "waiting",
        waitReason: "network",
        attempts: 0,
      });
      expect(startsAt(waiting, NOW, offline)).toBe(false);

      const back = settleNetwork(waiting, online);
      expect(back.state).toBe("queued");
      expect(back.waitReason).toBeUndefined();
      expect(engineResume(back).keptBytes).toBe(kept);
      expect(startsAt(back, NOW)).toBe(true);
    },
  );

  it.each(both)(
    "app swiped away, killed, or phone restarted, %s: goes back in the queue by itself",
    (_, during, kept) => {
      const gone = nextRecord(
        running,
        { type: "interrupted", keptBytes: KEPT },
        during,
      );

      expect(gone).toMatchObject({ state: "queued", attempts: 0 });
      expect(engineResume(gone).keptBytes).toBe(kept);
    },
  );

  it("killed by the system while the transfer went on: takes the finished file", () => {
    expect(nextRecord(running, { type: "completed" }, original).state).toBe(
      "done",
    );
    expect(nextRecord(queued, { type: "completed" }, original).state).toBe(
      "done",
    );
  });

  it("no space left: waits for room, keeps the bytes, and starts once there is some", () => {
    const full = nextRecord(running, failed({ kind: "no_space" }), original);
    expect(full).toMatchObject({
      state: "waiting",
      waitReason: "space",
      attempts: 0,
    });
    expect(engineResume(full).keptBytes).toBe(KEPT);
    expect(startsAt(full, NOW + DOWNLOAD_RETRY_INTERVAL_MS)).toBe(false);

    const freed = nextRecord(full, { type: "space_freed" }, original);
    expect(freed.state).toBe("queued");
    expect(startsAt(freed, NOW)).toBe(true);
  });

  it.each(both)(
    "server down, %s: waits for it as long as it takes",
    (_, during) => {
      const down = repeat(queued, failed({ kind: "unreachable" }), 50, during);

      expect(down).toMatchObject({
        state: "waiting",
        waitReason: "server",
        attempts: 0,
      });
      expect(startsAt(down, NOW + DOWNLOAD_RETRY_INTERVAL_MS)).toBe(true);
    },
  );

  it("file changed on the server: starts over once, without a word", () => {
    const changed = failed({ kind: "file_changed" });
    const restarted = nextRecord(
      nextRecord(running, cut, original),
      { type: "started" },
      original,
    );
    const over = nextRecord(restarted, changed, original);

    expect(over).toMatchObject({ state: "queued", attempts: 0 });
    expect(over.lastError).toBeUndefined();
    expect(engineResume(over).keptBytes).toBe(0);
    expect(repeat(over, changed, 1, original)).toMatchObject({
      state: "failed",
      lastError: { code: "file_changed", at: NOW },
    });
  });

  it.each(both)(
    "pause, %s: stops, then goes back in the queue",
    (_, during, kept) => {
      const paused = nextRecord(
        running,
        { type: "paused", keptBytes: KEPT },
        during,
      );
      expect(paused.state).toBe("paused");
      expect(engineResume(paused).keptBytes).toBe(kept);
      expect(settleNetwork(paused, { ...during, network: "none" })).toBe(
        paused,
      );

      expect(nextRecord(paused, { type: "resumed" }, during).state).toBe(
        "queued",
      );
    },
  );

  // The file on the server is now shorter than what is already here.
  it("HTTP 416 on a resume: starts over, since the same bytes would be refused again", () => {
    const over = nextRecord(running, http(416), original);

    expect(over.state).toBe("queued");
    expect(engineResume(over).keptBytes).toBe(0);
  });

  it("pause before its turn: keeps the bytes of an earlier transfer", () => {
    const again = nextRecord(
      running,
      { type: "interrupted", keptBytes: KEPT },
      original,
    );
    const paused = nextRecord(
      again,
      { type: "paused", keptBytes: 0 },
      original,
    );

    expect(paused.state).toBe("paused");
    expect(engineResume(paused).keptBytes).toBe(KEPT);
  });

  it("no Wi-Fi and mobile data off: waits for Wi-Fi, or runs when told to go anyway", () => {
    const mobile = context({ network: "metered" });
    const waiting = settleNetwork(queued, mobile);
    expect(waiting).toMatchObject({ state: "waiting", waitReason: "wifi" });

    const anyway = context({
      network: "metered",
      requests: [{ ...movie, allowMetered: true }],
    });
    expect(settleNetwork(waiting, anyway).state).toBe("queued");
    expect(settleNetwork(waiting, original).state).toBe("queued");
  });

  it("Wi-Fi lost during a transfer: waits for Wi-Fi and counts nothing", () => {
    const mobile = context({ network: "metered", transcoded: true });

    expect(nextRecord(running, cut, mobile)).toMatchObject({
      state: "waiting",
      waitReason: "wifi",
      attempts: 0,
    });
  });
});

describe("errors and new tries", () => {
  it.each([
    ["a cut", cut],
    ["no answer", failed({ kind: "unreachable" })],
    ["HTTP 408", http(408)],
    ["HTTP 425", http(425)],
    ["HTTP 429", http(429)],
    ["HTTP 500", http(500)],
    ["HTTP 503", http(503)],
    ["a web page sent as a success", http(200)],
    ["a web page sent for a resume", http(206)],
  ])("%s: waits for the server and tries again after a second", (_, event) => {
    const waiting = nextRecord(running, event, original);

    expect(waiting).toMatchObject({ state: "waiting", waitReason: "server" });
    expect(startsAt(waiting, NOW + 999)).toBe(false);
    expect(startsAt(waiting, NOW + 1_000)).toBe(true);
  });

  it("waits longer each time, then every minute", () => {
    const delays: (number | undefined)[] = [];
    let record = queued;
    for (let run = 0; run < 7; run += 1) {
      record = repeat(record, http(503), 1, original);
      const { retryAt } = engineResume(record);
      delays.push(retryAt && retryAt - NOW);
    }

    expect(delays).toEqual([
      ...DOWNLOAD_RETRY_DELAYS_MS,
      DOWNLOAD_RETRY_INTERVAL_MS,
      DOWNLOAD_RETRY_INTERVAL_MS,
    ]);
  });

  it("an original cut again and again at the same place: fails after five new tries", () => {
    expect(repeat(queued, cut, 5, original).state).toBe("waiting");
    expect(repeat(queued, cut, 6, original)).toMatchObject({
      state: "failed",
      lastError: { code: "cut", at: NOW },
    });
  });

  it("a conversion cut while the network is there: one new try from the start, then fails", () => {
    const once = repeat(queued, cut, 1, conversion);
    expect(once.state).toBe("waiting");
    expect(engineResume(once).keptBytes).toBe(0);

    // The second run got further. It started over, so that is not progress.
    const twice = repeat(
      once,
      failed({ kind: "cut" }, KEPT * 2),
      1,
      conversion,
    );
    expect(twice).toMatchObject({
      state: "failed",
      lastError: { code: "cut" },
    });
    expect(canRetry(twice)).toBe(true);
  });

  it("a conversion that died on the server: one new try, then fails", () => {
    const died = failed({ kind: "incomplete" });

    expect(repeat(queued, died, 1, conversion).state).toBe("waiting");
    expect(repeat(queued, died, 2, conversion)).toMatchObject({
      state: "failed",
      lastError: { code: "incomplete" },
    });
  });

  it("a conversion the server fails with an HTTP 500: one new try, then fails", () => {
    expect(repeat(queued, http(500), 1, conversion).state).toBe("waiting");
    expect(repeat(queued, http(500), 2, conversion)).toMatchObject({
      state: "failed",
      lastError: { code: "http_500" },
    });
  });

  it.each([401, 403])(
    "HTTP %s: one try with the address and headers built again, then refused",
    (status) => {
      const refused = nextRecord(running, http(status), original);
      expect(refused).toMatchObject({ state: "queued", attempts: 0 });
      expect(engineResume(refused).freshAddress).toBe("needed");

      const again = nextRecord(refused, { type: "started" }, original);
      expect(engineResume(again).freshAddress).toBe("tried");
      expect(nextRecord(again, http(status), original)).toMatchObject({
        state: "failed",
        lastError: { code: `http_${status}` },
      });
    },
  );

  it("HTTP 404: fails at once, and can only be deleted", () => {
    const missing = nextRecord(running, http(404), original);

    expect(missing).toMatchObject({
      state: "failed",
      lastError: { code: "http_404" },
    });
    expect(canRetry(missing)).toBe(false);
    expect(nextRecord(missing, { type: "retried" }, original)).toBe(missing);
  });

  it.each([
    ["another refusal", http(400), "http_400"],
    ["an unknown error", failed({ kind: "other" }), "other"],
  ])("%s: fails at once, and can be tried again", (_, event, code) => {
    const stopped = nextRecord(running, event, original);

    expect(stopped).toMatchObject({ state: "failed", lastError: { code } });
    expect(canRetry(stopped)).toBe(true);
  });
});

describe("what counts as failures in a row", () => {
  it("starts counting again once an original has moved forward", () => {
    const stuck = repeat(queued, cut, 5, original);
    const further = repeat(
      stuck,
      failed({ kind: "cut" }, KEPT + 1),
      1,
      original,
    );

    expect(further).toMatchObject({ state: "waiting", attempts: 1 });
    expect(engineResume(further).retryAt).toBe(
      NOW + DOWNLOAD_RETRY_DELAYS_MS[0],
    );
  });

  // iOS refuses resume data that got too old: the file starts over and passes the same bytes
  // again. Counting that as progress would download it forever.
  it("does not count getting back to where it was as progress", () => {
    let record = repeat(queued, cut, 3, original);
    record = repeat(record, failed({ kind: "cut" }, 0), 1, original);
    record = repeat(record, cut, 1, original);

    expect(record.attempts).toBe(5);
  });

  // The transfer breaks before the system says the network is gone.
  it("gives the try back when the cut turns out to be the network", () => {
    const blamed = nextRecord(running, cut, conversion);
    expect(blamed.attempts).toBe(1);

    const offline = settleNetwork(blamed, { ...conversion, network: "none" });
    expect(offline).toMatchObject({
      state: "waiting",
      waitReason: "network",
      attempts: 0,
    });
    expect(
      repeat(settleNetwork(offline, conversion), cut, 1, conversion).state,
    ).toBe("waiting");
  });

  it("gives the try back when a new try ran before the network was known to be gone", () => {
    const blamed = nextRecord(running, cut, conversion);
    const retried = repeat(
      blamed,
      failed({ kind: "unreachable" }),
      1,
      context({ transcoded: true, now: NOW + 1_000 }),
    );

    expect(
      settleNetwork(
        retried,
        context({ transcoded: true, network: "none", now: NOW + 2_000 }),
      ).attempts,
    ).toBe(0);
  });

  it.each<[string, EngineEvent]>([
    ["stopped", { type: "interrupted", keptBytes: 0 }],
    ["cut too", cut],
  ])(
    "gives the try back once when the new try was running as the network went, and was %s",
    (_, stop) => {
      const at = (now: number, network: RecordContext["network"]) =>
        context({ transcoded: true, network, now });
      const blamed = nextRecord(running, cut, conversion);
      const retried = nextRecord(
        blamed,
        { type: "started" },
        at(NOW + 1_000, "unmetered"),
      );
      const gone = at(NOW + 2_000, "none");
      expect(settleNetwork(retried, gone)).toBe(retried);

      const offline = nextRecord(retried, stop, gone);
      expect(offline).toMatchObject({
        state: "waiting",
        waitReason: "network",
        attempts: 0,
      });

      // The next cut is the server's, and the first one cannot pay for it.
      const back = settleNetwork(offline, at(NOW + 3_000, "unmetered"));
      const again = repeat(back, http(500), 1, at(NOW + 3_000, "unmetered"));
      expect(again).toMatchObject({ state: "waiting", attempts: 1 });
      expect(settleNetwork(again, at(NOW + 4_000, "none")).attempts).toBe(1);
    },
  );

  it("keeps the try counted when the network goes long after the cut", () => {
    const retried = nextRecord(
      nextRecord(running, cut, conversion),
      { type: "started" },
      conversion,
    );
    const later = context({
      transcoded: true,
      network: "none",
      now: NOW + DOWNLOAD_NETWORK_LOSS_GRACE_MS + 1,
    });

    expect(
      nextRecord(retried, { type: "interrupted", keptBytes: 0 }, later),
    ).toMatchObject({ state: "waiting", attempts: 1 });
  });

  it("keeps the try counted when the clock went back since the cut", () => {
    const blamed = nextRecord(running, cut, conversion);
    const before = context({ transcoded: true, network: "none", now: NOW - 1 });

    expect(settleNetwork(blamed, before).attempts).toBe(1);
  });

  it("gives the try back once when the network goes during a pause", () => {
    const paused = nextRecord(
      nextRecord(running, cut, conversion),
      { type: "paused", keptBytes: 0 },
      conversion,
    );
    const offline = { ...conversion, network: "none" } as const;

    const settled = settleNetwork(paused, offline);
    expect(settled).toMatchObject({ state: "paused", attempts: 0 });
    expect(settled.waitReason).toBeUndefined();
    expect(settleNetwork(settled, offline)).toBe(settled);
  });

  it.each([401, 503])(
    "keeps the try counted when the server answered HTTP %s since the cut",
    (status) => {
      let record = nextRecord(running, cut, conversion);
      record = repeat(record, http(status), 1, conversion);

      expect(
        settleNetwork(record, { ...conversion, network: "none" }).attempts,
      ).toBe(1);
    },
  );

  it("takes a failure back when the last cut turns out to be the network", () => {
    const stopped = repeat(queued, cut, 2, conversion);
    expect(stopped.state).toBe("failed");
    const gone = { transcoded: true, network: "none" } as const;

    const offline = settleNetwork(
      stopped,
      context({ ...gone, now: NOW + 2_000 }),
    );
    expect(offline).toMatchObject({ state: "waiting", waitReason: "network" });
    expect(offline.lastError).toBeUndefined();
    // Its new try was spent on the server's own cut, and stays spent.
    expect(offline.attempts).toBe(1);

    const later = NOW + DOWNLOAD_NETWORK_LOSS_GRACE_MS + 1;
    expect(settleNetwork(stopped, context({ ...gone, now: later }))).toBe(
      stopped,
    );
  });

  it("leaves a failure that is not a cut alone when the network goes", () => {
    const missing = repeat(
      repeat(queued, cut, 1, original),
      http(404),
      1,
      original,
    );

    expect(settleNetwork(missing, { ...original, network: "none" })).toBe(
      missing,
    );
  });

  it("keeps the try of a conversion the server ended when the network goes after it", () => {
    const died = nextRecord(
      running,
      failed({ kind: "incomplete" }),
      conversion,
    );

    expect(
      settleNetwork(died, { ...conversion, network: "none" }).attempts,
    ).toBe(1);
  });

  it("does not count a server that is down between two cuts of a conversion", () => {
    let record = repeat(queued, cut, 1, conversion);
    record = repeat(record, failed({ kind: "unreachable" }), 3, conversion);
    expect(record).toMatchObject({ state: "waiting", attempts: 1 });

    expect(repeat(record, cut, 1, conversion).state).toBe("failed");
  });

  it("builds the address again for a refusal that comes after progress", () => {
    let record = repeat(queued, http(401), 1, original);
    record = repeat(record, failed({ kind: "cut" }, KEPT * 2), 1, original);
    record = repeat(
      record,
      failed({ kind: "http", status: 401 }, KEPT * 2),
      1,
      original,
    );

    expect(record.state).toBe("queued");
  });

  it.each<[string, EngineEvent]>([
    ["paused", { type: "paused", keptBytes: 0 }],
    ["interrupted", { type: "interrupted", keptBytes: 0 }],
    ["cut", cut],
  ])(
    "builds the address again for a conversion refused after it ran and was %s",
    (_, stop) => {
      let record = repeat(queued, http(401), 1, conversion);
      record = repeat(record, stop, 1, conversion);
      record = nextRecord(record, { type: "resumed" }, conversion);
      record = repeat(record, http(401), 1, conversion);

      expect(record.state).toBe("queued");
      expect(engineResume(record).freshAddress).toBe("needed");
    },
  );

  it("gives a retried download all its tries again, from the bytes it kept", () => {
    const stopped = repeat(queued, cut, 6, original);
    const retried = nextRecord(stopped, { type: "retried" }, original);

    expect(retried).toMatchObject({ state: "queued", attempts: 0 });
    expect(retried.lastError).toBeUndefined();
    expect(engineResume(retried).keptBytes).toBe(KEPT);
    expect(repeat(retried, cut, 5, original).state).toBe("waiting");
  });
});

/**
 * Runs a queue of videos for a while. `answer` is what the server gives each title: undefined
 * for a transfer that ends well, or the failure it gets.
 */
const simulate = (
  records: DownloadRecord[],
  answer: (id: string) => EngineEvent | undefined,
  minutes: number,
) => {
  let current = records;
  const update = (id: string, event: EngineEvent, now: number) => {
    current = current.map((each) =>
      each.id === id ? nextRecord(each, event, context({ now })) : each,
    );
  };
  for (let now = NOW; now < NOW + minutes * 60_000; now += 1_000) {
    const [next] = recordsToStart(current, {
      requestsFor: () => [movie],
      network: "unmetered",
      paused: false,
      now,
    });
    if (!next) continue;
    update(next.id, { type: "started" }, now);
    update(next.id, answer(next.id) ?? { type: "completed" }, now);
  }
  return Object.fromEntries(current.map(({ id, state }) => [id, state]));
};

describe("a title that waits for its server without end", () => {
  const titles = (...ids: string[]) =>
    ids.map((id, index) => ({ ...queued, id, createdAt: index }));

  it("a proxy that answers 504 for one conversion: the others download", () => {
    const states = simulate(
      titles("stuck", "a", "b", "c"),
      (id) => (id === "stuck" ? http(504) : undefined),
      5,
    );

    expect(states).toEqual({
      stuck: "waiting",
      a: "done",
      b: "done",
      c: "done",
    });
  });

  it("titles of another server that is off: this server's titles download", () => {
    const states = simulate(
      titles("off-1", "off-2", "on-1", "off-3", "on-2"),
      (id) =>
        id.startsWith("off") ? failed({ kind: "unreachable" }) : undefined,
      5,
    );

    expect(states).toMatchObject({ "on-1": "done", "on-2": "done" });
    expect(states["off-1"]).toBe("waiting");
  });
});

describe("events that come late", () => {
  const paused: DownloadRecord = { ...queued, state: "paused" };
  const done: DownloadRecord = { ...queued, state: "done" };

  it.each<[string, DownloadRecord, EngineEvent]>([
    ["the error of a transfer that was just paused", paused, cut],
    ["a start of a paused download", paused, { type: "started" }],
    ["an error after the end", done, cut],
    ["a second end", done, { type: "completed" }],
    ["a pause after the end", done, { type: "paused", keptBytes: 1 }],
    ["a resume of a running download", running, { type: "resumed" }],
    [
      "room freed for one that does not wait for it",
      queued,
      { type: "space_freed" },
    ],
    ["a retry of a running download", running, { type: "retried" }],
  ])("ignores %s", (_, record, event) => {
    expect(nextRecord(record, event, original)).toBe(record);
  });

  it("takes the file of a transfer that ended before the pause reached it", () => {
    expect(nextRecord(paused, { type: "completed" }, original).state).toBe(
      "done",
    );
  });

  it("keeps the same object when the network changes nothing", () => {
    expect(settleNetwork(queued, original)).toBe(queued);
    const waiting = settleNetwork(queued, { ...original, network: "none" });
    expect(settleNetwork(waiting, { ...original, network: "none" })).toBe(
      waiting,
    );
  });
});

it("leaves nothing of the transfer on a finished record, and dates the change", () => {
  const finished = nextRecord(
    repeat(queued, cut, 2, original),
    { type: "completed" },
    original,
  );

  expect(finished).toMatchObject({
    state: "done",
    attempts: 0,
    updatedAt: NOW,
  });
  expect(finished.resume).toBeUndefined();
  expect(finished.lastError).toBeUndefined();
  expect(finished.waitReason).toBeUndefined();
});

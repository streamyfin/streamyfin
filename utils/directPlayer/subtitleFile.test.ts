import { makeApi } from "@/test-utils/jellyfinApi";
import { receivesSubtitleFile } from "./subtitleFile";

const api = makeApi();
const url = `${api.basePath}/Videos/1/1/Subtitles/2/0/Stream.srt`;

/** One request the page made: answered, sent and ended by the test. */
type Asked = {
  init?: RequestInit;
  answer: (status?: number) => void;
  fail: () => void;
  send: () => void;
  end: () => void;
};
let asked: Asked[];

beforeEach(() => {
  jest.useFakeTimers();
  asked = [];
  // Like expo/fetch: resolves on the headers, and an abort ends the wait for
  // them as well as a read of the body.
  jest.spyOn(globalThis, "fetch").mockImplementation(
    (_input, init) =>
      new Promise((resolve, reject) => {
        let body: ReadableStreamDefaultController<Uint8Array> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            body = controller;
          },
        });
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
          try {
            body?.error(new Error("aborted"));
          } catch {
            // Read to its end already.
          }
        });
        asked.push({
          init,
          answer: (status = 200) =>
            resolve({
              ok: status < 300,
              status,
              url,
              body: stream,
            } as unknown as Response),
          fail: () => reject(new TypeError("Network request failed")),
          send: () => body?.enqueue(new Uint8Array(4)),
          end: () => body?.close(),
        });
      }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const ask = (sub = {}, signal = new AbortController().signal) => {
  const outcome: { received?: boolean } = {};
  void receivesSubtitleFile({ sub, url, api, signal }).then((received) => {
    outcome.received = received;
  });
  return outcome;
};
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);

// ExoPlayer freezes on a file that has begun to arrive as on one that has not.
test("waits for the whole file, not only for its beginning", async () => {
  const outcome = ask();
  asked[0].answer();
  asked[0].send();
  await pass(3_000);
  expect(outcome.received).toBeUndefined();

  asked[0].end();
  await pass(0);
  expect(outcome.received).toBe(true);
  expect(asked).toHaveLength(1);
});

// Jellyfin can take most of a minute to extract the text of a large file.
test("waits a minute for an answer, with a single request", async () => {
  const outcome = ask();
  await pass(59_000);
  expect(outcome.received).toBeUndefined();
  expect(asked[0].init?.signal?.aborted).toBe(false);

  await pass(1_000);
  expect(outcome.received).toBe(false);
  expect(asked[0].init?.signal?.aborted).toBe(true);
  expect(asked).toHaveLength(1);
});

// ExoPlayer asks for the file in turn, so it is that second answer that counts:
// at once from Jellyfin, which has extracted the text by then.
test.each([
  ["accepts", 1_000, true],
  ["turns down", 5_000, false],
])(
  "%s a file slow to come once, then due in %i ms",
  async (_, ms, received) => {
    const outcome = ask();
    await pass(59_000);
    asked[0].answer();
    await pass(3_000);
    asked[0].end();
    await pass(0);
    expect(outcome.received).toBeUndefined();

    await pass(ms);
    if (received) {
      asked[1].answer();
      asked[1].end();
      await pass(0);
    }
    expect(outcome.received).toBe(received);
    expect(asked).toHaveLength(2);
  },
);

// ExoPlayer would download it as slowly, and freeze meanwhile.
test("turns down a file that comes down too slowly", async () => {
  const outcome = ask();
  asked[0].answer();
  for (let second = 0; second < 4; second++) {
    asked[0].send();
    await pass(1_000);
  }
  expect(outcome.received).toBe(false);
  expect(asked[0].init?.signal?.aborted).toBe(true);
  expect(asked).toHaveLength(1);
});

test("asks once more after an error", async () => {
  const outcome = ask();
  asked[0].answer(504);
  await pass(0);
  asked[1].answer();
  asked[1].end();
  await pass(0);
  expect(outcome.received).toBe(true);
});

test("asks a third time when the one after an error is slow", async () => {
  const outcome = ask();
  asked[0].answer(502);
  await pass(10_000);
  asked[1].answer();
  asked[1].end();
  await pass(0);
  expect(asked).toHaveLength(3);
  asked[2].answer();
  asked[2].end();
  await pass(0);
  expect(outcome.received).toBe(true);
});

test("gives up after two errors", async () => {
  const outcome = ask();
  asked[0].fail();
  await pass(0);
  asked[1].answer(404);
  await pass(0);
  expect(outcome.received).toBe(false);
  expect(asked).toHaveLength(2);
});

test("stops at once when the subtitle is no longer wanted", async () => {
  const pick = new AbortController();
  const outcome = ask({}, pick.signal);
  pick.abort();
  await pass(0);
  expect(outcome.received).toBe(false);
  expect(asked[0].init?.signal?.aborted).toBe(true);
  expect(asked).toHaveLength(1);
});

test("signs in to the server, and to no other host", async () => {
  ask();
  expect(asked[0].init?.headers).toMatchObject({
    Authorization: api.authorizationHeader,
  });

  ask({ IsExternalUrl: true });
  expect(asked[1].init?.headers).not.toHaveProperty("Authorization");
});

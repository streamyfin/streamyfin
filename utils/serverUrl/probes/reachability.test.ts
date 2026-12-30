import { type FakeAnswer, serveOrigins } from "@/test-utils/fakeServers";
import { resolveServerUrl } from "../resolve";
import { reachabilityProbe } from "./reachability";

const headers = { "X-Proxy-Secret": "example" };
const HTTPS = "https://marlin.example.com";
const HTTP = "http://marlin.example.com";

const resolve = () =>
  resolveServerUrl("marlin.example.com", reachabilityProbe, {
    headers: () => headers,
    timeoutMs: 20,
  });

afterEach(() => jest.restoreAllMocks());

test.each<[string, FakeAnswer]>([
  ["works", { status: 200 }],
  ["refuses with a 403", { status: 403 }],
  ["fails with a 502", { status: 502 }],
  ["never ends its answer, on iOS", { status: 200, stalls: "ios" }],
  ["never ends its answer, on Android", { status: 200, stalls: "android" }],
])("adopts https, http left alone, when https %s", async (_, https) => {
  const asked = serveOrigins({ [HTTPS]: https, [HTTP]: { status: 200 } });

  await expect(resolve()).resolves.toMatchObject({ ok: true, url: HTTPS });
  expect(asked.mock.calls.map(([url]) => url)).toEqual([HTTPS]);
});

// Android decodes Brotli before it hands over the status, and waits for 4 KB of
// body to do so: a stalled one would look like no answer at all.
test.each<[string, Record<string, string> | undefined]>([
  ["with headers", headers],
  ["without headers", undefined],
  ["with an Accept-Encoding header", { ...headers, "Accept-Encoding": "br" }],
  ["with an accept-encoding header", { ...headers, "accept-encoding": "br" }],
])("does not let the server answer in Brotli, %s", async (_, sent) => {
  const asked = serveOrigins({ [HTTPS]: { status: 200 } });

  await reachabilityProbe(HTTPS, new AbortController().signal, sent);

  expect(asked.mock.calls[0][1]?.headers).toEqual({
    ...(sent && headers),
    "Accept-Encoding": "gzip",
  });
});

test("closes an answer it does not read to the end", async () => {
  const asked = serveOrigins({ [HTTPS]: { status: 200, stalls: "ios" } });

  await resolve();

  expect(asked.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test("goes on to http, headers included, when https gives no answer", async () => {
  const asked = serveOrigins({ [HTTP]: { status: 200 } });

  await expect(resolve()).resolves.toMatchObject({ ok: true, url: HTTP });
  expect(asked.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
    [HTTPS, expect.objectContaining(headers)],
    [HTTP, expect.objectContaining(headers)],
  ]);
});

test("does not take the 404 iOS makes up for an address it cannot read", async () => {
  const made: FakeAnswer = { status: 404, url: "file:///marlin" };
  serveOrigins({ [HTTPS]: made, [HTTP]: made });

  await expect(resolve()).resolves.toEqual({
    ok: false,
    reason: "unreachable",
  });
});

import { type FakeAnswer, serveOrigins } from "@/test-utils/fakeServers";
import { resolveServerUrl } from "../resolve";
import { seerrProbe } from "./seerr";

const headers = { "X-Proxy-Secret": "example" };
const HTTPS = "https://seerr.example.com";
const HTTP = "http://seerr.example.com";
const SEERR: FakeAnswer = { status: 200, body: '{"version":"3.0.0"}' };

afterEach(() => jest.restoreAllMocks());

test("finds a Seerr that only speaks http on its port, headers set", async () => {
  const asked = serveOrigins({ "http://192.0.2.10:5055": SEERR });

  await expect(
    resolveServerUrl("192.0.2.10:5055", seerrProbe, {
      headers: () => headers,
    }),
  ).resolves.toEqual({
    ok: true,
    url: "http://192.0.2.10:5055",
    meta: { version: "3.0.0" },
  });
  expect(asked.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
    ["https://192.0.2.10:5055/api/v1/status", expect.objectContaining(headers)],
    ["http://192.0.2.10:5055/api/v1/status", expect.objectContaining(headers)],
  ]);
});

describe("keeps the headers off http when https", () => {
  test.each<[string, "wrong-service" | "unreachable", FakeAnswer]>([
    ["refuses with a 401", "wrong-service", { status: 401 }],
    ["refuses with a 403", "wrong-service", { status: 403 }],
    ["shows a login page", "wrong-service", { status: 200, body: "<html>" }],
    ["is another service", "wrong-service", { status: 200, body: "{}" }],
    ["fails with a 502", "unreachable", { status: 502 }],
    ["fails with a 503", "unreachable", { status: 503 }],
    [
      "never ends its answer, on iOS",
      "unreachable",
      { status: 200, body: '{"vers', stalls: "ios" },
    ],
    [
      "never ends its answer, on Android",
      "unreachable",
      { status: 200, body: '{"vers', stalls: "android" },
    ],
    [
      // Android gives what had arrived, without an error.
      "drops the connection mid-answer",
      "unreachable",
      { status: 200, body: '{"vers', contentType: "application/json" },
    ],
  ])("%s, and reports %s", async (_, reason, https) => {
    const asked = serveOrigins({ [HTTPS]: https, [HTTP]: SEERR });

    await expect(
      resolveServerUrl("seerr.example.com", seerrProbe, {
        headers: () => headers,
        timeoutMs: 20,
      }),
    ).resolves.toEqual({ ok: false, reason });
    expect(asked.mock.calls.map(([url]) => url)).toEqual([
      `${HTTPS}/api/v1/status`,
    ]);
  });
});

test.each([403, 502])(
  "without headers, a %i everywhere stays unreachable",
  async (status) => {
    serveOrigins({ [HTTPS]: { status }, [HTTP]: { status } });

    await expect(
      resolveServerUrl("seerr.example.com", seerrProbe),
    ).resolves.toEqual({ ok: false, reason: "unreachable" });
  },
);

test.each<[string, Exclude<FakeAnswer, string>]>([
  [
    "is cut short",
    { status: 200, body: '{"version":', contentType: "application/json" },
  ],
  ["never ends", { status: 200, stalls: "ios" }],
])("names where a redirect led when the body %s", async (_, answer) => {
  serveOrigins({
    [HTTPS]: { ...answer, url: "https://www.seerr.example.com/api/v1/status" },
    [HTTP]: SEERR,
  });

  await expect(
    resolveServerUrl("seerr.example.com", seerrProbe, {
      headers: () => headers,
      timeoutMs: 20,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "unreachable",
    redirectedTo: "https://www.seerr.example.com",
  });
});

// The headers do not follow a redirect to another server, which then refuses.
test.each<[string, FakeAnswer]>([
  ["refuses", { status: 403, url: "https://www.seerr.example.com/api" }],
  [
    "shows a login page",
    { status: 200, body: "<html>", url: "https://www.seerr.example.com/login" },
  ],
])("names where a redirect led when that server %s", async (_, https) => {
  serveOrigins({ [HTTPS]: https, [HTTP]: SEERR });

  await expect(
    resolveServerUrl("seerr.example.com", seerrProbe, {
      headers: () => headers,
    }),
  ).resolves.toEqual({
    ok: false,
    reason: "wrong-service",
    redirectedTo: "https://www.seerr.example.com",
  });
});

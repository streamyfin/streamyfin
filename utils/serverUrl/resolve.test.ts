import { resolveServerUrl } from "./resolve";
import type { ServerProbe, ServerProbeOutcome } from "./types";

// Candidate preference is observable even with an instant probe.
const probe: ServerProbe = async (url) =>
  url === "https://192.0.2.10:8096"
    ? { status: "unreachable" }
    : { status: "ok" };

test.each([
  ["jellyfin.example.com", "https://jellyfin.example.com"],
  ["192.0.2.10:8096", "http://192.0.2.10:8096"],
  ["https://media.example.com/jellyfin", "https://media.example.com/jellyfin"],
  ["http://nas.example.com:8096", "http://nas.example.com:8096"],
  [
    "media.example.com:8920/jellyfin",
    "https://media.example.com:8920/jellyfin",
  ],
])("resolves %s to %s", async (input, url) => {
  await expect(resolveServerUrl(input, probe)).resolves.toMatchObject({
    ok: true,
    url,
  });
});

test("rejects a bracketed IPv6 address before probing", async () => {
  const recordProbe = jest.fn(probe);
  await expect(resolveServerUrl("[2001:db8::1]", recordProbe)).resolves.toEqual(
    {
      ok: false,
      reason: "invalid",
    },
  );
  expect(recordProbe).not.toHaveBeenCalled();
});

describe("with custom proxy headers", () => {
  const secret = { "X-Proxy-Secret": "example" };
  const headers = () => secret;
  const HTTPS_URL = "https://seerr.example.com";
  const HTTP_URL = "http://seerr.example.com";

  /** Holds every probe until the test answers it, and lists the URLs asked. */
  function heldProbe() {
    const asked: string[] = [];
    const answers = new Map<string, (outcome: ServerProbeOutcome) => void>();
    const probe: ServerProbe = (url, signal) =>
      new Promise((resolve, reject) => {
        asked.push(url);
        answers.set(url, resolve);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    return {
      probe,
      asked,
      answer: (url: string, outcome: ServerProbeOutcome) =>
        answers.get(url)?.(outcome),
    };
  }

  test("sends nothing over http when https answers", async () => {
    const { probe, asked, answer } = heldProbe();
    const result = resolveServerUrl("seerr.example.com", probe, { headers });

    expect(asked).toEqual([HTTPS_URL]);
    answer(HTTPS_URL, { status: "ok" });

    await expect(result).resolves.toMatchObject({ ok: true, url: HTTPS_URL });
    expect(asked).toEqual([HTTPS_URL]);
  });

  test.each([
    ["with the headers when they may go there", headers, secret],
    [
      "without them when they may not",
      (url: string) => (url === HTTPS_URL ? secret : {}),
      {},
    ],
  ])("tries http once https has failed, %s", async (_, headersFor, onHttp) => {
    const probe = jest.fn<ReturnType<ServerProbe>, Parameters<ServerProbe>>(
      async (url) =>
        url === HTTPS_URL ? { status: "unreachable" } : { status: "ok" },
    );

    await expect(
      resolveServerUrl("seerr.example.com", probe, { headers: headersFor }),
    ).resolves.toMatchObject({ ok: true, url: HTTP_URL });
    expect(probe.mock.calls.map(([url, , sent]) => [url, sent])).toEqual([
      [HTTPS_URL, secret],
      [HTTP_URL, onHttp],
    ]);
  });

  // A server that refuses is there: "unreachable" would send the user the
  // wrong way. One that fails is as good as down.
  test.each<[string, ServerProbeOutcome, string]>([
    [
      "refuses the request",
      { status: "unreachable", answered: "refused" },
      "wrong-service",
    ],
    ["shows another page", { status: "wrong-service" }, "wrong-service"],
    ["fails", { status: "unreachable", answered: "failed" }, "unreachable"],
  ])(
    "sends nothing over http when https answers and %s",
    async (_, outcome, reason) => {
      const { probe, asked, answer } = heldProbe();
      const result = resolveServerUrl("seerr.example.com", probe, { headers });

      answer(HTTPS_URL, outcome);

      await expect(result).resolves.toEqual({ ok: false, reason });
      expect(asked).toEqual([HTTPS_URL]);
    },
  );

  test("tries http once https has timed out", async () => {
    const { probe, asked, answer } = heldProbe();
    jest.useFakeTimers();
    try {
      const result = resolveServerUrl("seerr.example.com", probe, {
        headers,
        timeoutMs: 1000,
      });

      await jest.advanceTimersByTimeAsync(999);
      expect(asked).toEqual([HTTPS_URL]);
      await jest.advanceTimersByTimeAsync(1);
      expect(asked).toEqual([HTTPS_URL, HTTP_URL]);

      answer(HTTP_URL, { status: "ok" });
      await expect(result).resolves.toMatchObject({ ok: true, url: HTTP_URL });
    } finally {
      jest.useRealTimers();
    }
  });

  test("never reaches http when cancelled while https is pending", async () => {
    const { probe, asked } = heldProbe();
    const controller = new AbortController();
    const result = resolveServerUrl("seerr.example.com", probe, {
      headers,
      signal: controller.signal,
    });

    controller.abort();

    await expect(result).resolves.toEqual({ ok: false, reason: "cancelled" });
    expect(asked).toEqual([HTTPS_URL]);
  });

  test("keeps an address typed with http:// on http", async () => {
    const { probe, asked, answer } = heldProbe();
    const result = resolveServerUrl(HTTP_URL, probe, { headers });

    answer(HTTP_URL, { status: "ok" });

    await expect(result).resolves.toMatchObject({ ok: true, url: HTTP_URL });
    expect(asked).toEqual([HTTP_URL]);
  });

  test("still reports a refusal as unreachable without headers", async () => {
    const refuse: ServerProbe = async () => ({
      status: "unreachable",
      answered: "refused",
    });

    await expect(
      resolveServerUrl("seerr.example.com", refuse),
    ).resolves.toEqual({ ok: false, reason: "unreachable" });
  });

  // useIntegrationHeaders hands over an empty object when none are set.
  test.each([
    ["no headers", undefined],
    ["an empty set of headers", () => ({})],
  ])("asks https and http together with %s", async (_, none) => {
    const { probe, asked, answer } = heldProbe();
    const result = resolveServerUrl("seerr.example.com", probe, {
      headers: none,
    });

    expect(asked).toEqual([HTTPS_URL, HTTP_URL]);
    answer(HTTP_URL, { status: "ok" });
    answer(HTTPS_URL, { status: "ok" });

    // https stays preferred, even when http answered first.
    await expect(result).resolves.toMatchObject({ ok: true, url: HTTPS_URL });
  });
});

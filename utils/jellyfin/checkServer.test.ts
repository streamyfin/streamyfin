import type { CustomHeader } from "@/utils/customHeaders/types";

// The log module reaches Sentry and MMKV, so it is stubbed with the surface
// this spec's module under test actually calls.
const loggedMessages: Array<{
  level: string;
  message: string;
  data?: unknown;
}> = [];
jest.mock("@/utils/log", () => ({
  writeToLog: (level: string, message: string, data?: unknown) => {
    loggedMessages.push({ level, message, data });
  },
  writeInfoLog: (message: string, data?: unknown) => {
    loggedMessages.push({ level: "INFO", message, data });
  },
  writeErrorLog: (message: string) => {
    loggedMessages.push({ level: "ERROR", message });
  },
  writeDebugLog: () => undefined,
  logAndCaptureError: (message: string) => {
    loggedMessages.push({ level: "ERROR", message });
  },
  readFromLog: () => [],
}));

const mockSavedHeaders = new Map<string, CustomHeader[]>();
const persistedHeaders: Array<{ url: string; headers: CustomHeader[] }> = [];
jest.mock("@/utils/secureCredentials", () => ({
  getServerCustomHeaders: (url: string) => mockSavedHeaders.get(url) ?? [],
  updateServerCustomHeaders: (url: string, headers: CustomHeader[]) => {
    persistedHeaders.push({ url, headers });
  },
}));

// Only the scrubber is wanted from utils/sentry: what a log message is by the
// time it has left the app. The SDK and what it reads at start-up are not.
jest.mock("@/utils/storedSettings", () => ({}));
jest.mock("@/utils/version", () => ({}));

import { scrubDeep } from "@/utils/sentry";
import {
  checkJellyfinServer,
  HeaderNotSentError,
  HttpNotTriedError,
  RedirectedElsewhereError,
  ServerTooOldError,
} from "./checkServer";

// --- fetch stub ------------------------------------------------------------

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let fetchCalls: FetchCall[] = [];
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;

const realFetch = globalThis.fetch;
globalThis.fetch = ((url: string, init?: RequestInit) => {
  fetchCalls.push({ url, init });
  return fetchImpl(url, init);
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});

const okResponse = (body: Record<string, unknown> = {}): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({
      Version: "10.10.7",
      ServerName: "Homelab",
      ProductName: "Jellyfin Server",
      ...body,
    }),
  }) as Response;

const statusResponse = (status: number): Response =>
  ({ ok: false, status, json: async () => ({}) }) as Response;

const networkError = () =>
  Promise.reject(new TypeError("Network request failed"));

/** Simulates a socket that accepts but never answers — only the caller's
 * abort signal ends it, like a plain-HTTP port receiving a TLS handshake. */
const hangUntilAborted = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("Aborted")));
  });

/** Routes by protocol so tests can script https and http independently. */
const routes = (impl: {
  https?: (init?: RequestInit) => Promise<Response>;
  http?: (init?: RequestInit) => Promise<Response>;
}) => {
  fetchImpl = (url, init) =>
    url.startsWith("https://")
      ? (impl.https ?? networkError)(init)
      : (impl.http ?? networkError)(init);
};

beforeEach(() => {
  fetchCalls = [];
  loggedMessages.length = 0;
  mockSavedHeaders.clear();
  persistedHeaders.length = 0;
  fetchImpl = networkError;
});

const header = (key: string, value: string): CustomHeader => ({
  key,
  value,
  enabled: true,
});

// --- scheme handling -------------------------------------------------------
// Regression tests for "local IP with a typed http:// won't connect": the
// probe used to discard the typed scheme and always try https first, which
// can hang against a plain-HTTP port on a LAN IP.

describe("checkJellyfinServer scheme handling", () => {
  test("a typed http:// is trusted as-is — no https probe is ever made", async () => {
    routes({ http: async () => okResponse() });

    const result = await checkJellyfinServer("http://192.168.1.10:8096");

    expect(result).toEqual({
      url: "http://192.168.1.10:8096",
      name: "Homelab",
    });
    expect(fetchCalls.map((c) => c.url)).toEqual([
      "http://192.168.1.10:8096/System/Info/Public",
    ]);
  });

  test("a typed https:// is never silently downgraded to http", async () => {
    routes({}); // everything unreachable

    const result = await checkJellyfinServer("https://media.example.com");

    expect(result).toBeUndefined();
    expect(fetchCalls.map((c) => c.url)).toEqual([
      "https://media.example.com/System/Info/Public",
    ]);
  });

  test("schemeless input probes https first, then falls back to http", async () => {
    routes({ https: networkError, http: async () => okResponse() });

    const result = await checkJellyfinServer("192.168.1.10:8096");

    expect(result).toEqual({
      url: "http://192.168.1.10:8096",
      name: "Homelab",
    });
    expect(fetchCalls.map((c) => c.url)).toEqual([
      "https://192.168.1.10:8096/System/Info/Public",
      "http://192.168.1.10:8096/System/Info/Public",
    ]);
  });

  test("says when the answer came through a redirect", async () => {
    const answeredAt = (url: string) => async () => ({ ...okResponse(), url });
    // The last one is https, http and https again: only the path tells.
    for (const url of [
      "http://host/System/Info/Public",
      "https://other/System/Info/Public",
      "https://host/jellyfin/System/Info/Public",
    ]) {
      routes({ https: answeredAt(url) });
      expect(await checkJellyfinServer("https://host")).toMatchObject({
        url: "https://host",
        redirected: true,
      });
    }

    // The platform spells the same address its own way.
    routes({ https: answeredAt("https://host/System/Info/Public") });
    for (const typed of ["https://host", "https://HOST:443"]) {
      const direct = await checkJellyfinServer(typed);
      expect(direct?.redirected).toBeUndefined();
    }
  });

  test("the typed scheme survives casing and surrounding whitespace", async () => {
    routes({ http: async () => okResponse() });

    const result = await checkJellyfinServer("  HTTP://192.168.1.10:8096  ");

    expect(result?.url).toBe("http://192.168.1.10:8096");
    expect(fetchCalls).toHaveLength(1);
  });

  test("port and path are preserved verbatim", async () => {
    routes({ http: async () => okResponse() });

    const result = await checkJellyfinServer("http://10.0.0.5:3000/jellyfin");

    expect(result?.url).toBe("http://10.0.0.5:3000/jellyfin");
    expect(fetchCalls[0]?.url).toBe(
      "http://10.0.0.5:3000/jellyfin/System/Info/Public",
    );
  });

  test("a legacy /emby address is probed at the root first", async () => {
    // Jellyfin 12 removed the /emby and /mediabrowser aliases, so probing
    // under one 404s on an upgraded server.
    routes({ https: async () => okResponse() });

    const result = await checkJellyfinServer("https://host.example/emby/");

    expect(result?.url).toBe("https://host.example");
    expect(fetchCalls.map((call) => call.url)).toEqual([
      "https://host.example/System/Info/Public",
    ]);
  });

  test("a caller can have the address as typed tried first", async () => {
    routes({ https: async () => okResponse() });
    const typedFirst = { typedFirst: true };
    const input = "https://host.example/emby";

    const typed = await checkJellyfinServer(
      input,
      undefined,
      undefined,
      typedFirst,
    );
    expect(typed?.url).toBe("https://host.example/emby");
    expect(typed?.isRoot).toBeUndefined();

    fetchImpl = async (url) =>
      url.includes("/emby/") ? statusResponse(404) : okResponse();
    const root = await checkJellyfinServer(
      input,
      undefined,
      undefined,
      typedFirst,
    );
    expect(root).toMatchObject({ url: "https://host.example", isRoot: true });
  });

  test("a too-old answer at the root still tries the address as typed", async () => {
    // The root is a guess: another service can live there.
    fetchImpl = async (url) =>
      okResponse({ Version: url.includes("/emby/") ? "10.11.0" : "4.8.0.0" });

    const result = await checkJellyfinServer("https://host.example/emby");

    expect(result?.url).toBe("https://host.example/emby");
  });

  test("a root that cannot be reached still tries the address as typed", async () => {
    // A proxy can serve Jellyfin under /emby with nothing behind the root.
    fetchImpl = async (url) =>
      url.includes("/emby/") ? okResponse() : networkError();

    const result = await checkJellyfinServer("https://host.example/emby");

    expect(result?.url).toBe("https://host.example/emby");
  });

  test("another service at the root does not stand in for the one typed", async () => {
    fetchImpl = async (url) =>
      okResponse(url.includes("/emby/") ? {} : { ProductName: "Other" });

    const result = await checkJellyfinServer("https://host.example/emby");

    expect(result?.url).toBe("https://host.example/emby");
  });

  test("the root borrows the saved headers of the /emby address", async () => {
    // Saved servers carry their proxy headers under the address they were
    // saved with, and the gateway rejects a root probe without them.
    const saved = [header("CF-Access-Client-Id", "saved")];
    mockSavedHeaders.set("https://host.example/emby", saved);
    routes({ https: async () => okResponse() });

    await checkJellyfinServer("https://host.example/emby");

    expect(
      (fetchCalls[0]?.init as { headers?: Record<string, string> })?.headers,
    ).toEqual({ "Accept-Encoding": "gzip", "CF-Access-Client-Id": "saved" });
    expect(persistedHeaders).toEqual([
      { url: "https://host.example", headers: saved },
    ]);
  });

  test("a legacy /emby address is kept when only it answers", async () => {
    // A reverse proxy can serve Jellyfin under /emby itself.
    fetchImpl = async (url) =>
      url.includes("/emby/") ? okResponse() : statusResponse(404);

    const result = await checkJellyfinServer("https://host.example/emby");

    expect(result?.url).toBe("https://host.example/emby");
    expect(fetchCalls.map((call) => call.url)).toEqual([
      "https://host.example/System/Info/Public",
      "https://host.example/emby/System/Info/Public",
    ]);
  });
});

// --- probe robustness ------------------------------------------------------

describe("checkJellyfinServer probing", () => {
  test("a hanging candidate is aborted after the timeout instead of blocking the fallback", async () => {
    routes({ https: hangUntilAborted, http: async () => okResponse() });

    const result = await checkJellyfinServer(
      "192.168.1.10:8096",
      undefined,
      20,
    );

    expect(result?.url).toBe("http://192.168.1.10:8096");
    // Probe failures are routine (fallback still succeeds here), so they log
    // as WARN — local trail only, never a Sentry event.
    expect(
      loggedMessages.some(
        (m) => m.level === "WARN" && m.message.includes("timed out after 20ms"),
      ),
    ).toBe(true);
  });

  test("a non-OK https answer (e.g. a gateway 403) still falls through to http", async () => {
    routes({
      https: async () => statusResponse(403),
      http: async () => okResponse(),
    });

    const result = await checkJellyfinServer("192.168.1.10:8096");

    expect(result?.url).toBe("http://192.168.1.10:8096");
    expect(
      loggedMessages.some(
        (m) => m.level === "WARN" && m.message.includes("HTTP 403"),
      ),
    ).toBe(true);
  });

  test("returns undefined when nothing answers", async () => {
    routes({});

    const result = await checkJellyfinServer("192.168.1.10:8096");

    expect(result).toBeUndefined();
    expect(fetchCalls).toHaveLength(2);
  });

  test("a server older than 10.10 throws ServerTooOldError", async () => {
    routes({ http: async () => okResponse({ Version: "10.8.13" }) });

    await expect(
      checkJellyfinServer("http://192.168.1.10:8096"),
    ).rejects.toThrow(ServerTooOldError);
  });

  test("an unparseable version is given the benefit of the doubt", async () => {
    routes({ http: async () => okResponse({ Version: "unstable" }) });

    const result = await checkJellyfinServer("http://192.168.1.10:8096");

    expect(result?.url).toBe("http://192.168.1.10:8096");
  });
});

// --- custom headers --------------------------------------------------------

describe("checkJellyfinServer custom headers", () => {
  test("typed headers are sent with the probe and persisted only for the URL that answered", async () => {
    routes({ https: networkError, http: async () => okResponse() });
    const typed = [header("CF-Access-Client-Id", "abc")];

    await checkJellyfinServer("192.168.1.10:8096", typed);

    const httpCall = fetchCalls.find((c) => c.url.startsWith("http://"));
    expect(
      (httpCall?.init as { headers?: Record<string, string> })?.headers,
    ).toEqual({ "Accept-Encoding": "gzip", "CF-Access-Client-Id": "abc" });
    expect(persistedHeaders).toEqual([
      { url: "http://192.168.1.10:8096", headers: typed },
    ]);
  });

  test("saved headers are reused when none are passed, and nothing is re-persisted", async () => {
    mockSavedHeaders.set("http://192.168.1.10:8096", [
      header("CF-Access-Client-Id", "saved"),
    ]);
    routes({ http: async () => okResponse() });

    await checkJellyfinServer("http://192.168.1.10:8096");

    expect(
      (fetchCalls[0]?.init as { headers?: Record<string, string> })?.headers,
    ).toEqual({ "Accept-Encoding": "gzip", "CF-Access-Client-Id": "saved" });
    expect(persistedHeaders).toHaveLength(0);
  });

  test("headers that fail to reach the server are not persisted", async () => {
    routes({});

    await checkJellyfinServer("192.168.1.10:8096", [
      header("CF-Access-Client-Id", "abc"),
    ]);

    expect(persistedHeaders).toHaveLength(0);
  });

  // Left and started again with other headers, the check left behind can be
  // the last to answer.
  test("typed headers are not persisted by a check dropped meanwhile", async () => {
    let dropped = false;
    routes({
      https: async () => {
        dropped = true;
        return okResponse();
      },
    });

    const result = await checkJellyfinServer(
      "jellyfin.example.com",
      [header("CF-Access-Client-Id", "old")],
      undefined,
      { isWanted: () => !dropped },
    );

    expect(result).toBeUndefined();
    expect(persistedHeaders).toHaveLength(0);
  });
});

// --- headers stay off http -------------------------------------------------
// Header values are secrets, and http sends them in clear text. A proxy that
// refused over https used to get them a second time over http.

describe("checkJellyfinServer keeps the custom headers off http", () => {
  const HOST = "media.example.com";
  const secret = [header("CF-Access-Client-Secret", "abc")];
  const loginPage = async () =>
    ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected character: <");
      },
    }) as unknown as Response;

  const probed = () =>
    fetchCalls.map(({ url }) => url.replace("/System/Info/Public", ""));
  /** The check, with the error it ends on as its result. */
  const check = (input: string, headers?: CustomHeader[], timeout?: number) =>
    checkJellyfinServer(input, headers, timeout).catch((e: unknown) => e);

  test.each([
    ["refuses with a 401", async () => statusResponse(401)],
    ["refuses with a 403", async () => statusResponse(403)],
    ["has nothing there (404)", async () => statusResponse(404)],
    ["shows a login page", loginPage],
  ])("http gets nothing when https %s", async (_, https) => {
    routes({ https, http: async () => okResponse() });

    const result = await check(HOST, secret);

    expect(probed()).toEqual([`https://${HOST}`]);
    expect(result).toBeInstanceOf(HttpNotTriedError);
    expect(persistedHeaders).toHaveLength(0);
  });

  // The headers stay with the server asked, so the one the redirect leads to
  // refuses: an address with www, an old name, a gateway's login page.
  test.each([
    ["is refused there", async () => statusResponse(403)],
    ["shows a login page there", loginPage],
  ])("names where a redirect led when the check %s", async (_, answer) => {
    routes({
      https: async () => ({
        ...(await answer()),
        url: "https://www.media.example.com/System/Info/Public",
      }),
      http: async () => okResponse(),
    });

    const result = await check(HOST, secret);

    expect(probed()).toEqual([`https://${HOST}`]);
    expect(result).toBeInstanceOf(RedirectedElsewhereError);
    expect(result).toMatchObject({ address: "https://www.media.example.com" });
    expect(persistedHeaders).toHaveLength(0);
  });

  test("names where the address as typed leads, not where the root does", async () => {
    fetchImpl = async (url) => ({
      ...statusResponse(403),
      url: url.includes("/emby/")
        ? "https://www.media.example.com/emby/System/Info/Public"
        : "https://login.example.com/",
    });

    expect(await check(`https://${HOST}/emby`, secret)).toMatchObject({
      address: "https://www.media.example.com/emby",
    });
  });

  // It leads nowhere else: what is left to say is that http would send them in clear text.
  test("a redirect to the same address over http is no other address", async () => {
    routes({
      https: async () => ({
        ...statusResponse(403),
        url: `http://${HOST}/System/Info/Public`,
      }),
      http: async () => okResponse(),
    });

    expect(await check(HOST, secret)).toBeInstanceOf(HttpNotTriedError);
    expect(probed()).toEqual([`https://${HOST}`]);
  });

  test("a redirect does not hide the server that then answers", async () => {
    routes({
      https: async () => ({
        ...statusResponse(403),
        url: "https://login.example.com/",
      }),
      http: async () => okResponse(),
    });

    expect(await check(HOST)).toMatchObject({ url: `http://${HOST}` });
  });

  const stalled =
    (json: (init?: RequestInit) => Promise<unknown>) =>
    async (init?: RequestInit) =>
      ({ ok: true, status: 200, json: () => json(init) }) as Response;

  // On Android, a stalled Brotli body holds back the status itself.
  test("the server is not let answer in Brotli", async () => {
    routes({ https: async () => okResponse() });

    await check(HOST, secret);

    expect(fetchCalls[0]?.init).toMatchObject({
      headers: { "Accept-Encoding": "gzip" },
    });
  });

  // Down rather than refusing: the headers are not what needs checking.
  test.each([
    ["fails with a 502", async () => statusResponse(502)],
    ["fails with a 503", async () => statusResponse(503)],
    ["never ends its answer, on iOS", stalled(hangUntilAborted)],
    [
      // The aborted body ends with what had arrived, and does not parse.
      "never ends its answer, on Android",
      stalled(async (init) => {
        await hangUntilAborted(init).catch(() => undefined);
        return JSON.parse('{"Vers');
      }),
    ],
  ])(
    "http gets nothing, and the server is out of reach, when https %s",
    async (_, https) => {
      routes({ https, http: async () => okResponse() });

      expect(await check(HOST, secret, 20)).toBeUndefined();
      expect(probed()).toEqual([`https://${HOST}`]);
      expect(loggedMessages.map(({ message }) => message)).toContain(
        "Server check: https answered, http not tried with custom headers",
      );
    },
  );

  test.each([
    ["is out of reach", networkError],
    ["times out", hangUntilAborted],
  ])("http is tried, with the headers, when https %s", async (_, https) => {
    routes({ https, http: async () => okResponse() });

    const result = await check(HOST, secret, 20);

    expect(result).toEqual({ url: `http://${HOST}`, name: "Homelab" });
    expect(fetchCalls[1]?.init).toMatchObject({
      headers: { "CF-Access-Client-Secret": "abc" },
    });
  });

  test("nothing answering at all is not reported as http left out", async () => {
    routes({});

    expect(await check(HOST, secret)).toBeUndefined();
    expect(probed()).toEqual([`https://${HOST}`, `http://${HOST}`]);
  });

  test("an address iOS cannot read is not reported as an https answer", async () => {
    // iOS looks for a file of that name instead, and answers 404 itself.
    fetchImpl = async (url) =>
      ({
        ok: false,
        status: 404,
        url: `file:///${encodeURIComponent(url)}`,
      }) as Response;

    expect(await check(`${HOST}:18611127`, secret)).toBeUndefined();
  });

  test("a server too old over https is still reported as too old", async () => {
    routes({ https: async () => okResponse({ Version: "10.8.13" }) });

    expect(await check(HOST, secret)).toBeInstanceOf(ServerTooOldError);
  });

  test("a typed http:// still sends them", async () => {
    routes({ http: async () => okResponse() });

    await check(`http://${HOST}`, secret);

    expect(fetchCalls[0]?.init).toMatchObject({
      headers: { "CF-Access-Client-Secret": "abc" },
    });
  });

  test("a typed https:// that is refused says nothing about http", async () => {
    routes({ https: async () => statusResponse(403) });

    expect(await check(`https://${HOST}`, secret)).toBeUndefined();
  });

  test.each([
    ["an empty list", []],
    ["a header with no value", [header("CF-Access-Client-Secret", " ")]],
    ["a disabled header", [{ ...secret[0], enabled: false }]],
  ])("with %s, http is tried as without headers", async (_, headers) => {
    routes({
      https: async () => statusResponse(403),
      http: async () => okResponse(),
    });

    expect(await check(HOST, headers)).toMatchObject({ url: `http://${HOST}` });
  });

  describe("with a legacy /emby address", () => {
    test("a refusal at the https root leaves the second https address its turn", async () => {
      fetchImpl = async (url) =>
        url.startsWith(`https://${HOST}/emby/`)
          ? okResponse()
          : statusResponse(403);

      expect(await check(`${HOST}/emby`, secret)).toMatchObject({
        url: `https://${HOST}/emby`,
      });
      expect(probed()).toEqual([`https://${HOST}`, `https://${HOST}/emby`]);
    });

    test("one https answer is enough to skip both http addresses", async () => {
      fetchImpl = async (url) => {
        if (url.startsWith("http://")) return okResponse();
        return url.includes("/emby/") ? networkError() : statusResponse(403);
      };

      const result = await check(`${HOST}/emby`, secret);

      expect(probed()).toEqual([`https://${HOST}`, `https://${HOST}/emby`]);
      expect(result).toBeInstanceOf(HttpNotTriedError);
    });

    test("a refusal at one https address outweighs a failure at the other", async () => {
      fetchImpl = async (url) =>
        statusResponse(url.includes("/emby/") ? 502 : 403);

      expect(await check(`${HOST}/emby`, secret)).toBeInstanceOf(
        HttpNotTriedError,
      );
    });

    // The root borrows the headers saved for the address as typed.
    test.each(["https", "http"])(
      "headers borrowed from the saved %s address count",
      async (scheme) => {
        mockSavedHeaders.set(`${scheme}://${HOST}/emby`, secret);
        routes({
          https: async () => statusResponse(403),
          http: async () => okResponse(),
        });

        const result = await check(`${HOST}/emby`);

        expect(probed()).toEqual([`https://${HOST}`, `https://${HOST}/emby`]);
        expect(result).toBeInstanceOf(HttpNotTriedError);
      },
    );
  });
});

// --- what leaves the app ---------------------------------------------------
// A log message is mirrored into Sentry as a breadcrumb (utils/log.tsx), and
// the scrubber it passes on the way only knows a host by its scheme or as an
// IPv4 address. The check logged the address as it was typed, which is
// usually without a scheme, and once more with the scheme taken off: users'
// server hostnames stood in plain text in the breadcrumbs of REACT-NATIVE-78,
// -73, -62, -5J and -50.

describe("checkJellyfinServer — the typed address stays out of what Sentry is sent", () => {
  const HOST = "jellyfin.example.org";

  /** The log messages as they arrive at Sentry. */
  const reachesSentry = () =>
    loggedMessages
      .map(({ message }) => scrubDeep(message) as string)
      .join("\n");

  const TYPED = [
    HOST,
    `https://${HOST}`,
    `${HOST}:8096`,
    `http://${HOST}:8096/jellyfin`,
    `  HTTPS://Jellyfin.Example.org  `,
  ];

  test.each(TYPED)("typed as %j, and nothing answers", async (input) => {
    routes({});

    await checkJellyfinServer(input);

    expect(loggedMessages.length).toBeGreaterThan(0);
    expect(reachesSentry().toLowerCase()).not.toContain(HOST);
  });

  test.each(TYPED)("typed as %j, and the server answers", async (input) => {
    routes({
      https: async () => okResponse(),
      http: async () => okResponse(),
    });

    await checkJellyfinServer(input);

    expect(reachesSentry().toLowerCase()).not.toContain(HOST);
  });

  // The platform's own error names the host it could not reach, each in its
  // own words: Android quotes it, iOS writes it into a sentence. What failed
  // is still said, which is what the breadcrumb is for.
  test.each([
    [
      `java.net.UnknownHostException: Unable to resolve host "${HOST}": No address associated with hostname`,
      "java.net.UnknownHostException: Unable to resolve host",
    ],
    [
      `javax.net.ssl.SSLPeerUnverifiedException: Hostname ${HOST} not verified`,
      "javax.net.ssl.SSLPeerUnverifiedException: Hostname [server] not verified",
    ],
    [
      `The certificate for this server is invalid. You might be connecting to a server that is pretending to be \u201c${HOST}\u201d which could put your confidential information at risk.`,
      "pretending to be \u201c[server]\u201d",
    ],
  ])("a failure that names the host: %s", async (message, kept) => {
    routes({
      https: () => Promise.reject(new Error(message)),
      http: () => Promise.reject(new Error(message)),
    });

    await checkJellyfinServer(`${HOST}:8096`);

    expect(reachesSentry()).not.toContain(HOST);
    expect(reachesSentry()).toContain(kept);
  });

  // Jellyfin names itself after its machine unless told otherwise, and an
  // admin who renames it often picks the domain.
  test("a server named after its own address", async () => {
    routes({ https: async () => okResponse({ ServerName: HOST }) });

    const result = await checkJellyfinServer(HOST);

    expect(result?.name).toBe(HOST);
    expect(reachesSentry()).not.toContain(HOST);
  });

  // The host is read out of the address the way the probe's URL is built
  // from it. A second reading of the same text took `admin@host` for the
  // host and gave up on `user:password@host`, so neither was found in the
  // error and the host stayed in it.
  test.each([
    `admin@${HOST}`,
    `https://admin:hunter2@${HOST}:8096/jellyfin`,
    `${HOST}\\jellyfin`,
  ])("typed as %j, with a failure that names the host", async (input) => {
    const failure = () =>
      Promise.reject(new Error(`Hostname ${HOST} not verified`));
    routes({ https: failure, http: failure });

    await checkJellyfinServer(input);

    expect(reachesSentry()).not.toContain(HOST);
    expect(reachesSentry()).not.toContain("hunter2");
    expect(reachesSentry()).toContain("Hostname [server] not verified");
  });

  test("an IPv6 address typed in brackets", async () => {
    const failure = () =>
      Promise.reject(new Error("Hostname 2001:db8::5 not verified"));
    routes({ https: failure, http: failure });

    await checkJellyfinServer("[2001:db8::5]:8096");

    expect(reachesSentry()).not.toContain("2001:db8::5");
  });

  // A certificate error goes on to list the names the certificate is for.
  test("a failure that lists the certificate's other names", async () => {
    const message = [
      `Hostname ${HOST} not verified:`,
      "    certificate: sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "    DN: CN=*.example.org",
      "    subjectAltNames: [*.example.org, example.org]",
    ].join("\n");
    routes({ https: () => Promise.reject(new Error(message)) });

    await checkJellyfinServer(`https://${HOST}`);

    expect(reachesSentry()).not.toContain("example.org");
    expect(reachesSentry()).toContain("Hostname [server] not verified");
    // The lines cut from the message stay in the log on the device, where a
    // user fixing their certificate reads them.
    expect(JSON.stringify(loggedMessages.map(({ data }) => data))).toContain(
      "subjectAltNames",
    );
  });

  // The log on the device is the user's own, and where they look when their
  // server does not answer.
  test("the log on the device still says which address was checked", async () => {
    routes({});

    await checkJellyfinServer(`${HOST}:8096`);

    expect(JSON.stringify(loggedMessages.map(({ data }) => data))).toContain(
      `${HOST}:8096`,
    );
  });
});

// The log on the device also goes to the system log, which a bug report or a
// sysdiagnose takes along, so an address loses its credentials even where no
// URL pattern would find them: a password holding a character that ends the
// authority, or a token alone in front of an address typed without a scheme.
describe("checkJellyfinServer: an address is logged without its credentials", () => {
  const TYPED = [
    "user:pa#SECRET@jf.example.org:8096",
    "user:pa/SECRET@jf.example.org:8096",
    "user:pa?SECRET@jf.example.org:8096",
    "user:pa SECRET@jf.example.org:8096",
    'user:pa"SECRET@jf.example.org:8096',
    "https://user:pa/SECRET@jf.example.org:8096",
    "SECRET@jf.example.org:8096",
    "user:SECRET@jf.example.org:8096/emby",
  ];

  test.each(TYPED)("typed as %j, and nothing answers", async (input) => {
    routes({});

    await checkJellyfinServer(input);

    const logged = JSON.stringify(loggedMessages);
    expect(logged).not.toContain("SECRET");
    expect(logged).toContain("[redacted]@jf.example.org:8096");
  });

  // Android parses the address with java.net.URL, which takes what follows the
  // first colon for the port and quotes it when it is not a number.
  test("a platform error that quotes a piece of the password", async () => {
    const refused = () =>
      Promise.reject(new Error('For input string: "SECRET"'));
    routes({ https: refused, http: refused });

    await checkJellyfinServer("user:SECRET#word@jf.example.org");

    expect(JSON.stringify(loggedMessages)).not.toContain("SECRET");
  });

  test("the probe still carries the credentials", async () => {
    routes({ https: async () => okResponse() });

    const found = await checkJellyfinServer("user:SECRET@jf.example.org");

    expect(found?.url).toBe("https://user:SECRET@jf.example.org");
    expect(JSON.stringify(loggedMessages)).not.toContain("SECRET");
  });
});

// Saved by a build that took any character. It goes on no request, so the
// gateway refuses the app: the sign-in has to say which header to correct.
describe("checkJellyfinServer: a saved header that cannot be sent", () => {
  const URL_TYPED = "https://jf.example.org";
  beforeEach(() => {
    mockSavedHeaders.set(URL_TYPED, [header("X-Gateway", "clé")]);
  });
  afterEach(() => mockSavedHeaders.delete(URL_TYPED));

  test("is named when the server cannot be used without it", async () => {
    routes({ https: async () => statusResponse(403) });

    const failure = await checkJellyfinServer(URL_TYPED).catch((e) => e);

    expect(failure).toBeInstanceOf(HeaderNotSentError);
    expect(failure.header).toBe("X-Gateway");
    expect(JSON.stringify(loggedMessages)).not.toContain("clé");
  });

  // A gateway sends a request without its header to its own sign-in page: that
  // address is not the server's, and entering it would lead nowhere.
  test.each([
    ["with a scheme", URL_TYPED, URL_TYPED],
    ["without a scheme", "jf.example.org", URL_TYPED],
    ["under /emby", `${URL_TYPED}/emby`, `${URL_TYPED}/emby`],
  ])("is named before where a redirect led, %s", async (_, input, savedFor) => {
    mockSavedHeaders.clear();
    mockSavedHeaders.set(savedFor, [header("X-Gateway", "clé")]);
    routes({
      https: async () => ({
        ...statusResponse(403),
        url: "https://login.example.com/",
      }),
    });

    const failure = await checkJellyfinServer(input).catch((e) => e);

    expect(failure).toBeInstanceOf(HeaderNotSentError);
    expect(failure.header).toBe("X-Gateway");
  });

  test("leaves the redirect to be named once every header can be sent", async () => {
    mockSavedHeaders.set(URL_TYPED, [header("X-Gateway", "cle")]);
    routes({
      https: async () => ({
        ...statusResponse(403),
        url: "https://login.example.com/",
      }),
    });

    const failure = await checkJellyfinServer(URL_TYPED).catch((e) => e);

    expect(failure).toBeInstanceOf(RedirectedElsewhereError);
    expect(failure.address).toBe("https://login.example.com");
  });

  // Its field already says so, and the rows typed replace the saved ones.
  test("stops there when it was just typed, and saves nothing", async () => {
    routes({ https: async () => okResponse() });

    const failure = await checkJellyfinServer(URL_TYPED, [
      header("X-Plain", "abc"),
      header("X-Typed", "clé"),
    ]).catch((e) => e);

    expect(failure).toBeInstanceOf(HeaderNotSentError);
    expect(failure.header).toBe("X-Typed");
    expect(fetchCalls).toHaveLength(0);
    expect(persistedHeaders).toHaveLength(0);
  });

  // Refused for its space, so nothing masks it.
  test("keeps a secret pasted with its name out of the log", async () => {
    mockSavedHeaders.set(URL_TYPED, [header("X-Gateway: invented-key", "a")]);
    routes({ https: async () => statusResponse(403) });

    const failure = await checkJellyfinServer(URL_TYPED).catch((e) => e);

    expect(failure).toBeInstanceOf(HeaderNotSentError);
    expect(JSON.stringify(loggedMessages)).toContain("headerNotSent");
    expect(JSON.stringify(loggedMessages)).not.toContain("invented-key");
  });

  // http is not tried once https answered: its header is not what failed.
  test("is not named for an address that was not tried", async () => {
    mockSavedHeaders.set(URL_TYPED, [header("X-Plain", "abc")]);
    mockSavedHeaders.set("http://jf.example.org", [header("X-Other", "clé")]);
    routes({ https: async () => statusResponse(403) });

    const failure = await checkJellyfinServer("jf.example.org").catch((e) => e);

    expect(fetchCalls).toHaveLength(1);
    expect(failure).toBeInstanceOf(HttpNotTriedError);
    mockSavedHeaders.delete("http://jf.example.org");
  });

  test("does not stop a server that answers without it", async () => {
    routes({ https: async () => okResponse() });

    expect(await checkJellyfinServer(URL_TYPED)).toMatchObject({
      url: URL_TYPED,
    });
    expect(
      (fetchCalls[0]?.init as { headers?: Record<string, string> })?.headers,
    ).toEqual({ "Accept-Encoding": "gzip" });
  });
});

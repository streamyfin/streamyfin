import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import {
  type AxiosAdapter,
  AxiosError,
  CanceledError,
  type InternalAxiosRequestConfig,
} from "axios";
import { Provider } from "jotai";
import type React from "react";
import { toast } from "sonner-native";
import {
  SEERR_COOKIES_STORAGE_KEY,
  SEERR_USER_STORAGE_KEY,
} from "@/constants/Seerr";
import { clearMmkv } from "@/test-utils/mmkv";
import { pluginSettingsAtom } from "@/utils/atoms/settings";
import { updateIntegrationHeaderConfig } from "@/utils/customHeaders";
import { writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { DiscoverSliderType } from "@/utils/seerr/types";
import { store } from "@/utils/store";
import { useHeldBackHeaders } from "./useHeldBackHeaders";
import {
  Endpoints,
  SeerrApi,
  seerrPublicSettingsQuery,
  useSeerr,
  useSeerrImageCache,
} from "./useSeerr";

// Ships as ES modules, which Jest does not load.
// The settings atom imports the screens that edit it; the client reads none.

const mockWriteToLog = jest.mocked(writeToLog);
const mockToastError = jest.mocked(toast.error);

// A Seerr that answers 200 with `body`, as the wire carries it: axios parses
// it, and hands back a string it could not parse as it came.
const answering = (body: string) => {
  const api = new SeerrApi("https://seerr.example");
  const adapter: AxiosAdapter = async (config) => ({
    data: body,
    status: 200,
    statusText: "OK",
    headers: {},
    config,
  });
  api.axios.defaults.adapter = adapter;
  return api;
};

// What stands in front of a Seerr answers in its place, with a 200: a
// proxy's login page, a URL that points at the web app rather than the API.
// The body then reached Discover as the sliders and crashed its render
// (Sentry REACT-NATIVE-8V).
describe("SeerrApi.discoverSettings", () => {
  test("gives the sliders the server sends", async () => {
    const sliders = [
      { id: 1, type: DiscoverSliderType.TRENDING, order: 0, enabled: true },
    ];
    expect(await answering(JSON.stringify(sliders)).discoverSettings()).toEqual(
      sliders,
    );
  });

  test("has no sliders when a page answers in the server's place", async () => {
    expect(
      await answering(
        "<!DOCTYPE html><html><body>Sign in</body></html>",
      ).discoverSettings(),
    ).toEqual([]);
    // Local only: it is the user's setup, and nothing the app can act on.
    expect(mockWriteToLog).toHaveBeenCalledWith(
      "WARN",
      "Seerr discover settings are not a list",
      expect.stringContaining("<!DOCTYPE html>"),
    );
  });

  test("has no sliders when the answer is an object", async () => {
    expect(
      await answering('{"message":"Not found"}').discoverSettings(),
    ).toEqual([]);
  });

  test("has no sliders when the answer is empty", async () => {
    expect(await answering("").discoverSettings()).toEqual([]);
  });
});

// The genres row's request, answered the same way in Seerr's place. Read as
// genres, a page's characters crash the row: the TypeError of
// REACT-NATIVE-WG.
describe("SeerrApi.getGenreSliders", () => {
  test("gives the genres the server sends", async () => {
    const genres = [{ id: 18, name: "Drama", backdrops: ["/drama.jpg"] }];
    expect(
      await answering(JSON.stringify(genres)).getGenreSliders(Endpoints.MOVIE),
    ).toEqual(genres);
  });

  test("has no genres when a page answers in the server's place", async () => {
    expect(
      await answering(
        "<!DOCTYPE html><html><body>Sign in</body></html>",
      ).getGenreSliders(Endpoints.TV),
    ).toEqual([]);
    expect(mockWriteToLog).toHaveBeenCalledWith(
      "WARN",
      "Seerr genre sliders are not a list",
      expect.stringContaining("<!DOCTYPE html>"),
    );
  });
});

// A Seerr the device cannot reach from where it is.
const unreachable = () => {
  const api = new SeerrApi("https://seerr.example");
  api.axios.defaults.adapter = async () => {
    throw new Error("Network Error");
  };
  return api;
};

describe("SeerrApi.test", () => {
  // The settings screen tests an address the user just typed and says when it
  // fails. A sign-in tests the plugin's address without being asked, and must
  // not toast over the home screen when that Seerr is out of reach.
  test("says when the server cannot be reached", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await unreachable().test()).toEqual({
      isValid: false,
      requiresPass: false,
    });
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  test("stays quiet when the caller asks it to", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await unreachable().test({ quiet: true })).toEqual({
      isValid: false,
      requiresPass: false,
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });
});

// The cookies the system's network layer keeps on its own and sends with every
// request. It takes them from each answer it reads, not from one cut short.
let systemCookie: string | undefined;

// A Seerr whose answers wait for `answer()`, each carrying the cookie
// of `session`.
const answeringLate = (
  session = "late",
  handBack = (config: InternalAxiosRequestConfig) => config,
  stillCurrent?: () => boolean,
) => {
  const api = new SeerrApi(
    "https://seerr.example",
    undefined,
    undefined,
    stillCurrent,
  );
  const waiting: (() => void)[] = [];
  api.axios.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      config.signal?.addEventListener?.("abort", () =>
        reject(new CanceledError()),
      );
      waiting.push(() => {
        if (config.signal?.aborted) return;
        systemCookie = `connect.sid=${session}`;
        resolve({
          data: { id: 7, version: "3.4.0" },
          status: 200,
          statusText: "OK",
          headers: { "set-cookie": [`connect.sid=${session}; Path=/`] },
          config: handBack(config),
        });
      });
    });
  const sent = () => waitFor(() => expect(waiting).toHaveLength(1));
  return { api, sent, waiting, answer: () => waiting.shift()?.() };
};

// The sign-out the settings page and a Jellyfin sign-out both run.
const signOut = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  const { result, unmount } = await renderHook(() => useSeerr(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(async () => result.current.clearAllSeerrData());
  await unmount();
  client.clear();
};

// An answer still on its way when the user signed out put the session's cookie
// back in storage, where it stayed.
describe("a Seerr answer that arrives after the sign-out", () => {
  beforeEach(() => {
    clearMmkv();
    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 7 });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=first"]);
    systemCookie = undefined;
  });

  test("leaves no cookie behind", async () => {
    const { api, sent, answer } = answeringLate();
    const asked = api.publicSettings().catch(() => {});
    await sent();

    await signOut();
    answer();
    await asked;

    expect(storage.getString(SEERR_COOKIES_STORAGE_KEY)).toBeUndefined();
    expect(storage.getString(SEERR_USER_STORAGE_KEY)).toBeUndefined();
  });

  test("leaves no cookie behind when it answers a test of the address", async () => {
    storage.remove(SEERR_USER_STORAGE_KEY);
    const { api, sent, answer } = answeringLate();
    const asked = api.test({ quiet: true });
    await sent();

    await signOut();
    answer();
    await asked;

    expect(storage.getString(SEERR_COOKIES_STORAGE_KEY)).toBeUndefined();
  });

  // axios copies the config in some cases, so the answer's is not always the
  // object the request left with.
  test("leaves no cookie behind when the answer holds a copy of its config", async () => {
    const { api, sent, answer } = answeringLate("late", (config) => ({
      ...config,
    }));
    const asked = api.publicSettings().catch(() => {});
    await sent();

    await signOut();
    answer();
    await asked;

    expect(storage.getString(SEERR_COOKIES_STORAGE_KEY)).toBeUndefined();
  });

  test.each([
    ["a copy of its config", (c: InternalAxiosRequestConfig) => ({ ...c })],
    [
      "a config of its own",
      ({ headers }: InternalAxiosRequestConfig) => ({ headers }),
    ],
  ])(
    "keeps the current session's cookie when the answer holds %s",
    async (_, handBack) => {
      const { api, sent, answer } = answeringLate("current", handBack);
      const asked = api.publicSettings();
      await sent();

      answer();
      await asked;

      expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toContain(
        "connect.sid=current",
      );
    },
  );

  // The next sign-in opens its own session, which neither the sign-out nor the
  // previous session's late answer may touch.
  test("leaves alone the session signed in to right after", async () => {
    const previous = answeringLate("previous");
    const asked = previous.api.publicSettings().catch(() => {});
    await previous.sent();
    await signOut();

    const next = answeringLate("next");
    const signedIn = next.api.login("sam", "secret");
    await next.sent();
    next.answer();
    await signedIn;
    previous.answer();
    await asked;

    expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toContain(
      "connect.sid=next",
    );
    expect(storage.get(SEERR_USER_STORAGE_KEY)).toMatchObject({ id: 7 });
  });

  // The system's cookies are what signs each request, and Seerr sends its own
  // back with every answer: a late one made the next account act as the
  // previous one.
  test.each<[string, (api: SeerrApi) => Promise<unknown>]>([
    ["a sign-in", (api) => api.login("alice", "secret")],
    ["a read", (api) => api.publicSettings()],
  ])(
    "leaves the next account's cookie to the system when it answers %s",
    async (_, ask) => {
      const previous = answeringLate("previous");
      const asked = ask(previous.api).catch(() => {});
      await previous.sent();
      await signOut();

      const next = answeringLate("next");
      const signedIn = next.api.login("sam", "secret");
      await next.sent();
      next.answer();
      await signedIn;
      previous.answer();
      await asked;

      expect(systemCookie).toBe("connect.sid=next");
    },
  );

  // "Reset Seerr config" leaves the same account in the app, so the check on the
  // account does not stop what comes after the step it cut.
  test("sends no further step of the sign-in it cut", async () => {
    const { api, sent, waiting } = answeringLate("previous");
    const primed = api.prime().catch(() => {});
    await sent();
    await signOut();
    await primed;
    waiting.length = 0;

    await expect(api.initiateQuickConnect()).rejects.toThrow("canceled");
    await expect(api.login("alice", "secret")).rejects.toThrow("canceled");

    expect(waiting).toHaveLength(0);
    expect(storage.getString(SEERR_USER_STORAGE_KEY)).toBeUndefined();
  });

  test("says nothing of the request it cut", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    storage.remove(SEERR_USER_STORAGE_KEY);
    const { api, sent } = answeringLate();
    const asked = api.test();
    await sent();

    await signOut();

    expect(await asked).toEqual({ isValid: false, requiresPass: false });
    expect(mockToastError).not.toHaveBeenCalled();
    expect(mockWriteToLog).not.toHaveBeenCalledWith(
      "WARN",
      expect.stringContaining("Seerr unreachable"),
    );
  });

  test("keeps the cookie of an answer that arrives while signed in", async () => {
    const { api, sent, answer } = answeringLate();
    const asked = api.publicSettings();
    await sent();

    answer();
    await asked;

    expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toEqual([
      "connect.sid=late",
      "Path=/",
    ]);
  });
});

// A sign-in can end after its account has left and the next one has signed in
// to Seerr. It stored its user over the next one's, then cleared the storage,
// and the next account was signed out of Seerr at its next launch.
describe("a sign-in to Seerr that ends after its account has left", () => {
  const theNextOne = { id: 9 };
  let left: boolean;
  const late = () => answeringLate("previous", undefined, () => !left);

  const nextAccountSignsIn = () => {
    left = true;
    storage.setAny(SEERR_USER_STORAGE_KEY, theNextOne);
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=next"]);
  };

  beforeEach(() => {
    clearMmkv();
    left = false;
  });

  test.each<[string, (api: SeerrApi) => Promise<unknown>]>([
    ["the password", (api) => api.login("alice", "secret")],
    ["the API key", (api) => api.loginWithApiKey("user-1")],
    ["Quick Connect", (api) => api.authenticateQuickConnect("secret")],
  ])("leaves the next account's session alone, with %s", async (_, signIn) => {
    const { api, sent, answer } = late();
    const signedIn = signIn(api);
    await sent();

    nextAccountSignsIn();
    answer();
    await signedIn;

    expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual(theNextOne);
    expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toEqual([
      "connect.sid=next",
    ]);
  });

  test("keeps the session of an account that is still there", async () => {
    const { api, sent, answer } = late();
    const signedIn = api.login("alice", "secret");
    await sent();

    answer();
    await signedIn;

    expect(storage.get(SEERR_USER_STORAGE_KEY)).toMatchObject({ id: 7 });
    expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toContain(
      "connect.sid=previous",
    );
  });
});

// A read refused with a 403 says the session is gone, and clears it.
describe("a Seerr session refused", () => {
  const refusing = () => {
    const api = new SeerrApi("https://seerr.example");
    let refuse = () => {};
    api.axios.defaults.adapter = (config) =>
      new Promise((_, reject) => {
        refuse = () =>
          reject(
            new AxiosError("refused", "ERR_BAD_REQUEST", config, undefined, {
              data: {},
              status: 403,
              statusText: "Forbidden",
              headers: {},
              config,
            }),
          );
      });
    return { api, refuse: () => refuse() };
  };

  beforeEach(() => {
    clearMmkv();
    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 7 });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=first"]);
  });

  test("is cleared", async () => {
    const { api, refuse } = refusing();
    const asked = api.publicSettings().catch(() => {});
    await act(async () => {});

    refuse();
    await asked;

    expect(storage.get(SEERR_USER_STORAGE_KEY)).toBeUndefined();
  });

  test("does not take the next one with it when the refusal comes after a sign-out", async () => {
    const { api, refuse } = refusing();
    const asked = api.publicSettings().catch(() => {});
    await act(async () => {});
    await signOut();
    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 9 });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=next"]);

    refuse();
    await asked;

    expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual({ id: 9 });
    expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toEqual([
      "connect.sid=next",
    ]);
  });
});

// Several reads leave together. Those still on their way when the client is
// replaced come back to a session that is no longer theirs to touch.
describe("a Seerr client replaced by another", () => {
  const HOME = "https://seerr.example";
  const MOVED = "https://moved.example.com";
  const FIRST = ["connect.sid=first"];
  let queryClient: QueryClient;
  let signedOut: () => Promise<void>;

  const provide = (seerrServerUrl: string, seerrApiKey?: string) =>
    store.set(pluginSettingsAtom, {
      seerrServerUrl: { locked: false, value: seerrServerUrl },
      ...(seerrApiKey && {
        seerrApiKey: { locked: false, value: seerrApiKey },
      }),
    } as never);
  const setGate = (value: string) =>
    updateIntegrationHeaderConfig(
      "seerr",
      {
        source: "custom",
        customHeaders: [{ key: "X-Gate", value, enabled: true }],
      },
      HOME,
    );

  /** Signed in, with one read on its way, which `answer` ends. */
  const reading = async ({ cacheImages = false } = {}) => {
    jest
      .spyOn(SeerrApi.prototype, "publicSettings")
      .mockResolvedValue({ cacheImages } as never);
    const { result, unmount } = await renderHook(
      () => ({ seerr: useSeerr(), headers: useHeldBackHeaders("seerr") }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <Provider store={store}>
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          </Provider>
        ),
      },
    );
    signedOut = async () => {
      await act(async () => result.current.seerr.setSeerrUser(undefined));
      await unmount();
    };
    await act(async () =>
      result.current.seerr.setSeerrUser({ id: 7 } as never),
    );
    await waitFor(() =>
      expect(result.current.seerr.seerrApi?.cacheImages).toBe(cacheImages),
    );

    const api = result.current.seerr.seerrApi as SeerrApi;
    const { promise, resolve } =
      Promise.withResolvers<[status: 200 | 401 | 403, body: unknown]>();
    api.axios.defaults.adapter = async (config) => {
      const [status, data] = await promise;
      const response = {
        data,
        status,
        statusText: "",
        headers: { "set-cookie": ["connect.sid=late"] },
        config,
      };
      if (status === 200) return response;
      throw new AxiosError("no", "ERR", config, undefined, response);
    };
    const read = api.service("radarr").catch(() => {});
    const answer = async (status: 200 | 401 | 403, body: unknown = []) => {
      resolve([status, body]);
      await act(async () => read);
    };
    return { result, api, answer };
  };
  const stored = () => ({
    user: storage.get(SEERR_USER_STORAGE_KEY),
    cookies: storage.get(SEERR_COOKIES_STORAGE_KEY),
  });

  beforeEach(() => {
    clearMmkv();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
    });
    provide(HOME);
    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 7 });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, FIRST);
  });
  afterEach(async () => {
    await signedOut();
    queryClient.clear();
    store.set(pluginSettingsAtom, undefined);
    jest.restoreAllMocks();
  });

  // The first refusal erased the session, and "Send them" brought it back.
  test("leaves the session its headers brought back, with an API key", async () => {
    setGate("s3cret");
    provide(MOVED, "key");
    const { result, answer } = await reading();
    storage.remove(SEERR_USER_STORAGE_KEY);
    await act(async () => result.current.headers.send());
    expect(stored().user).toEqual({ id: 7 });

    await answer(403);
    expect(stored().user).toEqual({ id: 7 });
  });

  test("leaves the session opened again once its headers go", async () => {
    setGate("s3cret");
    provide(MOVED);
    const { result, answer } = await reading();
    storage.remove(SEERR_USER_STORAGE_KEY);
    storage.remove(SEERR_COOKIES_STORAGE_KEY);
    await act(async () => result.current.headers.send());
    expect(result.current.seerr.seerrUser).toBeUndefined();

    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 7 });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=next"]);
    await act(async () =>
      result.current.seerr.setSeerrUser({ id: 7 } as never),
    );

    await answer(403);
    expect(stored()).toEqual({
      user: { id: 7 },
      cookies: ["connect.sid=next"],
    });
  });

  test.each<[string, ...(() => unknown)[]]>([
    ["the plugin moves Seerr", () => provide(MOVED)],
    [
      "the plugin moves Seerr and back",
      () => provide(MOVED),
      () => provide(HOME),
    ],
    ["its headers change", () => setGate("another")],
    ["its API key changes", () => provide(HOME, "key")],
  ])("touches nothing when %s", async (_, ...steps) => {
    for (const [status, cacheImages] of [
      [403, false],
      [200, false],
      // The client that loads its images through the server's cache.
      [403, true],
      [200, true],
    ] as const) {
      provide(HOME);
      const { result, api, answer } = await reading({ cacheImages });
      for (const step of steps) await act(async () => step());
      expect(result.current.seerr.seerrApi).not.toBe(api);

      await answer(status);
      expect(stored()).toEqual({ user: { id: 7 }, cookies: FIRST });
      await signedOut();
      queryClient.clear();
    }
  });

  // Seerr's answer once the cookie has expired, 30 days after the sign-in: the
  // client stayed, every read failed, and no sign-in ran (#3022).
  const NO_COOKIE = { message: "cookie 'connect.sid' required" };
  test.each([false, true])(
    "leaves the app signed out once its cookie has expired, image cache %s",
    async (cacheImages) => {
      const { result, answer } = await reading({ cacheImages });

      await answer(401, NO_COOKIE);

      expect(stored()).toEqual({ user: undefined, cookies: undefined });
      expect(result.current.seerr.seerrUser).toBeUndefined();
      expect(result.current.seerr.seerrApi).toBeUndefined();
    },
  );

  test("keeps its session when a proxy in front of Seerr answers 401", async () => {
    const { result, answer } = await reading();

    await answer(401, { message: "Unauthorized" });

    expect(stored()).toEqual({ user: { id: 7 }, cookies: FIRST });
    expect(result.current.seerr.seerrUser).toEqual({ id: 7 });
  });

  test("leaves the next session when its own cookie had expired", async () => {
    const { result, answer } = await reading();
    await act(async () =>
      result.current.seerr.setSeerrUser({ id: 8 } as never),
    );
    storage.setAny(SEERR_USER_STORAGE_KEY, { id: 8 });

    await answer(401, NO_COOKIE);

    expect(stored().user).toEqual({ id: 8 });
    expect(result.current.seerr.seerrUser).toEqual({ id: 8 });
  });

  // What the client does not depend on leaves it the session's.
  test.each([false, true])(
    "is not one that another setting changed around, image cache %s",
    async (cacheImages) => {
      const { answer } = await reading({ cacheImages });
      await act(async () =>
        store.set(pluginSettingsAtom, {
          ...store.get(pluginSettingsAtom),
          streamyStatsServerUrl: { locked: false, value: "https://s.example" },
        } as never),
      );

      await answer(403);
      expect(stored()).toEqual({ user: undefined, cookies: undefined });
    },
  );
});

describe("SeerrApi.imageProxy", () => {
  // Seerr's own app loads TMDB images through the server's image cache when its admin turned
  // caching on, and from TMDB otherwise, at the size in the URL.
  test("follows the server's image cache", () => {
    const api = new SeerrApi("https://seerr.example");

    expect(api.imageProxy("/abc.jpg", "w342")).toBe(
      "https://image.tmdb.org/t/p/w342/abc.jpg",
    );
    api.cacheImages = true;
    expect(api.imageProxy("/abc.jpg", "w342")).toBe(
      "https://seerr.example/imageproxy/tmdb/t/p/w342/abc.jpg",
    );
  });

  test("goes the same way for an episode still", () => {
    const api = new SeerrApi("https://seerr.example");
    api.cacheImages = true;

    expect(
      api.episodeStill("https://image.tmdb.org/t/p/original//abc.jpg"),
    ).toBe("https://seerr.example/imageproxy/tmdb/t/p/w300/abc.jpg");
  });
});

describe("useSeerrImageCache", () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    // No garbage collection timer, so Jest can exit when the spec ends.
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
    });
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  test("sets the client's image cache from the server's public settings", async () => {
    const api = new SeerrApi("https://seerr.example");
    jest
      .spyOn(api, "publicSettings")
      .mockResolvedValue({ cacheImages: true } as never);

    const { result } = await renderHook(() => useSeerrImageCache(api), {
      wrapper,
    });

    await waitFor(() => expect(result.current?.cacheImages).toBe(true));
    expect(result.current?.imageProxy("/abc.jpg", "w342")).toBe(
      "https://seerr.example/imageproxy/tmdb/t/p/w342/abc.jpg",
    );
    // Another client, for the readers that keep a URL until the client changes.
    expect(result.current).not.toBe(api);
  });

  // Seerr's default, until the server says otherwise.
  test("loads from TMDB while the settings are not in", async () => {
    const api = new SeerrApi("https://seerr.example");
    jest
      .spyOn(api, "publicSettings")
      .mockReturnValue(new Promise(() => {}) as never);

    const { result } = await renderHook(() => useSeerrImageCache(api), {
      wrapper,
    });

    expect(result.current).toBe(api);
    expect(api.cacheImages).toBe(false);
  });

  // A server that serves its images from TMDB: the client stays the same one.
  test("keeps loading from TMDB when the server does not cache images", async () => {
    const api = new SeerrApi("https://seerr.example");
    jest
      .spyOn(api, "publicSettings")
      .mockResolvedValue({ cacheImages: false } as never);

    const { result } = await renderHook(
      () => ({
        client: useSeerrImageCache(api),
        // Read in the same render, so the client below has seen the settings.
        settings: useQuery(seerrPublicSettingsQuery(api)).data,
      }),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current.settings).toEqual({ cacheImages: false }),
    );
    // One request: both readers share the query the client is built from.
    expect(api.publicSettings).toHaveBeenCalledTimes(1);
    expect(result.current.client).toBe(api);
    expect(api.cacheImages).toBe(false);
  });

  // The server's admin can turn the cache off while the app runs.
  test("goes back to TMDB when the server stops caching images", async () => {
    const api = new SeerrApi("https://seerr.example");
    const publicSettings = jest
      .spyOn(api, "publicSettings")
      .mockResolvedValue({ cacheImages: true } as never);

    const { result } = await renderHook(() => useSeerrImageCache(api), {
      wrapper,
    });
    await waitFor(() => expect(result.current?.cacheImages).toBe(true));

    publicSettings.mockResolvedValue({ cacheImages: false } as never);
    await act(() => queryClient.refetchQueries());

    await waitFor(() => expect(result.current).toBe(api));
    expect(api.cacheImages).toBe(false);
  });
});

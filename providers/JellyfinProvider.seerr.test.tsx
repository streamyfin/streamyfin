import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import * as SecureStore from "expo-secure-store";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { QUICK_CONNECT_POLL_INTERVAL_MS } from "@/constants/QuickConnect";
import {
  SEERR_COOKIES_STORAGE_KEY,
  SEERR_USER_STORAGE_KEY,
} from "@/constants/Seerr";
import { useSeerr } from "@/hooks/useSeerr";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore, secureStoreValues } from "@/test-utils/secureStore";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import {
  pluginSettingsAtom,
  pluginSettlingAtom,
  settingsAtom,
} from "@/utils/atoms/settings";
import {
  acceptOrigin,
  updateIntegrationHeaderConfig,
} from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { saveAccountCredential } from "@/utils/secureCredentials";
import { saveSeerrPassword } from "@/utils/seerrPassword";
import { store } from "@/utils/store";
import { PLUGIN_APPLIED_DEFAULTS_KEY } from "@/utils/storedSettings";
import { JellyfinProvider, useJellyfin } from "./JellyfinProvider";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
// The settings and the Seerr client stay real: which of them the provider
// waits for, and what it then sends to Seerr, is what this spec is about.
// The TV home screen tiles live in native modules.
jest.mock("@/utils/tvDiscovery/sync", () => ({
  clearTVDiscoverySafely: () => {},
}));

const JELLYFIN = "https://jellyfin.example.com";
const SEERR = "https://seerr.example.com";
const OWN_SEERR = "https://own-seerr.example.com";
const USER = { Id: "user-1", Name: "alice", ServerId: "server-1" };
const TOKEN = "0123456789abcdef0123456789abcdef";

let server: MockAdapter;

// What reached a Seerr, by address, in the order it was sent.
const askedOfSeerr = () =>
  [...server.history.get, ...server.history.post]
    .filter(({ baseURL }) => baseURL === SEERR || baseURL === OWN_SEERR)
    .map(({ baseURL, url }) => `${baseURL}${url ?? ""}`);

// Without the public settings, which the app reads once signed in.
const signInsAskedOfSeerr = () =>
  askedOfSeerr().filter((url) => !url.endsWith("/settings/public"));

const keySent = ({ headers }: { headers?: unknown }) =>
  (headers as Record<string, unknown> | undefined)?.["X-Api-Key"];

const seerrPasswords = () =>
  [...secureStoreValues.keys()].filter((key) => /seerr/i.test(key));

const pluginGives = (settings: Record<string, unknown>) => {
  store.set(pluginSettingsAtom, settings as never);
  server.onGet(/streamyfin\/config/i).reply(200, { settings });
};

/** The settings as they are before their first read from storage. */
const storedSettings = (settings: Record<string, unknown>) => {
  storage.set("settings", JSON.stringify(settings));
  store.set(settingsAtom, null);
};

const signedInAtLaunch = () => {
  storage.set("serverUrl", JELLYFIN);
  storage.set("token", TOKEN);
  storage.set("user", JSON.stringify(USER));
  store.set(userAtom, USER as never);
};

// The signed-in Seerr user outlives a test, and with one there is nothing to
// sign in.
let leaveSeerr: (() => void) | undefined;
let enterSeerr: ReturnType<typeof useSeerr>["setSeerrUser"] | undefined;
let seerr: ReturnType<typeof useSeerr> | undefined;

const renderProvider = async () => {
  const handle: { current?: ReturnType<typeof useJellyfin> } = {};
  const Probe = () => {
    handle.current = useJellyfin();
    seerr = useSeerr();
    const { setSeerrUser } = seerr;
    leaveSeerr = () => setSeerrUser(undefined);
    enterSeerr = setSeerrUser;
    return null;
  };
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      mutations: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <JotaiProvider store={store}>
      <QueryClientProvider client={client}>
        <JellyfinProvider>{children}</JellyfinProvider>
      </QueryClientProvider>
    </JotaiProvider>
  );
  await render(<Probe />, { wrapper: Wrapper });
  return () => {
    if (!handle.current) throw new Error("provider not mounted");
    return handle.current;
  };
};

/** Lets what an effect started reach the network, or not. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
  store.set(apiAtom, null);
  store.set(userAtom, null);
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
  server = new MockAdapter(axios);
  server.onGet(`${JELLYFIN}/Users/Me`).reply(200, USER);
  // A Jellyfin without Quick Connect: the sign-ins go to their second way in.
  server.onGet(/QuickConnect\/Enabled/).reply(200, false);
  server.onGet(/\/api\/v1\/status$/).reply(200, { version: "3.4.0" });
  server.onGet(/\/api\/v1\/user\/jellyfin\//).reply(200, { id: 7 });
  server.onPost(/\/api\/v1\/auth\/jellyfin$/).reply(200, { id: 7 });
});

afterEach(async () => {
  await act(async () => leaveSeerr?.());
  server.restore();
});

describe("the Seerr sign-in with the plugin's API key", () => {
  const withKey = {
    seerrServerUrl: { locked: false, value: SEERR },
    seerrApiKey: { locked: false, value: "key" },
  };

  beforeEach(() => {
    signedInAtLaunch();
    pluginGives(withKey);
  });

  test("runs once at launch when the automatic sign-in is on", async () => {
    storedSettings({ autoLoginSeerr: true });

    await renderProvider();
    await settle();

    expect(signInsAskedOfSeerr()).toEqual([
      `${SEERR}/api/v1/user/jellyfin/user-1`,
    ]);
  });

  // The gateway in front of Seerr refuses what comes without them.
  test("tries once more when the headers held back from Seerr go at last", async () => {
    storedSettings({ autoLoginSeerr: true });
    updateIntegrationHeaderConfig(
      "seerr",
      {
        source: "custom",
        customHeaders: [{ key: "X-Gate", value: "gate", enabled: true }],
      },
      undefined,
    );
    server.onGet(/\/api\/v1\/user\/jellyfin\//).reply(403);
    await renderProvider();
    await settle();
    const asked = `${SEERR}/api/v1/user/jellyfin/user-1`;
    expect(signInsAskedOfSeerr()).toEqual([asked]);

    await act(async () => acceptOrigin("seerr", SEERR));
    await settle();
    expect(signInsAskedOfSeerr()).toEqual([asked, asked]);
    expect(server.history.get.at(-1)?.headers).toMatchObject({
      "X-Gate": "gate",
    });
  });

  // Off means nothing reaches Seerr until the user asks for it.
  test("asks nothing of Seerr when the user turned the automatic sign-in off", async () => {
    storedSettings({ autoLoginSeerr: false });

    await renderProvider();
    await settle();

    expect(askedOfSeerr()).toEqual([]);
  });

  test("asks nothing of Seerr when the admin turned it off for everyone", async () => {
    pluginGives({ ...withKey, autoLoginSeerr: { locked: true, value: false } });
    storedSettings({ autoLoginSeerr: true });

    await renderProvider();
    await settle();

    expect(askedOfSeerr()).toEqual([]);
  });

  // With a key the app names who a request is for, by a number each Seerr gives
  // its users itself: the previous one's is somebody else on the next.
  test("asks the Seerr the plugin moved to who the user is there", async () => {
    const MOVED = "https://moved-seerr.example.com";
    storedSettings({ autoLoginSeerr: true });
    await renderProvider();
    await settle();
    expect(seerr?.seerrUser).toMatchObject({ id: 7 });

    server
      .onGet(/\/api\/v1\/user\/jellyfin\//)
      .reply(({ baseURL }) => [200, { id: baseURL === MOVED ? 12 : 7 }]);
    server.onPost(/\/api\/v1\/request$/).reply(201, {});
    await act(async () =>
      pluginGives({
        seerrServerUrl: { locked: false, value: MOVED },
        seerrApiKey: { locked: false, value: "next-key" },
      }),
    );
    await settle();
    await seerr?.seerrApi?.request({ mediaType: "movie", mediaId: 1 } as never);

    const [request] = server.history.post;
    expect(request.baseURL).toBe(MOVED);
    expect(JSON.parse(request.data)).toMatchObject({ userId: 12 });
  });

  test("asks it too when its key only comes later", async () => {
    storedSettings({ autoLoginSeerr: true });
    await renderProvider();
    await settle();
    server
      .onGet(/\/api\/v1\/user\/jellyfin\//)
      .reply(({ baseURL }) => [200, { id: baseURL === OWN_SEERR ? 12 : 7 }]);
    const seerrServerUrl = { locked: false, value: OWN_SEERR };
    await act(async () => pluginGives({ seerrServerUrl }));
    await settle();
    expect(seerr?.seerrUser).toMatchObject({ id: 7 });

    await act(async () => pluginGives({ ...withKey, seerrServerUrl }));
    await settle();

    expect(seerr?.seerrUser).toMatchObject({ id: 12 });
  });

  test("keeps the user when the same address is only written differently", async () => {
    storedSettings({ autoLoginSeerr: true });
    await renderProvider();
    await settle();
    const signedIn = seerr?.seerrUser;
    expect(signedIn).toMatchObject({ id: 7 });

    await act(async () =>
      pluginGives({
        ...withKey,
        seerrServerUrl: { locked: false, value: `${SEERR}/` },
      }),
    );
    await settle();

    expect(seerr?.seerrUser).toBe(signedIn);
    expect(signInsAskedOfSeerr()).toHaveLength(1);
  });

  // The form gives the user first, then the address they signed in at.
  test("keeps the user who has just signed in to another Seerr", async () => {
    storedSettings({ autoLoginSeerr: true });
    await renderProvider();
    await settle();

    await act(async () => {
      enterSeerr?.({ id: 12 } as never);
      store.set(settingsAtom, {
        ...store.get(settingsAtom),
        seerrServerUrl: OWN_SEERR,
        seerrApiKey: "my-key",
      } as never);
    });
    await settle();

    expect(seerr?.seerrUser).toMatchObject({ id: 12 });
  });

  describe("at the next launch of a signed-in user", () => {
    const launchAgain = async (settings: Record<string, unknown>) => {
      await act(async () => {
        screen.unmount();
        storedSettings(settings);
      });
      server.resetHistory();
      await renderProvider();
      await settle();
    };

    // The plugin's last answer is on the device, and its next one comes after.
    test("asks the Seerr the plugin moved to while the app was closed", async () => {
      const MOVED = "https://moved-seerr.example.com";
      storedSettings({ autoLoginSeerr: true });
      await renderProvider();
      await settle();
      expect(seerr?.seerrUser).toMatchObject({ id: 7 });

      server
        .onGet(/\/api\/v1\/user\/jellyfin\//)
        .reply(({ baseURL }) => [200, { id: baseURL === MOVED ? 12 : 7 }]);
      server.onGet(/streamyfin\/config/i).reply(200, {
        settings: {
          seerrServerUrl: { locked: false, value: MOVED },
          seerrApiKey: { locked: false, value: "next-key" },
        },
      });
      await launchAgain({ autoLoginSeerr: true });

      expect(store.get(pluginSettingsAtom)).toMatchObject({
        seerrServerUrl: { value: MOVED },
      });
      expect(seerr?.seerrUser).toMatchObject({ id: 12 });
    });

    // Until the stored settings load, the plugin's address stands in for it.
    test("keeps the user of the Seerr they typed themselves", async () => {
      const own = {
        autoLoginSeerr: true,
        seerrServerUrl: OWN_SEERR,
        seerrApiKey: "my-key",
      };
      storedSettings(own);
      await renderProvider();
      await settle();
      const signedIn = seerr?.seerrUser;
      expect(signedIn).toMatchObject({ id: 7 });

      // No new answer: what the plugin gave last stands.
      server.onGet(/streamyfin\/config/i).reply(503);
      await launchAgain(own);

      expect(seerr?.seerrUser).toBe(signedIn);
      expect(signInsAskedOfSeerr()).toEqual([]);
    });
  });

  // The key opens the whole of the admin's Seerr. The stored settings load just
  // after the first render, and until then the plugin's address stands in for
  // the user's own: nothing leaves for that one either.
  test("gives the plugin's key to no other Seerr", async () => {
    storedSettings({ autoLoginSeerr: true, seerrServerUrl: OWN_SEERR });

    await renderProvider();
    await settle();

    expect(askedOfSeerr()).toEqual([]);
  });

  test("goes to the user's own Seerr with the key they typed", async () => {
    storedSettings({
      autoLoginSeerr: true,
      seerrServerUrl: OWN_SEERR,
      seerrApiKey: "my-key",
    });

    await renderProvider();
    await settle();

    expect(signInsAskedOfSeerr()).toEqual([
      `${OWN_SEERR}/api/v1/user/jellyfin/user-1`,
    ]);
    expect(server.history.get.map(keySent)).not.toContain("key");
  });

  test("goes to the plugin's Seerr however its address was saved", async () => {
    storedSettings({ autoLoginSeerr: true, seerrServerUrl: `${SEERR}/` });

    await renderProvider();
    await settle();

    expect(server.history.get.map(keySent)).toContain("key");
  });

  // Signed in there with their password: the session is the cookie's.
  test("sends no key with the requests of a session on the user's own Seerr", async () => {
    storedSettings({ autoLoginSeerr: true, seerrServerUrl: OWN_SEERR });
    storage.setAny(SEERR_COOKIES_STORAGE_KEY, ["connect.sid=own"]);
    await renderProvider();

    await act(async () => enterSeerr?.({ id: 7 } as never));
    await settle();

    const sent = server.history.get.filter(
      ({ baseURL }) => baseURL === OWN_SEERR,
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map(keySent)).toEqual(sent.map(() => undefined));
  });
});

// The system keeps the cookie of every answer it reads, and Seerr sends one
// with each. The request is cut, so that a late answer is not read at all.
describe("a Seerr sign-in on its way when its account leaves", () => {
  const NEXT_USER = { Id: "user-2", Name: "bob", ServerId: "server-1" };
  const NEXT_TOKEN = "fedcba9876543210fedcba9876543210";
  let answerPrevious: () => void;

  const signInFor = (userId: string) =>
    server.history.get.filter(({ url }) =>
      url?.endsWith(`/jellyfin/${userId}`),
    );

  const leaving = async () => {
    signedInAtLaunch();
    storedSettings({ autoLoginSeerr: true });
    pluginGives({
      seerrServerUrl: { locked: false, value: SEERR },
      seerrApiKey: { locked: false, value: "key" },
    });
    const { promise, resolve } = Promise.withResolvers<[number, unknown]>();
    answerPrevious = () => resolve([200, { id: 7 }]);
    server
      .onGet(/\/api\/v1\/user\/jellyfin\//)
      .reply(({ url }) =>
        url?.endsWith(USER.Id) ? promise : [200, { id: 9 }],
      );
    const provider = await renderProvider();
    await waitFor(() => expect(signInFor(USER.Id)).toHaveLength(1));
    await settle();
    expect(seerr?.seerrUser).toBeUndefined();
    return provider;
  };

  const previousAnswersLate = async () => {
    expect(signInFor(USER.Id)[0].signal?.aborted).toBe(true);
    answerPrevious();
    await settle();
  };

  test("is cut by a Jellyfin sign-out", async () => {
    const provider = await leaving();

    await act(() => provider().logout());

    await previousAnswersLate();
    expect(seerr?.seerrUser).toBeUndefined();
  });

  test("is cut by a reset of the Seerr settings", async () => {
    await leaving();

    await act(async () => seerr?.clearAllSeerrData());

    await previousAnswersLate();
    expect(seerr?.seerrUser).toBeUndefined();
  });

  test("is cut by a switch of account, whose own sign-in goes through", async () => {
    const provider = await leaving();
    await saveAccountCredential({
      serverUrl: JELLYFIN,
      serverName: "",
      token: NEXT_TOKEN,
      userId: NEXT_USER.Id,
      username: NEXT_USER.Name,
      savedAt: Date.now(),
      securityType: "none",
    });
    server.onGet(`${JELLYFIN}/Users/Me`).reply(200, NEXT_USER);

    await act(() =>
      provider().loginWithSavedCredential(JELLYFIN, NEXT_USER.Id),
    );
    await settle();

    await previousAnswersLate();
    expect(signInFor(NEXT_USER.Id)).toHaveLength(1);
    expect(signInFor(NEXT_USER.Id)[0].signal?.aborted).toBe(false);
    expect(seerr?.seerrUser).toEqual({ id: 9 });
  });

  // Same user id, new session: its Seerr sign-in was cut with the old one.
  test.each([
    [
      "its password",
      (provider: ReturnType<typeof useJellyfin>) =>
        provider.loginWithPassword(JELLYFIN, "alice", "secret"),
    ],
    [
      "its saved token",
      (provider: ReturnType<typeof useJellyfin>) =>
        provider.loginWithSavedCredential(JELLYFIN, USER.Id),
    ],
  ])(
    "runs again when the same account comes back in with %s",
    async (_with, comeBack) => {
      const provider = await leaving();
      await saveAccountCredential({
        serverUrl: JELLYFIN,
        serverName: "",
        token: TOKEN,
        userId: USER.Id,
        username: USER.Name,
        savedAt: Date.now(),
        securityType: "none",
      });
      server.onPost(/AuthenticateByName/).reply(200, {
        AccessToken: NEXT_TOKEN,
        User: USER,
      });

      await act(() => comeBack(provider()));
      await settle();

      await previousAnswersLate();
      expect(signInFor(USER.Id)).toHaveLength(2);
      expect(seerr?.seerrUser).toEqual({ id: 7 });
    },
  );
});

// The plugin gives its key to administrators only, so the account in between
// may have no sign-in of its own to run.
test("a sign-in with the key gives no user to the Seerr that takes over without one", async () => {
  signedInAtLaunch();
  storedSettings({ autoLoginSeerr: true });
  pluginGives({
    seerrServerUrl: { locked: false, value: SEERR },
    seerrApiKey: { locked: false, value: "key" },
  });
  const { promise, resolve } = Promise.withResolvers<[number, unknown]>();
  server.onGet(/\/api\/v1\/user\/jellyfin\//).reply(() => promise);
  await renderProvider();
  await waitFor(() => expect(signInsAskedOfSeerr()).toHaveLength(1));

  await act(async () =>
    pluginGives({ seerrServerUrl: { locked: false, value: OWN_SEERR } }),
  );
  resolve([200, { id: 7 }]);
  await settle();

  expect(seerr?.seerrUser).toBeUndefined();
  expect(storage.get(SEERR_USER_STORAGE_KEY)).toBeUndefined();
});

describe("an account switched back to", () => {
  const NEXT_USER = { Id: "user-2", Name: "bob", ServerId: "server-1" };

  test("signs in to Seerr with the plugin's key again", async () => {
    signedInAtLaunch();
    storedSettings({ autoLoginSeerr: true });
    const address = { seerrServerUrl: { locked: false, value: SEERR } };
    const withKey = {
      ...address,
      seerrApiKey: { locked: false, value: "key" },
    };
    pluginGives(withKey);
    const provider = await renderProvider();
    await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 7 }));
    const switchTo = async (user: typeof NEXT_USER, token: string) => {
      await saveAccountCredential({
        serverUrl: JELLYFIN,
        serverName: "",
        token,
        userId: user.Id,
        username: user.Name,
        savedAt: Date.now(),
        securityType: "none",
      });
      server.onGet(`${JELLYFIN}/Users/Me`).reply(200, user);
      server
        .onGet(/streamyfin\/config/i)
        .reply(200, { settings: user === NEXT_USER ? address : withKey });
      await act(() => provider().loginWithSavedCredential(JELLYFIN, user.Id));
      await settle();
    };

    await switchTo(NEXT_USER, "fedcba9876543210fedcba9876543210");
    expect(seerr?.seerrUser).toBeUndefined();
    await switchTo(USER as typeof NEXT_USER, TOKEN);

    expect(seerr?.seerrUser).toEqual({ id: 7 });
  });
});

describe("the Seerr sign-in that follows a Jellyfin password sign-in", () => {
  const signIn = async () => {
    const provider = await renderProvider();
    await act(() => provider().setServer({ address: JELLYFIN }));
    await act(() => provider().login("alice", "secret"));
    await settle();
  };

  beforeEach(() => {
    pluginGives({ seerrServerUrl: { locked: false, value: SEERR } });
    server.onPost(/AuthenticateByName/).reply(200, {
      AccessToken: TOKEN,
      User: USER,
    });
  });

  test("signs in and keeps the password when the automatic sign-in is on", async () => {
    storedSettings({ autoLoginSeerr: true });

    await signIn();

    await waitFor(() =>
      expect(askedOfSeerr()).toContain(`${SEERR}/api/v1/auth/jellyfin`),
    );
    await waitFor(() => expect(seerrPasswords()).toHaveLength(1));
  });

  // An address the plugin gives is written once over the saved one, which then
  // stays what the user makes of it.
  const appliedBefore = (address: string) =>
    storage.setAny(PLUGIN_APPLIED_DEFAULTS_KEY, { seerrServerUrl: address });

  // A first sign-in knows no Seerr until the plugin answers it.
  test.each([
    ["as is", SEERR, undefined],
    ["with a last slash, saved without", `${SEERR}/`, SEERR],
    ["with the default port, saved without", `${SEERR}:443`, SEERR],
  ])(
    "signs in to the address the plugin's answer brings, written %s",
    async (_how, given, saved) => {
      store.set(pluginSettingsAtom, undefined);
      server.onGet(/streamyfin\/config/i).reply(200, {
        settings: { seerrServerUrl: { locked: false, value: given } },
      });
      storedSettings({ autoLoginSeerr: true, seerrServerUrl: saved });
      if (saved) appliedBefore(given);

      await signIn();

      expect(store.get(settingsAtom)?.seerrServerUrl).toBe(saved ?? given);

      await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 7 }));
      await waitFor(() => expect(seerrPasswords()).toHaveLength(1));
    },
  );

  // Their user of the plugin's Seerr is somebody else on their own.
  test("sends no password to the plugin's Seerr when the app uses the user's own", async () => {
    storedSettings({ autoLoginSeerr: true, seerrServerUrl: OWN_SEERR });
    appliedBefore(SEERR);

    await signIn();

    expect(store.get(settingsAtom)?.seerrServerUrl).toBe(OWN_SEERR);
    expect(askedOfSeerr()).not.toContain(`${SEERR}/api/v1/auth/jellyfin`);
    expect(seerr?.seerrUser).toBeUndefined();
    expect(seerrPasswords()).toEqual([]);
  });

  // Seerr can take a while to answer, and the setting is the user's to change
  // meanwhile, or the admin's.
  test("keeps no password when the setting is turned off during the sign-in", async () => {
    storedSettings({ autoLoginSeerr: true });
    const { promise, resolve } = Promise.withResolvers<[number, unknown]>();
    server.onPost(/\/api\/v1\/auth\/jellyfin$/).reply(() => promise);
    await signIn();
    await waitFor(() =>
      expect(askedOfSeerr()).toContain(`${SEERR}/api/v1/auth/jellyfin`),
    );

    await act(async () => {
      const settings = store.get(settingsAtom);
      store.set(settingsAtom, { ...settings, autoLoginSeerr: false } as never);
    });
    resolve([200, { id: 7 }]);
    await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 7 }));
    await settle();

    expect(seerrPasswords()).toEqual([]);
  });

  // The late answer names the user by the number of the Seerr left behind.
  test("leaves the new Seerr its user when the plugin moves it during the sign-in", async () => {
    storedSettings({ autoLoginSeerr: true });
    const { promise, resolve } = Promise.withResolvers<[number, unknown]>();
    server.onPost(/\/api\/v1\/auth\/jellyfin$/).reply(() => promise);
    server.onGet(/\/api\/v1\/user\/jellyfin\//).reply(200, { id: 12 });
    await signIn();
    await waitFor(() =>
      expect(askedOfSeerr()).toContain(`${SEERR}/api/v1/auth/jellyfin`),
    );

    await act(async () =>
      pluginGives({
        seerrServerUrl: { locked: true, value: OWN_SEERR },
        seerrApiKey: { locked: false, value: "key" },
      }),
    );
    await settle();
    resolve([200, { id: 7 }]);
    await settle();

    expect(seerr?.seerrUser).toEqual({ id: 12 });
    expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual({ id: 12 });
  });

  test("asks nothing of Seerr and keeps no password when it is off", async () => {
    storedSettings({ autoLoginSeerr: false });

    await signIn();

    expect(store.get(userAtom)?.Id).toBe(USER.Id);
    expect(askedOfSeerr()).toEqual([]);
    expect(seerrPasswords()).toEqual([]);
  });

  test("asks nothing of Seerr and keeps no password when the admin turned it off", async () => {
    pluginGives({
      seerrServerUrl: { locked: false, value: SEERR },
      autoLoginSeerr: { locked: true, value: false },
    });
    storedSettings({ autoLoginSeerr: true });

    await signIn();

    expect(askedOfSeerr()).toEqual([]);
    expect(seerrPasswords()).toEqual([]);
  });

  // The lock signs in without asking. Keeping the password on the device is
  // another matter, which the switch names, and the user had said no.
  test("signs in but keeps no password when the admin locked it on over the user's off", async () => {
    pluginGives({
      seerrServerUrl: { locked: false, value: SEERR },
      autoLoginSeerr: { locked: true, value: true },
    });
    storedSettings({ autoLoginSeerr: false });

    await signIn();

    await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 7 }));
    await settle();
    expect(seerrPasswords()).toEqual([]);
  });

  test("keeps the password when the admin locked it on and the user never turned it off", async () => {
    pluginGives({
      seerrServerUrl: { locked: false, value: SEERR },
      autoLoginSeerr: { locked: true, value: true },
    });
    storedSettings({});

    await signIn();

    await waitFor(() => expect(seerrPasswords()).toHaveLength(1));
  });
});

// The sign-out clears the account first, then what it left in Seerr. The
// keychain can be slow, and the next account can be in by the time it answers.
describe("a sign-out whose password is still being dropped", () => {
  const NEXT_USER = { Id: "user-2", Name: "bob", ServerId: "server-1" };

  beforeEach(() => {
    signedInAtLaunch();
    storedSettings({ autoLoginSeerr: true });
    pluginGives({ seerrServerUrl: { locked: false, value: SEERR } });
    server.onPost(/AuthenticateByName/).reply(200, {
      AccessToken: "fedcba9876543210fedcba9876543210",
      User: NEXT_USER,
    });
  });

  afterEach(() => jest.restoreAllMocks());

  test("leaves the next account's Seerr sign-in alone", async () => {
    const provider = await renderProvider();
    const { promise: keychain, resolve: keychainAnswers } =
      Promise.withResolvers<void>();
    const dropping = jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockImplementationOnce(() => keychain);
    const { promise: answer, resolve: seerrAnswers } =
      Promise.withResolvers<[number, unknown]>();
    server.onPost(/\/api\/v1\/auth\/jellyfin$/).reply(() => answer);

    let signedOut: Promise<unknown> | undefined;
    await act(async () => {
      signedOut = provider().logout();
    });
    await waitFor(() => expect(dropping).toHaveBeenCalled());
    expect(store.get(userAtom)).toBeNull();
    await act(() => provider().setServer({ address: JELLYFIN }));
    await act(() => provider().login("bob", "secret"));
    const signIn = () =>
      server.history.post.find(({ url }) => url?.endsWith("/auth/jellyfin"));
    await waitFor(() => expect(signIn()).toBeDefined());

    await act(async () => {
      keychainAnswers();
      await signedOut;
    });

    expect(signIn()?.signal?.aborted).toBe(false);
    seerrAnswers([200, { id: 9 }]);
    await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 9 }));
  });

  test("still drops the password when the Seerr data cannot be cleared", async () => {
    await saveSeerrPassword(JELLYFIN, USER.Id, "secret");
    const provider = await renderProvider();
    const remove = storage.remove.bind(storage);
    jest.spyOn(storage, "remove").mockImplementation((key) => {
      if (key === SEERR_USER_STORAGE_KEY) throw new Error("storage failed");
      return remove(key);
    });

    await act(() => provider().logout());

    expect(seerrPasswords()).toEqual([]);
  });
});

// Typed by one account, not given by the plugin: the next account must neither
// sign in there nor find it in its settings.
describe("a Seerr one account typed", () => {
  const NEXT_USER = { Id: "user-2", Name: "bob", ServerId: "server-1" };

  test("is asked nothing for the account switched to", async () => {
    signedInAtLaunch();
    storedSettings({
      autoLoginSeerr: true,
      seerrServerUrl: OWN_SEERR,
      seerrApiKey: "own-key",
    });
    const provider = await renderProvider();
    await waitFor(() => expect(seerr?.seerrUser).toEqual({ id: 7 }));
    const before = signInsAskedOfSeerr().length;
    await saveAccountCredential({
      serverUrl: JELLYFIN,
      serverName: "",
      token: "fedcba9876543210fedcba9876543210",
      userId: NEXT_USER.Id,
      username: NEXT_USER.Name,
      savedAt: Date.now(),
      securityType: "none",
    });
    server.onGet(`${JELLYFIN}/Users/Me`).reply(200, NEXT_USER);
    server.onGet(/streamyfin\/config/i).reply(200, { settings: {} });

    await act(() =>
      provider().loginWithSavedCredential(JELLYFIN, NEXT_USER.Id),
    );
    await settle();

    expect(store.get(userAtom)?.Id).toBe(NEXT_USER.Id);
    expect(signInsAskedOfSeerr()).toHaveLength(before);
    const settings = store.get(settingsAtom);
    expect(settings?.seerrServerUrl).toBeUndefined();
    expect(settings?.seerrApiKey).toBeUndefined();
  });
});

// Quick Connect replaces them as the other sign-ins do: without an answer they
// stayed the previous account's, and the next one's own waited behind them.
test("a sign-in by Quick Connect drops the plugin's settings its server does not give", async () => {
  jest.useFakeTimers({ doNotFake: ["setImmediate"] });
  try {
    storage.set("serverUrl", JELLYFIN);
    storedSettings({});
    server.onGet(/streamyfin\//i).reply(503);
    server
      .onPost(/QuickConnect\/Initiate/)
      .reply(200, { Code: "123456", Secret: "secret" });
    server.onGet(/QuickConnect\/Connect/).reply(200, { Authenticated: true });
    server
      .onPost(/AuthenticateWithQuickConnect/)
      .reply(200, { AccessToken: TOKEN, User: USER });
    const provider = await renderProvider();
    await act(async () => provider().setServer({ address: JELLYFIN }));
    await act(async () =>
      store.set(pluginSettingsAtom, {
        skipIntro: { locked: true, value: "auto" },
      } as never),
    );

    await act(async () => {
      await provider().initiateQuickConnect();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(QUICK_CONNECT_POLL_INTERVAL_MS + 1);
    });
    await settle();

    expect(store.get(userAtom)?.Id).toBe(USER.Id);
    expect(store.get(pluginSettingsAtom)).toBeUndefined();
    expect(store.get(pluginSettlingAtom)).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

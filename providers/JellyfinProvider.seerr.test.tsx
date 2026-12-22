import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { useSeerr } from "@/hooks/useSeerr";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore, secureStoreValues } from "@/test-utils/secureStore";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { JellyfinProvider, useJellyfin } from "./JellyfinProvider";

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
    .map((request) => `${request.baseURL ?? ""}${request.url ?? ""}`)
    .filter((url) => url.includes("seerr.example.com"));

// Without the public settings, which the app reads once signed in.
const signInsAskedOfSeerr = () =>
  askedOfSeerr().filter((url) => !url.endsWith("/settings/public"));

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

const renderProvider = async () => {
  const handle: { current?: ReturnType<typeof useJellyfin> } = {};
  const Probe = () => {
    handle.current = useJellyfin();
    const { setSeerrUser } = useSeerr();
    leaveSeerr = () => setSeerrUser(undefined);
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

  // The stored settings load just after the first render. Until then the
  // plugin's address stands in for the user's own, and got the first attempt.
  test("goes to the user's own Seerr, not to the plugin's before the settings load", async () => {
    storedSettings({ autoLoginSeerr: true, seerrServerUrl: OWN_SEERR });

    await renderProvider();
    await settle();

    expect(signInsAskedOfSeerr()).toEqual([
      `${OWN_SEERR}/api/v1/user/jellyfin/user-1`,
    ]);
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
});

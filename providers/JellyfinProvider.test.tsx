import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react-native";
import axios, { AxiosError, type AxiosRequestConfig } from "axios";
import MockAdapter from "axios-mock-adapter";
import * as expoRouter from "expo-router";
import * as SecureStore from "expo-secure-store";
import * as SplashScreen from "expo-splash-screen";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import {
  ACCOUNT_REMOVAL_WAIT_MS,
  SIGN_OUT_SESSION_END_TIMEOUT_MS,
} from "@/constants/Jellyfin";
import { PUSH_DEVICE_PATH } from "@/constants/Notifications";
import { given, request } from "@/test-utils/downloadDoor";
import { router } from "@/test-utils/expoRouter";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore, secureStoreValues } from "@/test-utils/secureStore";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { tvLaunchReadyAtom } from "@/utils/atoms/launch";
import * as endSession from "@/utils/jellyfin/endSession";
import { sessionEndsSettled } from "@/utils/jellyfin/endSession";
import * as legacyServerAddress from "@/utils/jellyfin/legacyServerAddress";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import {
  addServerToList,
  credentialKey,
  getAccountCredential,
  getPreviousServers,
  renameSavedServer,
  saveAccountCredential,
  updateServerCustomHeaders,
  updateServerLocalConfig,
} from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import {
  listRecords,
  putRequest,
  resetStoreCache,
} from "./Downloads/store/store";
import {
  JellyfinProvider,
  redirectForAuth,
  useJellyfin,
} from "./JellyfinProvider";

// The provider's own decisions stay real; what it reads settings and Seerr
// through is replaced, as neither has a say in a sign-out.
jest.mock("@/utils/atoms/settings", () => {
  const settingsModule = jest
    .requireActual("@/test-utils/settings")
    .makeSettingsModule();
  const handles = {
    setPluginSettings: () => {},
    forgetPluginSignIns: () => {},
    refreshStreamyfinPluginSettings: async () => undefined,
  };
  return {
    ...settingsModule,
    useSettings: () => ({ ...settingsModule.useSettings(), ...handles }),
  };
});
jest.mock("@/hooks/useSeerr", () => {
  const seerr = {
    clearAllSeerrData: async () => {},
    seerrUser: undefined,
    setSeerrUser: () => {},
  };
  return { SeerrApi: class {}, useSeerr: () => seerr };
});
// A refused sign-in names the header at fault.
jest.mock(
  "react-i18next",
  () => jest.requireActual("@/test-utils/i18next").translationWithValuesModule,
);
jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
// The TV home screen tiles live in native modules.
jest.mock("@/utils/tvDiscovery/sync", () => ({
  clearTVDiscoverySafely: () => {},
}));

const SERVER = "https://jellyfin.example.com";
const TOKEN = "0123456789abcdef0123456789abcdef";
const USER = { Id: "user-1", Name: "alice", ServerId: "server-1" };
// The same server, reached on the home network.
const LOCAL_SERVER = "http://192.168.1.10:8096";
const OTHER_TOKEN = "fedcba9876543210fedcba9876543210";
const OTHER_USER = { Id: "user-2", Name: "bob", ServerId: "server-1" };
// What a password sign-in of OTHER_USER gets when it does not reuse its token.
const FRESH_TOKEN = "00112233445566778899aabbccddeeff";
const THIRD_TOKEN = "ffeeddccbbaa99887766554433221100";
const THIRD_USER = { Id: "user-3", Name: "carol", ServerId: "server-1" };
const OTHER_SERVER = "https://other.example.com";
// The same server under the prefix older versions served it on.
const LEGACY_SERVER = `${SERVER}/emby`;

// Every api the provider creates gets an axios instance of its own, made from
// the global defaults, so the adapter installed there answers all of them.
let server: MockAdapter;

type Sent = AxiosRequestConfig;
const tokenOf = (config: Sent) =>
  /Token="([^"]+)"/.exec(String(config.headers?.Authorization))?.[1];
const requests = (match: (request: Sent) => boolean) =>
  [...server.history.get, ...server.history.post].filter(match);
const sentTo = (path: string) => (request: Sent) =>
  request.url?.endsWith(path) === true;
// The server ends a session on a POST only.
const sessionEnds = () =>
  server.history.post.filter(sentTo("/Sessions/Logout"));
// The two ways a sign-in opens the session of OTHER_USER.
const withSavedToken = (request: Sent) => tokenOf(request) === OTHER_TOKEN;
const byPassword = sentTo("/Users/AuthenticateByName");

const signedInAtLaunch = () => {
  storage.set("serverUrl", SERVER);
  storage.set("token", TOKEN);
  storage.set("user", JSON.stringify(USER));
};

const renderProvider = async () => {
  const handle: { current?: ReturnType<typeof useJellyfin> } = {};
  const Probe = () => {
    handle.current = useJellyfin();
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
  const rendered = await render(<Probe />, { wrapper: Wrapper });
  const provider = () => {
    if (!handle.current) throw new Error("provider not mounted");
    return handle.current;
  };
  return {
    rerender: () => rendered.rerender(<Probe />),
    logout: () => provider().logout(),
    loginWithSavedCredential: (serverUrl: string, userId: string) =>
      provider().loginWithSavedCredential(serverUrl, userId),
    switchServerUrl: (url: string) => provider().switchServerUrl(url),
    loginWithPassword: (
      serverUrl: string,
      username: string,
      password: string,
    ) => provider().loginWithPassword(serverUrl, username, password),
    // Picked apart from the sign-in, as on the login screen: an act opened
    // while another one runs breaks every test after this one.
    selectServer: (address: string) =>
      act(() => provider().setServer({ address })),
    signIn: (username: string, password: string) =>
      provider().login(username, password),
    saveCurrentAccount: () => provider().saveCurrentAccount(),
    initiateQuickConnect: () => provider().initiateQuickConnect(),
    stopQuickConnectPolling: () => provider().stopQuickConnectPolling(),
    removeSavedCredential: (serverUrl: string, userId: string) =>
      provider().removeSavedCredential(serverUrl, userId),
    removeSavedServer: (serverUrl: string) =>
      provider().removeSavedServer(serverUrl),
  };
};

type Provider = Awaited<ReturnType<typeof renderProvider>>;

// Bounded: a call that waits where it should not fails its own test here,
// instead of holding an act open that breaks every test after it.
async function within<T>(promise: Promise<T>, failure: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(failure)), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const signOut = (logout: () => Promise<void>) =>
  act(() => within(logout(), "the sign-out waited for the server"));

// A reply held until the test answers it, made before its request. Answered
// after every test as well, failed or not: one left held stalls every later
// request to its address.
const releases: Array<() => void> = [];
function held<T>(reply: T) {
  const { promise: answered, resolve } = Promise.withResolvers<T>();
  const answer = () => resolve(reply);
  releases.push(answer);
  return { answer, answered };
}

const saveAccount = (
  overrides: Partial<Parameters<typeof saveAccountCredential>[0]> = {},
) =>
  saveAccountCredential({
    serverUrl: SERVER,
    serverName: "",
    token: TOKEN,
    userId: USER.Id,
    username: USER.Name,
    savedAt: Date.now(),
    securityType: "none",
    ...overrides,
  });

/** The account of a server saved under the prefix, then moved to its root. */
const saveAccountOfMovedServer = async () => {
  await saveAccount({ serverUrl: LEGACY_SERVER });
  await renameSavedServer(LEGACY_SERVER, SERVER);
};

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  clearSecureStore();
  store.set(apiAtom, null);
  store.set(userAtom, null);
  store.set(tvLaunchReadyAtom, false);
  server = new MockAdapter(axios);
  // The launch check of the restored session.
  server.onGet(`${SERVER}/Users/Me`).reply(200, USER);
  server.onDelete(new RegExp(`${PUSH_DEVICE_PATH}/`)).reply(204);
  server.onPost(`${SERVER}/Sessions/Logout`).reply(204);
});

afterEach(async () => {
  try {
    await act(async () => {
      for (const release of releases.splice(0)) release();
      // So the next test holds only its own ends.
      await within(
        Promise.all(
          [SERVER, LOCAL_SERVER, LEGACY_SERVER].map(sessionEndsSettled),
        ),
        "an end was still on its way after the test",
      );
    });
  } finally {
    jest.restoreAllMocks();
    server.restore();
  }
});

describe("JellyfinProvider sign-out", () => {
  // A saved account signs in again with its token, the only one kept.
  it.each([
    ["no account was saved", async () => {}],
    [
      "its account was saved with an older token",
      () => saveAccount({ token: OTHER_TOKEN }),
    ],
    // Signing in to it again asks for the password and gets a new token, so
    // the one it was saved with would only stay valid for nothing.
    [
      "its account was saved with a password",
      () => saveAccount({ securityType: "password" }),
    ],
  ])(
    "ends the session on the server when %s, so the token stops working",
    async (_case, save) => {
      signedInAtLaunch();
      await save();
      const { logout } = await renderProvider();

      await signOut(logout);

      await waitFor(() => expect(sessionEnds()).toHaveLength(1));
      expect(tokenOf(sessionEnds()[0])).toBe(TOKEN);
    },
  );

  it("waits for the push registration to go, as its delete is sent with the token", async () => {
    signedInAtLaunch();
    const pushDelete = held<[number]>([204]);
    server
      .onDelete(new RegExp(`${PUSH_DEVICE_PATH}/`))
      .reply(() => pushDelete.answered);
    const { logout } = await renderProvider();

    await signOut(logout);

    await waitFor(() => expect(server.history.delete).toHaveLength(1));
    expect(sessionEnds()).toHaveLength(0);
    pushDelete.answer();
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
  });

  it("signs out at once while the server does not answer, and gives up on it", async () => {
    signedInAtLaunch();
    // The mock adapter does not enforce the timeout: the reply gives up as
    // axios would once it runs out.
    let giveUp = () => {};
    releases.push(() => giveUp());
    server.onPost(`${SERVER}/Sessions/Logout`).reply(
      () =>
        new Promise((_resolve, reject) => {
          giveUp = () =>
            reject(new AxiosError("timeout exceeded", "ECONNABORTED"));
        }),
    );
    const { logout } = await renderProvider();

    await signOut(logout);

    expect(storage.getString("token")).toBeUndefined();
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(sessionEnds()[0].timeout).toBe(SIGN_OUT_SESSION_END_TIMEOUT_MS);
    let settled = false;
    void sessionEndsSettled(SERVER).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    giveUp();
    await act(() => sessionEndsSettled(SERVER));
    expect(jest.mocked(writeErrorLog)).toHaveBeenCalledWith(
      "Failed to end the session on the server: ECONNABORTED",
    );
  });

  it("signs out cleanly when the server is unreachable", async () => {
    signedInAtLaunch();
    server.onPost(`${SERVER}/Sessions/Logout`).networkError();
    const { logout } = await renderProvider();

    await expect(signOut(logout)).resolves.toBeUndefined();

    expect(storage.getString("token")).toBeUndefined();
    await waitFor(() =>
      expect(jest.mocked(writeErrorLog)).toHaveBeenCalledWith(
        expect.stringContaining("Failed to end the session on the server"),
      ),
    );
    // An axios error carries the request, and the request carries the token.
    expect(JSON.stringify(jest.mocked(writeErrorLog).mock.calls)).not.toContain(
      TOKEN,
    );
  });

  // An admin who removed the device, or the server itself on a new sign-in of
  // the same user, already ended it: nothing failed.
  it("takes a token the server already revoked as a session already ended", async () => {
    signedInAtLaunch();
    server.onPost(`${SERVER}/Sessions/Logout`).reply(401);
    const { logout } = await renderProvider();

    await expect(signOut(logout)).resolves.toBeUndefined();

    expect(storage.getString("token")).toBeUndefined();
    await waitFor(() =>
      expect(jest.mocked(writeInfoLog)).toHaveBeenCalledWith(
        expect.stringContaining("already ended"),
      ),
    );
    expect(jest.mocked(writeErrorLog)).not.toHaveBeenCalledWith(
      expect.stringContaining("Failed to end the session on the server"),
    );
  });

  // It signs in again with it. At home the session runs on the local address,
  // while the account was saved under the address the user signed in on.
  it.each([
    ["on the address it was saved under", SERVER],
    ["on the local address", LOCAL_SERVER],
  ])(
    "keeps the token of a saved account while the session runs %s",
    async (_case, address) => {
      signedInAtLaunch();
      await saveAccount();
      const { logout, switchServerUrl } = await renderProvider();
      if (address !== SERVER) await act(async () => switchServerUrl(address));

      await signOut(logout);

      // The push registration goes either way; the token stays with the account.
      await waitFor(() => expect(server.history.delete).toHaveLength(1));
      expect(server.history.delete[0].url).toMatch(
        new RegExp(`^${address}${PUSH_DEVICE_PATH}/`),
      );
      await act(() => sessionEndsSettled(address));
      expect(sessionEnds()).toHaveLength(0);
    },
  );

  it("ends a session it signed out of on the local address there", async () => {
    signedInAtLaunch();
    server.onPost(`${LOCAL_SERVER}/Sessions/Logout`).reply(204);
    const { logout, switchServerUrl } = await renderProvider();
    await act(async () => switchServerUrl(LOCAL_SERVER));

    await signOut(logout);

    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(sessionEnds()[0].url).toBe(`${LOCAL_SERVER}/Sessions/Logout`);
  });

  // The server ends every session of the device when it ends one, so an end
  // still on its way would also end the session of the next sign-in. Signed
  // in at launch on `savedOn`, at home on its local address, and signed out
  // with that end held; the next sign-in opens the session of OTHER_USER.
  const holdingTheEnd = async ({
    savedOn = SERVER,
    atHome = false,
    signOutFirst = true,
  } = {}) => {
    signedInAtLaunch();
    storage.set("serverUrl", savedOn);
    await saveAccount({
      token: OTHER_TOKEN,
      userId: OTHER_USER.Id,
      username: OTHER_USER.Name,
    });
    for (const address of [SERVER, LEGACY_SERVER, OTHER_SERVER]) {
      server
        .onGet(`${address}/Users/Me`)
        .reply((config) => [
          200,
          tokenOf(config) === OTHER_TOKEN ? OTHER_USER : USER,
        ]);
      server
        .onPost(`${address}/Users/AuthenticateByName`)
        .reply(200, { AccessToken: OTHER_TOKEN, User: OTHER_USER });
    }
    const endedOn = atHome ? LOCAL_SERVER : savedOn;
    if (atHome) {
      addServerToList(SERVER);
      updateServerLocalConfig(SERVER, {
        localUrl: LOCAL_SERVER,
        homeWifiSSIDs: [],
        enabled: true,
      });
    }
    const end = held<[number]>([204]);
    server.onPost(`${endedOn}/Sessions/Logout`).reply(() => end.answered);
    const provider = await renderProvider();
    if (atHome) await act(async () => provider.switchServerUrl(LOCAL_SERVER));
    if (signOutFirst) {
      await signOut(provider.logout);
      await waitFor(() => expect(sessionEnds()).toHaveLength(1));
      expect(sessionEnds()[0].url).toBe(`${endedOn}/Sessions/Logout`);
    }
    const waitsAt = jest.spyOn(endSession, "sessionEndsSettled");

    // Seen waiting at `at` first, so a slow step before the wait cannot pass
    // for it; nothing opens until the end is answered.
    const signInWaits = async (
      signedIn: Promise<unknown>,
      at: string,
      opens: (request: Sent) => boolean,
      whileHeld = () => {},
    ) => {
      // Observed at once: a sign-in failing early fails here, not the run.
      signedIn.catch(() => {});
      await waitFor(() => expect(waitsAt).toHaveBeenCalledWith(at));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(requests(opens)).toHaveLength(0);
      whileHeld();

      end.answer();
      await act(() =>
        within(signedIn, "the sign-in did not go on once the end settled"),
      );
      expect(requests(opens).length).toBeGreaterThan(0);
    };
    return { provider, answerEnd: end.answer, waitsAt, signInWaits };
  };

  it.each([
    [
      "a saved account",
      (p: Provider) => p.loginWithSavedCredential(SERVER, OTHER_USER.Id),
      withSavedToken,
    ],
    [
      "a password asked from the account list",
      (p: Provider) => p.loginWithPassword(SERVER, OTHER_USER.Name, "secret"),
      byPassword,
    ],
    [
      "the sign-in form",
      (p: Provider) => p.signIn(OTHER_USER.Name, "secret"),
      byPassword,
    ],
  ])(
    "lets a sign-in to %s wait for the session end still on its way",
    async (_case, signIn, opens) => {
      const { provider, signInWaits } = await holdingTheEnd();
      await provider.selectServer(SERVER);

      await signInWaits(signIn(provider), SERVER, opens);
      expect(storage.getString("token")).toBe(OTHER_TOKEN);
    },
  );

  it("lets a sign-in wait for an end on the local address of its server", async () => {
    const { provider, signInWaits } = await holdingTheEnd({ atHome: true });
    await provider.selectServer(SERVER);

    await signInWaits(
      provider.signIn(OTHER_USER.Name, "secret"),
      SERVER,
      byPassword,
    );
    expect(requests(byPassword)).toHaveLength(1);
  });

  it("lets Quick Connect wait for the session end still on its way", async () => {
    const { provider, signInWaits } = await holdingTheEnd();
    server
      .onPost(`${SERVER}/QuickConnect/Initiate`)
      .reply(200, { Code: "123456", Secret: "secret" });
    releases.push(() => provider.stopQuickConnectPolling());
    await provider.selectServer(SERVER);

    await signInWaits(
      provider.initiateQuickConnect(),
      SERVER,
      sentTo("/QuickConnect/Initiate"),
    );
    expect(requests(sentTo("/QuickConnect/Initiate"))).toHaveLength(1);
  });

  // A server only ends the sessions it holds itself.
  it("lets a sign-in to another server go while this one's end is on its way", async () => {
    const { provider } = await holdingTheEnd();
    await provider.selectServer(OTHER_SERVER);

    await act(() =>
      within(
        provider.signIn(OTHER_USER.Name, "secret"),
        "the sign-in waited for another server's end",
      ),
    );
    expect(requests(byPassword).map((request) => request.url)).toEqual([
      `${OTHER_SERVER}/Users/AuthenticateByName`,
    ]);
    expect(storage.getString("token")).toBe(OTHER_TOKEN);
  });

  // The user can pick another server while a sign-in from the form is on its
  // way. Signed in anyway, its token would be saved beside that other
  // server's address.
  const leaveTheServerWhile = async (
    provider: Provider,
    reached: () => void,
    release: () => void,
  ) => {
    await provider.selectServer(SERVER);
    const outcome = provider.signIn(OTHER_USER.Name, "secret").then(
      () => "signed in",
      () => "dropped",
    );
    await waitFor(reached);
    await provider.selectServer(OTHER_SERVER);

    release();
    expect(await act(() => within(outcome, "the sign-in did not settle"))).toBe(
      "dropped",
    );
    expect(storage.getString("token")).toBeUndefined();
    expect(storage.getString("serverUrl")).toBe(OTHER_SERVER);
  };

  it("drops a sign-in from the form once the user picked another server", async () => {
    const { provider, answerEnd, waitsAt } = await holdingTheEnd();

    await leaveTheServerWhile(
      provider,
      () => expect(waitsAt).toHaveBeenCalledWith(SERVER),
      answerEnd,
    );
    expect(requests(byPassword)).toHaveLength(0);
  });

  // Or while the server checks the password: the session it then opens is
  // held by no one, so it is ended there.
  it("drops a sign-in from the form whose server the user left during the password check", async () => {
    const { provider, answerEnd } = await holdingTheEnd();
    answerEnd();
    await act(() => sessionEndsSettled(SERVER));
    // A new token: the one saved for the account would be kept.
    const newToken = "00112233445566778899aabbccddeeff";
    const authentication = held<[number, unknown]>([
      200,
      { AccessToken: newToken, User: OTHER_USER },
    ]);
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(() => authentication.answered);

    await leaveTheServerWhile(
      provider,
      () => expect(requests(byPassword)).toHaveLength(1),
      authentication.answer,
    );
    await waitFor(() => expect(sessionEnds()).toHaveLength(2));
    expect(sessionEnds()[1].url).toBe(`${SERVER}/Sessions/Logout`);
    expect(tokenOf(sessionEnds()[1])).toBe(newToken);
  });

  // Moving a saved server off a legacy prefix changes its address between the
  // sign-out and the next sign-in.
  describe.each([
    [
      "a saved account",
      (p: Provider) => p.loginWithSavedCredential(LEGACY_SERVER, OTHER_USER.Id),
      withSavedToken,
    ],
    [
      "a password asked from the account list",
      (p: Provider) =>
        p.loginWithPassword(LEGACY_SERVER, OTHER_USER.Name, "secret"),
      byPassword,
    ],
  ])("lets a sign-in by %s, moving the server,", (_case, signIn, opens) => {
    const moves = () =>
      jest.spyOn(legacyServerAddress, "migrateLegacyServerAddress");

    // A sign-out while the move is on its way files its end under the
    // address as saved, which the address moved to does not reach.
    it("wait for an end filed during the move", async () => {
      const { provider, signInWaits } = await holdingTheEnd({
        savedOn: LEGACY_SERVER,
        signOutFirst: false,
      });
      const move = held(SERVER);
      const migrated = moves().mockReturnValue(move.answered);
      const signedIn = signIn(provider);
      await waitFor(() => expect(migrated).toHaveBeenCalled());
      await signOut(provider.logout);
      await waitFor(() => expect(sessionEnds()).toHaveLength(1));
      expect(sessionEnds()[0].url).toBe(`${LEGACY_SERVER}/Sessions/Logout`);

      move.answer();
      await signInWaits(signedIn, SERVER, opens);
    });

    it("wait for an end on the address it was saved on, before moving it", async () => {
      const { provider, signInWaits } = await holdingTheEnd({
        savedOn: LEGACY_SERVER,
      });
      const migrated = moves().mockResolvedValue(SERVER);

      // Moving takes the custom headers the end goes out with to the new
      // address: a gateway would turn the end away without them.
      await signInWaits(signIn(provider), LEGACY_SERVER, opens, () =>
        expect(migrated).not.toHaveBeenCalled(),
      );
      expect(migrated).toHaveBeenCalled();
    });

    it("wait for an end on the address it moves to", async () => {
      const { provider, signInWaits } = await holdingTheEnd();
      const migrated = moves().mockResolvedValue(SERVER);

      await signInWaits(signIn(provider), SERVER, opens);
      expect(migrated).toHaveBeenCalled();
    });
  });
});

// Switching account on the TV, from the settings: the session signed in now
// gives way to another account saved on the same server.
// The end of a session, held until the test answers it.
const holdTheEnd = () => {
  const end = held<[number]>([204]);
  server.onPost(`${SERVER}/Sessions/Logout`).reply(() => end.answered);
  return end;
};

describe("JellyfinProvider account switch", () => {
  const signedInWithAnotherAccountSaved = async () => {
    signedInAtLaunch();
    await saveAccount({
      token: OTHER_TOKEN,
      userId: OTHER_USER.Id,
      username: OTHER_USER.Name,
    });
    server
      .onGet(`${SERVER}/Users/Me`)
      .reply((config) => [
        200,
        tokenOf(config) === OTHER_TOKEN ? OTHER_USER : USER,
      ]);
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: OTHER_TOKEN, User: OTHER_USER });
    const provider = await renderProvider();
    await waitFor(() => expect(store.get(apiAtom)?.accessToken).toBe(TOKEN));
    return provider;
  };

  it.each([
    [
      "a saved account",
      (p: Provider) => p.loginWithSavedCredential(SERVER, OTHER_USER.Id),
    ],
    [
      "an account that asks for its password",
      (p: Provider) => p.loginWithPassword(SERVER, OTHER_USER.Name, "secret"),
    ],
  ])(
    "ends the session it leaves for %s, so its token stops working",
    async (_case, switchAccount) => {
      const provider = await signedInWithAnotherAccountSaved();

      await act(() => switchAccount(provider));

      expect(storage.getString("token")).toBe(OTHER_TOKEN);
      await waitFor(() => expect(sessionEnds()).toHaveLength(1));
      expect(tokenOf(sessionEnds()[0])).toBe(TOKEN);
    },
  );

  // The server ends every session of the device when it ends one, the next
  // account's included if it were live already.
  it("puts the next account live only once the session it leaves has ended", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    const end = holdTheEnd();

    const switched = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(storage.getString("token")).toBe(TOKEN);

    end.answer();
    await act(() => switched);
    expect(storage.getString("token")).toBe(OTHER_TOKEN);
  });

  // The TV settings leave the sign-out open while the switch waits for that
  // end: the next account must not come in behind the sign-out.
  it.each([
    [
      "a saved account",
      (p: Provider) => p.loginWithSavedCredential(SERVER, OTHER_USER.Id),
      [TOKEN, TOKEN],
    ],
    [
      "an account that asks for its password",
      (p: Provider) => p.loginWithPassword(SERVER, OTHER_USER.Name, "secret"),
      // The token the password just got goes unused, so it is ended as well.
      [TOKEN, TOKEN, FRESH_TOKEN],
    ],
  ])(
    "stays signed out when the user signs out while switching to %s",
    async (_case, switchAccount, ended) => {
      const provider = await signedInWithAnotherAccountSaved();
      server
        .onPost(`${SERVER}/Users/AuthenticateByName`)
        .reply(200, { AccessToken: FRESH_TOKEN, User: OTHER_USER });
      const end = holdTheEnd();

      const switched = switchAccount(provider);
      await waitFor(() => expect(sessionEnds()).toHaveLength(1));
      await signOut(provider.logout);
      end.answer();
      await act(() => switched);
      await act(() => sessionEndsSettled(SERVER));

      expect(storage.getString("token")).toBeUndefined();
      expect(store.get(apiAtom)).toBeNull();
      expect(sessionEnds().map(tokenOf)).toEqual(ended);
    },
  );

  // Nothing shows the wait on the TV, so the user can open the switch again
  // and pick another account while the first one's token is being checked.
  it.each<[string, [number, unknown?], number, string]>([
    ["the account picked last", [200, THIRD_USER], 2, THIRD_TOKEN],
    // Refused, the later pick never goes in: the first one does, rather than
    // the session both of them left.
    [
      "the first account when the one picked last is refused",
      [401],
      1,
      OTHER_TOKEN,
    ],
  ])(
    "puts %s live when it was picked during the first switch",
    async (_case, thirdReply, ends, live) => {
      const provider = await signedInWithAnotherAccountSaved();
      await saveAccount({
        token: THIRD_TOKEN,
        userId: THIRD_USER.Id,
        username: THIRD_USER.Name,
      });
      const users = new Map([
        [TOKEN, USER],
        [OTHER_TOKEN, OTHER_USER],
      ]);
      const checks = held(null);
      server.onGet(`${SERVER}/Users/Me`).reply(async (config) => {
        await checks.answered;
        const token = tokenOf(config) ?? "";
        return token === THIRD_TOKEN ? thirdReply : [200, users.get(token)];
      });
      const end = holdTheEnd();
      const checked = (request: Sent) =>
        sentTo("/Users/Me")(request) && tokenOf(request) !== TOKEN;

      const first = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
      const second = provider
        .loginWithSavedCredential(SERVER, THIRD_USER.Id)
        .catch(() => {});
      await waitFor(() => expect(requests(checked)).toHaveLength(2));
      checks.answer();
      await waitFor(() => expect(sessionEnds()).toHaveLength(ends));
      end.answer();
      await act(() => Promise.all([first, second]));

      expect(storage.getString("token")).toBe(live);
    },
  );

  // The first pick can come back first from the wait and go in, the later
  // one then replaces it: the token a password just got must end as well.
  it("ends the session of an account picked first that went in during the wait", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    await saveAccount({
      token: OTHER_TOKEN,
      userId: OTHER_USER.Id,
      username: OTHER_USER.Name,
      securityType: "password",
    });
    await saveAccount({
      token: THIRD_TOKEN,
      userId: THIRD_USER.Id,
      username: THIRD_USER.Name,
    });
    server
      .onGet(`${SERVER}/Users/Me`)
      .reply((config) => [
        200,
        tokenOf(config) === THIRD_TOKEN ? THIRD_USER : USER,
      ]);
    const password = held<[number, unknown]>([
      200,
      { AccessToken: FRESH_TOKEN, User: OTHER_USER },
    ]);
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(() => password.answered);
    // Each end of the session left answered on its own, so the first pick,
    // whose end is filed last, comes back from the wait first.
    const ends = [held<[number]>([204]), held<[number]>([204])];
    let filed = 0;
    server
      .onPost(`${SERVER}/Sessions/Logout`)
      .reply(() => (filed < ends.length ? ends[filed++].answered : [204]));

    const first = provider.loginWithPassword(SERVER, OTHER_USER.Name, "secret");
    await waitFor(() => expect(requests(byPassword)).toHaveLength(1));
    const second = provider.loginWithSavedCredential(SERVER, THIRD_USER.Id);
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    password.answer();
    await waitFor(() => expect(sessionEnds()).toHaveLength(2));
    ends[0].answer();
    await new Promise((resolve) => setTimeout(resolve, 10));
    ends[1].answer();
    await act(() => Promise.all([first, second]));
    await act(() => sessionEndsSettled(SERVER));

    expect(storage.getString("token")).toBe(THIRD_TOKEN);
    expect(sessionEnds().map(tokenOf)).toContain(FRESH_TOKEN);
  });

  // The later pick can be in before the first one's token is even checked:
  // the session the first one would leave is then the one the user wants.
  it("leaves alone the account picked after it when that one is already in", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    const check = held<[number, typeof OTHER_USER]>([200, OTHER_USER]);
    server
      .onGet(`${SERVER}/Users/Me`)
      .reply((config) =>
        tokenOf(config) === OTHER_TOKEN ? check.answered : [200, USER],
      );
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: THIRD_TOKEN, User: THIRD_USER });

    const first = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
    await waitFor(() => expect(requests(withSavedToken)).toHaveLength(1));
    await act(() =>
      provider.loginWithPassword(SERVER, THIRD_USER.Name, "secret"),
    );
    check.answer();
    await act(() => first);
    await act(() => sessionEndsSettled(SERVER));

    expect(storage.getString("token")).toBe(THIRD_TOKEN);
    expect(sessionEnds().map(tokenOf)).toEqual([TOKEN]);
  });

  // Once its end lands, the session left answers 401 to the requests it still
  // had out, which is not the session the user is in expiring.
  it("keeps the next account signed in when the session it left answers 401", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    const leftApi = store.get(apiAtom);
    if (!leftApi) throw new Error("no session at launch");
    const refusals: Array<() => void> = [];
    server.onGet(`${SERVER}/Items`).reply(() => {
      const refusal = held<[number]>([401]);
      refusals.push(refusal.answer);
      return refusal.answered;
    });
    const end = holdTheEnd();
    const users: Array<string | undefined> = [];
    const unsubscribe = store.sub(userAtom, () =>
      users.push(store.get(userAtom)?.Id),
    );

    // Out before the switch, answered while the end is on its way and after
    // the next account is in.
    const duringEnd = leftApi.axiosInstance
      .get(`${SERVER}/Items`)
      .catch(() => {});
    const afterSwitch = leftApi.axiosInstance
      .get(`${SERVER}/Items`)
      .catch(() => {});
    await waitFor(() => expect(refusals).toHaveLength(2));
    const switched = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    refusals[0]();
    await act(() => duringEnd);
    end.answer();
    await act(() => switched);
    refusals[1]();
    await act(() => afterSwitch);
    unsubscribe();

    expect(storage.getString("token")).toBe(OTHER_TOKEN);
    expect(store.get(userAtom)?.Id).toBe(OTHER_USER.Id);
    expect(users).not.toContain(undefined);
  });

  it("keeps the next account signed in when the session signed out of answers 401", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    const leftApi = store.get(apiAtom);
    if (!leftApi) throw new Error("no session at launch");
    const refusal = held<[number]>([401]);
    let sent = false;
    server.onGet(`${SERVER}/Items`).reply(() => {
      sent = true;
      return refusal.answered;
    });

    const late = leftApi.axiosInstance.get(`${SERVER}/Items`).catch(() => {});
    await waitFor(() => expect(sent).toBe(true));
    await signOut(provider.logout);
    await act(() => provider.loginWithSavedCredential(SERVER, OTHER_USER.Id));
    refusal.answer();
    await act(() => late);

    expect(storage.getString("token")).toBe(OTHER_TOKEN);
  });

  // The app moves the session to the local address when the network changes,
  // which rebuilds its api on the same token, the one the switch leaves.
  it("keeps the next account signed in when the address moved during the switch", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    const leftApi = store.get(apiAtom);
    if (!leftApi) throw new Error("no session at launch");
    const refusal = held<[number]>([401]);
    let sent = false;
    server.onGet(`${SERVER}/Items`).reply(() => {
      sent = true;
      return refusal.answered;
    });
    const end = holdTheEnd();

    const late = leftApi.axiosInstance.get(`${SERVER}/Items`).catch(() => {});
    await waitFor(() => expect(sent).toBe(true));
    const switched = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    await act(() => provider.switchServerUrl(LOCAL_SERVER));
    end.answer();
    await act(() => switched);
    refusal.answer();
    await act(() => late);

    expect(storage.getString("token")).toBe(OTHER_TOKEN);
    expect(store.get(userAtom)?.Id).toBe(OTHER_USER.Id);
  });

  // A library the user lost access to while its card was on screen, say.
  it("stays signed in when the server refuses a single request", async () => {
    signedInAtLaunch();
    await renderProvider();
    server
      .onGet(`${SERVER}/Items`)
      .reply(401, "ana is not permitted to access Library Films.", {
        "content-type": "application/json; charset=utf-8",
      });

    await act(async () => {
      await store
        .get(apiAtom)
        ?.axiosInstance.get(`${SERVER}/Items`)
        .catch(() => {});
    });

    expect(storage.getString("token")).toBe(TOKEN);
    expect(store.get(userAtom)?.Id).toBe(USER.Id);
  });

  // A saved account keeps its token through the switch, so coming back to it
  // puts that very token back in use, where a 401 is an expiry again.
  it("signs out of an account switched back to when its token is refused", async () => {
    await saveAccount();
    const provider = await signedInWithAnotherAccountSaved();
    await act(() => provider.loginWithSavedCredential(SERVER, OTHER_USER.Id));
    await act(() => provider.loginWithSavedCredential(SERVER, USER.Id));
    expect(storage.getString("token")).toBe(TOKEN);
    server.onGet(`${SERVER}/Items`).reply(401);

    await act(async () => {
      await store
        .get(apiAtom)
        ?.axiosInstance.get(`${SERVER}/Items`)
        .catch(() => {});
    });

    await waitFor(() => expect(storage.getString("token")).toBeUndefined());
  });

  // Saved by a build that took any character: it goes on no request now, and
  // the gateway that wants it refuses the app, not the token.
  const savedHeaderCannotBeSent = () =>
    storage.set(
      "previousServers",
      JSON.stringify(
        getPreviousServers().map((saved) => ({
          ...saved,
          customHeaders: [{ key: "X-Gateway", value: "clé", enabled: true }],
        })),
      ),
    );

  it.each([401, 403])(
    "keeps a saved account the gateway answers %i for a header not sent, and says so",
    async (status) => {
      const provider = await signedInWithAnotherAccountSaved();
      savedHeaderCannotBeSent();
      server.onGet(`${SERVER}/Users/Me`).reply(status);

      await act(() =>
        expect(
          provider.loginWithSavedCredential(SERVER, OTHER_USER.Id),
        ).rejects.toThrow("custom_headers.not_sent: X-Gateway"),
      );

      expect(await getAccountCredential(SERVER, OTHER_USER.Id)).toMatchObject({
        token: OTHER_TOKEN,
      });
    },
  );

  it("stays signed in when the gateway refuses the app for a header not sent", async () => {
    await saveAccount();
    await signedInWithAnotherAccountSaved();
    savedHeaderCannotBeSent();
    server.onGet(`${SERVER}/Items`).reply(401);

    await act(async () => {
      await store
        .get(apiAtom)
        ?.axiosInstance.get(`${SERVER}/Items`)
        .catch(() => {});
    });

    expect(storage.getString("token")).toBe(TOKEN);
  });

  it("signs out on a 401 again once that header is corrected", async () => {
    await signedInWithAnotherAccountSaved();
    savedHeaderCannotBeSent();
    const refusedRequest = () =>
      act(async () => {
        await store
          .get(apiAtom)
          ?.axiosInstance.get(`${SERVER}/Items`)
          .catch(() => {});
      });
    server.onGet(`${SERVER}/Items`).reply(401);
    await refusedRequest();
    expect(storage.getString("token")).toBe(TOKEN);

    updateServerCustomHeaders(SERVER, [
      { key: "X-Gateway", value: "cle", enabled: true },
    ]);
    await refusedRequest();

    await waitFor(() => expect(storage.getString("token")).toBeUndefined());
  });

  it.each([401, 403])(
    "names the header not sent when the gateway answers a password with %i",
    async (status) => {
      const provider = await signedInWithAnotherAccountSaved();
      savedHeaderCannotBeSent();
      server.onPost(`${SERVER}/Users/AuthenticateByName`).reply(status);

      await act(() =>
        expect(
          provider.loginWithPassword(SERVER, OTHER_USER.Name, "secret"),
        ).rejects.toThrow("custom_headers.not_sent: X-Gateway"),
      );
    },
  );

  it.each([401, 403])(
    "names the header not sent when the gateway answers the sign-in form with %i",
    async (status) => {
      const provider = await signedInWithAnotherAccountSaved();
      savedHeaderCannotBeSent();
      server.onPost(`${SERVER}/Users/AuthenticateByName`).reply(status);

      await act(() =>
        expect(provider.signIn(OTHER_USER.Name, "secret")).rejects.toThrow(
          "custom_headers.not_sent: X-Gateway",
        ),
      );
    },
  );

  it.each([401, 403])(
    "names the header not sent when the gateway answers Quick Connect with %i",
    async (status) => {
      const provider = await signedInWithAnotherAccountSaved();
      savedHeaderCannotBeSent();
      server.onPost(`${SERVER}/QuickConnect/Initiate`).reply(status);

      await act(() =>
        expect(provider.initiateQuickConnect()).rejects.toThrow(
          "custom_headers.not_sent: X-Gateway",
        ),
      );
    },
  );

  // The screens tell from this 401 that Quick Connect is turned off.
  it("leaves the server's own answer to Quick Connect when every header is sent", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    server.onPost(`${SERVER}/QuickConnect/Initiate`).reply(401);

    await act(() =>
      expect(provider.initiateQuickConnect()).rejects.toMatchObject({
        response: { status: 401 },
      }),
    );
  });

  it("does not blame a header for a wrong password when every one is sent", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    server.onPost(`${SERVER}/Users/AuthenticateByName`).reply(401);

    await act(() =>
      expect(
        provider.loginWithPassword(SERVER, OTHER_USER.Name, "wrong"),
      ).rejects.toThrow("Request failed with status code 401"),
    );
  });

  it("keeps the token of a saved account it switches away from", async () => {
    await saveAccount();
    const provider = await signedInWithAnotherAccountSaved();

    await act(() => provider.loginWithSavedCredential(SERVER, OTHER_USER.Id));
    await act(() => sessionEndsSettled(SERVER));

    expect(storage.getString("token")).toBe(OTHER_TOKEN);
    expect(sessionEnds()).toHaveLength(0);
  });

  it("leaves the session alone when the switch fails", async () => {
    const provider = await signedInWithAnotherAccountSaved();
    server
      .onGet(`${SERVER}/Users/Me`)
      .reply((config) =>
        tokenOf(config) === OTHER_TOKEN ? [401] : [200, USER],
      );

    await act(() =>
      expect(
        provider.loginWithSavedCredential(SERVER, OTHER_USER.Id),
      ).rejects.toThrow(),
    );
    await act(() => sessionEndsSettled(SERVER));

    expect(storage.getString("token")).toBe(TOKEN);
    expect(sessionEnds()).toHaveLength(0);
  });
});

// Removing a saved account or a whole server, from the login screen.
describe("JellyfinProvider saved account removal", () => {
  // The store outlives a test: the session the previous one left would pass
  // here for the one running now, which the removal keeps.
  beforeEach(() => {
    store.set(apiAtom, null);
    store.set(userAtom, null);
  });

  const saveOtherAccount = () =>
    saveAccount({
      token: OTHER_TOKEN,
      userId: OTHER_USER.Id,
      username: OTHER_USER.Name,
    });

  it("ends the session of a saved account the user removes", async () => {
    await saveAccount();
    // A device's keychain takes its time to let go, and until it has, the
    // account still signs in with the token, which the end then keeps.
    jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockImplementation(async (key) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        secureStoreValues.delete(key);
      });
    const provider = await renderProvider();

    await act(() => provider.removeSavedCredential(SERVER, USER.Id));

    expect(await getAccountCredential(SERVER, USER.Id)).toBeNull();
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(tokenOf(sessionEnds()[0])).toBe(TOKEN);
  });

  // Removing the server deletes its proxy headers, and a gateway in front of
  // it refuses a request without them.
  it("ends the session of every account of a server the user removes, through its gateway", async () => {
    await saveAccount();
    await saveOtherAccount();
    updateServerCustomHeaders(SERVER, [
      {
        key: "CF-Access-Client-Secret",
        value: "gateway-secret",
        enabled: true,
      },
    ]);
    const provider = await renderProvider();

    await act(() => provider.removeSavedServer(SERVER));

    expect(getPreviousServers()).toEqual([]);
    await waitFor(() => expect(sessionEnds()).toHaveLength(2));
    expect(sessionEnds().map(tokenOf).sort()).toEqual(
      [TOKEN, OTHER_TOKEN].sort(),
    );
    for (const end of sessionEnds()) {
      expect(
        (end.headers as Record<string, unknown>)?.["CF-Access-Client-Secret"],
      ).toBe("gateway-secret");
    }
  });

  // Its local address is only known from the list, and a title can have been asked for there.
  it("gives up the unfinished downloads of a server the user removes, and only those", async () => {
    await saveAccount();
    updateServerLocalConfig(SERVER, {
      localUrl: LOCAL_SERVER,
      homeWifiSSIDs: [],
      enabled: true,
    });
    given("queued");
    given("queued", { itemId: "at-home" });
    putRequest(request("at-home", { serverUrl: LOCAL_SERVER }));
    given("queued", { itemId: "elsewhere" });
    putRequest(request("elsewhere", { serverUrl: OTHER_SERVER }));
    given("done", { itemId: "finished" });
    const provider = await renderProvider();

    await act(() => provider.removeSavedServer(SERVER));

    expect(getPreviousServers()).toEqual([]);
    expect(listRecords().map(({ itemId }) => itemId)).toEqual([
      "elsewhere",
      "finished",
    ]);
  });

  it.each([
    [
      "an account",
      (p: Provider) => p.removeSavedCredential(SERVER, USER.Id),
      () => getPreviousServers()[0]?.accounts,
    ],
    [
      "a server",
      (p: Provider) => p.removeSavedServer(SERVER),
      () => getPreviousServers(),
    ],
  ])(
    "still removes %s whose token the keychain will not hand over",
    async (_case, remove, left) => {
      await saveAccount();
      jest
        .spyOn(SecureStore, "getItemAsync")
        .mockRejectedValueOnce(new Error("User interaction is not allowed"));
      const provider = await renderProvider();

      await act(() => remove(provider));

      expect(left()).toEqual([]);
    },
  );

  // Its Seerr password goes first. The other way round, a keychain refusing
  // that one left an account on the list with no token, its session ended.
  const isSeerrPassword = (key: string) => /seerr/i.test(key);
  const isToken = (key: string) => key === credentialKey(SERVER, USER.Id);
  it.each([
    ["Seerr password", isSeerrPassword, "none"],
    ["token", isToken, "none"],
    ["token, saved with a password", isToken, "password"],
  ] as const)(
    "keeps an account signing in when the keychain will not delete its %s",
    async (_what, refused, securityType) => {
      await saveAccount({ securityType });
      const remove = SecureStore.deleteItemAsync;
      jest
        .spyOn(SecureStore, "deleteItemAsync")
        .mockImplementation((key, options) =>
          refused(key)
            ? Promise.reject(new Error("User interaction is not allowed"))
            : remove(key, options),
        );
      const provider = await renderProvider();

      await act(() =>
        expect(provider.removeSavedCredential(SERVER, USER.Id)).rejects.toThrow(
          "User interaction is not allowed",
        ),
      );
      await act(() => sessionEndsSettled(SERVER));

      expect((await getAccountCredential(SERVER, USER.Id))?.token).toBe(TOKEN);
      expect(getPreviousServers()[0]?.accounts).toHaveLength(1);
      expect(sessionEnds()).toHaveLength(0);
    },
  );

  // Mutations wait for the network by default, and "Clear all" would sit there
  // with every server still listed.
  it("removes a server while the device is offline", async () => {
    await saveAccount();
    const provider = await renderProvider();
    onlineManager.setOnline(false);
    try {
      await act(() =>
        within(provider.removeSavedServer(SERVER), "waited for the network"),
      );
    } finally {
      onlineManager.setOnline(true);
    }

    expect(getPreviousServers()).toEqual([]);
  });

  // On TV the card of an account being removed ignores presses: it would stay
  // so until the network came back.
  it("removes a saved account while the device is offline", async () => {
    await saveAccount();
    const provider = await renderProvider();
    onlineManager.setOnline(false);
    try {
      await act(() =>
        within(
          provider.removeSavedCredential(SERVER, USER.Id),
          "waited for the network",
        ),
      );
    } finally {
      onlineManager.setOnline(true);
    }

    expect(await getAccountCredential(SERVER, USER.Id)).toBeNull();
    expect(getPreviousServers()[0]?.accounts).toEqual([]);
  });

  it("ends the sessions of a removed server whose other account the keychain will not hand over", async () => {
    await saveAccount();
    await saveOtherAccount();
    const unreadable = credentialKey(SERVER, OTHER_USER.Id);
    const read = SecureStore.getItemAsync;
    jest
      .spyOn(SecureStore, "getItemAsync")
      .mockImplementation((key, options) =>
        key === unreadable
          ? Promise.reject(new Error("User interaction is not allowed"))
          : read(key, options),
      );
    const provider = await renderProvider();

    await act(() => provider.removeSavedServer(SERVER));

    expect(getPreviousServers()).toEqual([]);
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(tokenOf(sessionEnds()[0])).toBe(TOKEN);
  });

  // A sign-out's end waits for the push row to go, and the server can be
  // removed meanwhile, its proxy headers with it.
  it("sends an end through the gateway of a server removed before it went", async () => {
    signedInAtLaunch();
    addServerToList(SERVER);
    updateServerCustomHeaders(SERVER, [
      {
        key: "CF-Access-Client-Secret",
        value: "gateway-secret",
        enabled: true,
      },
    ]);
    const pushRow = held<[number]>([204]);
    server
      .onDelete(new RegExp(`${PUSH_DEVICE_PATH}/`))
      .reply(() => pushRow.answered);
    const provider = await renderProvider();
    await waitFor(() => expect(store.get(apiAtom)?.accessToken).toBe(TOKEN));

    await signOut(provider.logout);
    await act(() => provider.removeSavedServer(SERVER));
    pushRow.answer();

    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(
      (sessionEnds()[0].headers as Record<string, unknown>)?.[
        "CF-Access-Client-Secret"
      ],
    ).toBe("gateway-secret");
  });

  // A keychain that will not hand a proxy header over, as one that can no
  // longer decrypt it: the end goes without it, the gesture still goes through.
  const withUnreadableGatewayHeader = () => {
    updateServerCustomHeaders(SERVER, [
      {
        key: "CF-Access-Client-Secret",
        value: "gateway-secret",
        enabled: true,
      },
    ]);
    const read = SecureStore.getItem;
    jest.spyOn(SecureStore, "getItem").mockImplementation((key, options) => {
      if (key.startsWith("header_value_")) {
        throw new Error("User interaction is not allowed");
      }
      return read(key, options);
    });
  };

  it("still removes a server whose proxy header the keychain will not read", async () => {
    await saveAccount();
    withUnreadableGatewayHeader();
    const provider = await renderProvider();

    await act(() => provider.removeSavedServer(SERVER));

    expect(getPreviousServers()).toEqual([]);
  });

  it("still signs out of a server whose proxy header the keychain will not read", async () => {
    signedInAtLaunch();
    addServerToList(SERVER);
    withUnreadableGatewayHeader();
    const provider = await renderProvider();
    await waitFor(() => expect(store.get(apiAtom)?.accessToken).toBe(TOKEN));

    await signOut(provider.logout);

    expect(storage.getString("token")).toBeUndefined();
    expect(store.get(apiAtom)?.accessToken).toBeUndefined();
  });

  it("lets a saved account wait for the end of one removed while its token was checked", async () => {
    await saveAccount();
    await saveOtherAccount();
    const check = held<[number, typeof OTHER_USER]>([200, OTHER_USER]);
    server.onGet(`${SERVER}/Users/Me`).reply(() => check.answered);
    const end = holdTheEnd();
    const provider = await renderProvider();

    const signedIn = provider.loginWithSavedCredential(SERVER, OTHER_USER.Id);
    await waitFor(() => expect(requests(withSavedToken)).toHaveLength(1));
    await act(() => provider.removeSavedCredential(SERVER, USER.Id));
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    check.answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(storage.getString("token")).toBeUndefined();

    end.answer();
    await act(() => signedIn);
    expect(storage.getString("token")).toBe(OTHER_TOKEN);
  });

  it("keeps the token the current session runs on", async () => {
    signedInAtLaunch();
    await saveAccount();
    const provider = await renderProvider();
    await waitFor(() => expect(store.get(apiAtom)?.accessToken).toBe(TOKEN));

    await act(() => provider.removeSavedCredential(SERVER, USER.Id));
    await act(() => sessionEndsSettled(SERVER));

    expect(sessionEnds()).toHaveLength(0);
    expect(storage.getString("token")).toBe(TOKEN);
  });

  // A forgotten PIN removes the account and opens the sign-in form at once:
  // the server would end the new session along with the old one.
  it("lets a sign-in wait for the end of an account just removed", async () => {
    await saveAccount();
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: OTHER_TOKEN, User: USER });
    const end = holdTheEnd();
    const provider = await renderProvider();
    await act(() => provider.removeSavedCredential(SERVER, USER.Id));
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));

    await provider.selectServer(SERVER);
    const signedIn = provider.signIn(USER.Name, "secret");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests(byPassword)).toHaveLength(0);

    end.answer();
    await act(async () => {
      await signedIn;
    });
    expect(requests(byPassword)).toHaveLength(1);
  });

  // The TV sign-in page keeps the address it was opened with, and the server
  // can have moved off it since: the account and its session are at the root.
  it("lets a sign-in on the address a server left wait for that end too", async () => {
    await saveAccountOfMovedServer();
    server
      .onPost(`${LEGACY_SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
    const end = holdTheEnd();
    const provider = await renderProvider();
    await provider.selectServer(LEGACY_SERVER);
    await act(() => provider.removeSavedCredential(LEGACY_SERVER, USER.Id));
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));

    const signedIn = provider.signIn(USER.Name, "secret");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests(byPassword)).toHaveLength(0);

    end.answer();
    await act(() => signedIn);
    expect(requests(byPassword)).toHaveLength(1);
  });

  // Its local address can be the one it left: that wait then waited for itself,
  // and the sign-in for as long as an end may take.
  it("lets that sign-in go as soon as the end is over when the old address is the local one", async () => {
    await saveAccountOfMovedServer();
    updateServerLocalConfig(SERVER, {
      localUrl: LEGACY_SERVER,
      homeWifiSSIDs: [],
      enabled: true,
    });
    const provider = await renderProvider();
    await act(() => provider.removeSavedCredential(LEGACY_SERVER, USER.Id));
    await waitFor(() => expect(sessionEnds()).toHaveLength(1));

    await within(
      Promise.all([LEGACY_SERVER, SERVER].map(sessionEndsSettled)),
      "the sign-ins still wait once the end is over",
    );
  });

  // The same with a keychain that takes its time: let in while the removal is
  // still at it, the sign-in would have its new login removed with the old one.
  const holdTheRead = (wait: (key: string) => Promise<void>) => {
    const read = SecureStore.getItemAsync;
    jest
      .spyOn(SecureStore, "getItemAsync")
      .mockImplementation(async (key, options) => {
        const value = await read(key, options);
        await wait(key);
        return value;
      });
  };
  const holdTheDelete = (wait: (key: string) => Promise<void>) => {
    const remove = SecureStore.deleteItemAsync;
    jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockImplementation(async (key, options) => {
        await wait(key);
        await remove(key, options);
      });
  };
  it.each([
    ["reading the token", holdTheRead],
    ["deleting the token", holdTheDelete],
    [
      "deleting a token it would not hand over",
      (wait: (key: string) => Promise<void>) => {
        jest
          .spyOn(SecureStore, "getItemAsync")
          .mockRejectedValueOnce(new Error("User interaction is not allowed"));
        holdTheDelete(wait);
      },
    ],
  ])(
    "keeps the new login of a user who signs in while the keychain is still %s",
    async (_step, hold) => {
      await saveAccount();
      server
        .onPost(`${SERVER}/Users/AuthenticateByName`)
        .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
      const provider = await renderProvider();
      await provider.selectServer(SERVER);
      const keychain = held(undefined);
      const asked = jest.fn();
      hold(async (key) => {
        if (key !== credentialKey(SERVER, USER.Id)) return;
        if (asked.mock.calls.length > 0) return;
        asked();
        await keychain.answered;
      });

      const removed = provider.removeSavedCredential(SERVER, USER.Id);
      await waitFor(() => expect(asked).toHaveBeenCalled());
      const signedIn = provider.signIn(USER.Name, "secret");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(requests(byPassword)).toHaveLength(0);

      keychain.answer();
      await act(async () => {
        await Promise.all([removed, signedIn]);
      });
      await act(() => provider.saveCurrentAccount());
      expect((await getAccountCredential(SERVER, USER.Id))?.token).toBe(
        FRESH_TOKEN,
      );
      expect(getPreviousServers()[0]?.accounts).toHaveLength(1);
    },
  );

  // A sheet opened before the server moved removes at the root address, where
  // the user can sign in meanwhile.
  it("lets a sign-in at the root wait for a removal asked on the address the server left", async () => {
    await saveAccountOfMovedServer();
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
    const provider = await renderProvider();
    await provider.selectServer(SERVER);
    const keychain = held(undefined);
    holdTheDelete(() => keychain.answered);

    const removed = provider.removeSavedCredential(LEGACY_SERVER, USER.Id);
    const signedIn = provider.signIn(USER.Name, "secret");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const early = requests(byPassword).length;

    keychain.answer();
    await act(async () => {
      await Promise.all([removed, signedIn]);
    });
    expect(early).toBe(0);
    expect(requests(byPassword)).toHaveLength(1);
  });

  // A sign-in only ever waits for a removal still under way.
  it.each<[string, (provider: Provider) => Promise<void>]>([
    ["no account is being removed", async () => {}],
    [
      "the removal is over",
      (provider) => provider.removeSavedCredential(SERVER, USER.Id),
    ],
    [
      "the keychain refused the removal",
      async (provider) => {
        jest
          .spyOn(SecureStore, "deleteItemAsync")
          .mockRejectedValueOnce(new Error("User interaction is not allowed"));
        await expect(
          provider.removeSavedCredential(SERVER, USER.Id),
        ).rejects.toThrow("User interaction is not allowed");
      },
    ],
  ])("lets a sign-in go at once when %s", async (_case, before) => {
    await saveAccount();
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
    const provider = await renderProvider();
    await provider.selectServer(SERVER);
    await act(() => before(provider));
    await act(() => sessionEndsSettled(SERVER));

    // Timers stand still: whatever waits on one never goes on.
    jest.useFakeTimers();
    const signedIn = provider.signIn(USER.Name, "secret");
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    const sent = requests(byPassword).length;
    jest.useRealTimers();
    await act(() => signedIn);

    expect(sent).toBe(1);
  });

  // The keychain can never answer: the sign-in then goes on without it.
  it("does not hold a sign-in for good when the keychain never answers", async () => {
    await saveAccount();
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
    const provider = await renderProvider();
    await provider.selectServer(SERVER);
    // Let go after the test: what is asked of the keychain next waits in line.
    const stuck = held(undefined);
    jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockImplementation(() => stuck.answered);

    jest.useFakeTimers();
    try {
      void provider.removeSavedCredential(SERVER, USER.Id);
      const signedIn = provider.signIn(USER.Name, "secret");
      await act(() =>
        jest.advanceTimersByTimeAsync(ACCOUNT_REMOVAL_WAIT_MS - 1),
      );
      expect(requests(byPassword)).toHaveLength(0);

      await act(() => jest.advanceTimersByTimeAsync(1));
      expect(requests(byPassword)).toHaveLength(1);
      await act(() => signedIn);
    } finally {
      jest.useRealTimers();
    }
    expect(storage.getString("token")).toBe(FRESH_TOKEN);
  });

  // The time a removal spends behind another one is not its own.
  it("still holds a sign-in once a removal that waited its turn runs", async () => {
    await saveAccount();
    await saveOtherAccount();
    server
      .onPost(`${SERVER}/Users/AuthenticateByName`)
      .reply(200, { AccessToken: FRESH_TOKEN, User: USER });
    const provider = await renderProvider();
    await provider.selectServer(SERVER);
    const stuck = held(undefined);
    const keychain = held(undefined);
    holdTheDelete(async (key) => {
      if (key === credentialKey(SERVER, OTHER_USER.Id)) await stuck.answered;
      if (key === credentialKey(SERVER, USER.Id)) await keychain.answered;
    });

    jest.useFakeTimers();
    try {
      void provider.removeSavedCredential(SERVER, OTHER_USER.Id);
      const removed = provider.removeSavedCredential(SERVER, USER.Id);
      const signedIn = provider.signIn(USER.Name, "secret");
      await act(() =>
        jest.advanceTimersByTimeAsync(ACCOUNT_REMOVAL_WAIT_MS + 1),
      );
      const early = requests(byPassword).length;

      keychain.answer();
      await act(async () => {
        await Promise.all([removed, signedIn]);
      });
      expect(early).toBe(0);
      expect(requests(byPassword)).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("JellyfinProvider launch", () => {
  const mockSegments = (segments: string[]) => {
    jest
      .spyOn(expoRouter, "useSegments")
      .mockReturnValue(segments as ReturnType<typeof expoRouter.useSegments>);
  };

  const launchChecked = async () => {
    await waitFor(() =>
      expect(
        server.history.get.some((request) =>
          request.url?.endsWith("/Users/Me"),
        ),
      ).toBe(true),
    );
    // The answer is handled over a few promise turns.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  // A restored session used to be saved as an account at every launch, with
  // no protection, whether or not the user had asked for it at sign-in.
  it("does not save a restored session the user did not save", async () => {
    signedInAtLaunch();
    await renderProvider();

    await launchChecked();

    expect(await getAccountCredential(SERVER, USER.Id)).toBeNull();
    expect(getPreviousServers()).toEqual([]);
  });

  it("ends a restored session at sign-out, the user never having saved it", async () => {
    signedInAtLaunch();
    const { logout } = await renderProvider();
    await launchChecked();

    await signOut(logout);

    await waitFor(() => expect(sessionEnds()).toHaveLength(1));
    expect(tokenOf(sessionEnds()[0])).toBe(TOKEN);
  });

  it("still refreshes the picture of a saved account", async () => {
    signedInAtLaunch();
    await saveAccount({ primaryImageTag: "old-picture" });
    server
      .onGet(`${SERVER}/Users/Me`)
      .reply(200, { ...USER, PrimaryImageTag: "new-picture" });
    await renderProvider();

    await launchChecked();

    expect(getPreviousServers()[0]?.accounts).toEqual([
      expect.objectContaining({
        userId: USER.Id,
        primaryImageTag: "new-picture",
      }),
    ]);
  });

  describe("redirectForAuth", () => {
    it.each([
      [
        "signed out inside auth tabs -> login",
        null,
        ["(auth)", "(tabs)"],
        "/login",
      ],
      ["signed out already on login -> stay", null, ["login"], null],
      [
        "signed out on a TV login modal -> stay",
        null,
        ["tv-account-select-modal"],
        null,
      ],
      ["signed in on login -> home", USER, ["login"], "/(auth)/(tabs)/(home)/"],
      ["signed in on TopShelf launch route -> stay", USER, ["topshelf"], null],
      [
        "signed in already inside auth tabs -> stay",
        USER,
        ["(auth)", "(tabs)", "(home)"],
        null,
      ],
    ] as const)("%s", (_case, user, segments, expected) => {
      expect(redirectForAuth(user, segments)).toBe(expected);
    });
  });

  // Previously JellyfinProvider hid the splash in the same effect flush that
  // triggered router.replace("/login"), flashing the TV tab bar over an empty
  // Home before Login mounted.
  it("keeps the splash screen up while redirecting a signed-out launch to login", async () => {
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    mockSegments(["(auth)", "(tabs)"]);

    const { rerender } = await renderProvider();

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/login", undefined),
    );
    expect(hideSplash).not.toHaveBeenCalled();
    expect(store.get(tvLaunchReadyAtom)).toBe(false);

    mockSegments(["login"]);
    await act(async () => {
      rerender();
    });

    await waitFor(() => expect(hideSplash).toHaveBeenCalledTimes(1));
    expect(store.get(tvLaunchReadyAtom)).toBe(true);
  });

  it("releases the launch screen when a signed-out launch starts directly on login", async () => {
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    mockSegments(["login"]);

    await renderProvider();

    await waitFor(() => expect(hideSplash).toHaveBeenCalledTimes(1));
    expect(router.replace).not.toHaveBeenCalled();
    expect(store.get(tvLaunchReadyAtom)).toBe(true);
  });

  it("hides the splash screen once on a signed-in launch without redirecting", async () => {
    signedInAtLaunch();
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    mockSegments(["(auth)", "(tabs)", "(home)"]);

    const { rerender } = await renderProvider();

    await waitFor(() => expect(hideSplash).toHaveBeenCalledTimes(1));
    expect(router.replace).not.toHaveBeenCalled();

    mockSegments(["(auth)", "(tabs)", "(search)"]);
    await act(async () => {
      rerender();
    });

    expect(hideSplash).toHaveBeenCalledTimes(1);
    await launchChecked();
  });

  it("keeps the splash screen up while the signed-in tabs index redirects to Home", async () => {
    signedInAtLaunch();
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    mockSegments(["(auth)", "(tabs)"]);
    const { rerender } = await renderProvider();

    await launchChecked();
    expect(hideSplash).not.toHaveBeenCalled();
    expect(store.get(tvLaunchReadyAtom)).toBe(false);

    mockSegments(["(auth)", "(tabs)", "(home)"]);
    await act(() => rerender());

    expect(hideSplash).toHaveBeenCalledTimes(1);
    expect(store.get(tvLaunchReadyAtom)).toBe(true);
  });

  it("waits for initial route segments before hiding the splash screen", async () => {
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    mockSegments([]);

    const { rerender } = await renderProvider();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(hideSplash).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();

    mockSegments(["login"]);
    await act(async () => {
      rerender();
    });

    await waitFor(() => expect(hideSplash).toHaveBeenCalledTimes(1));
  });

  // If synchronous Jellyfin SDK creation throws, initializeJellyfin used to
  // return before its finally block so loaded stayed false and hideAsync never ran.
  it("still releases the splash screen when Jellyfin SDK initialization fails", async () => {
    const hideSplash = jest.mocked(SplashScreen.hideAsync);
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest
      .spyOn(jest.requireMock("@/utils/device"), "getOrSetDeviceId")
      .mockImplementation(() => {
        throw new Error("device id unavailable");
      });
    mockSegments(["login"]);

    await renderProvider();

    await waitFor(() => expect(hideSplash).toHaveBeenCalledTimes(1));
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { Provider } from "jotai";
import { toast } from "sonner-native";
import {
  SEERR_COOKIES_STORAGE_KEY,
  SEERR_USER_STORAGE_KEY,
} from "@/constants/Seerr";
import { seerrUserAtom, useSeerr } from "@/hooks/useSeerr";
import { userAtom } from "@/providers/JellyfinProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { Permission } from "@/utils/seerr/permissions";
import { store } from "@/utils/store";
import { SeerrAutoLogin } from "./SeerrAutoLogin";

// The settings, the Seerr client and the stored session stay real: what is
// asked of Seerr at launch, and what its answer changes, is the subject.
// The TV home screen tiles live in native modules.
jest.mock("@/utils/tvDiscovery/sync", () => ({
  clearTVDiscoverySafely: () => {},
}));

const SEERR = "https://seerr.example.com";
const BEFORE = Permission.REQUEST;
const AFTER = Permission.REQUEST | Permission.CREATE_ISSUES;
const ACCOUNT = { id: 7, displayName: "alice", permissions: BEFORE };
const ACCOUNT_URL = `${SEERR}/api/v1/user/7`;

let server: MockAdapter;
let seerr: ReturnType<typeof useSeerr>;

const askedForAccount = () =>
  server.history.get.filter(({ url }) => /\/user\/\d+$/.test(url ?? ""));

/** Seerr answers for the account when the test says so. */
const answersLate = () => {
  const { promise, resolve } = Promise.withResolvers<[number, unknown]>();
  server.onGet(ACCOUNT_URL).reply(() => promise);
  return () => resolve([200, { ...ACCOUNT, permissions: AFTER }]);
};

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

const Probe = () => {
  seerr = useSeerr();
  return null;
};

const launch = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  await render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <SeerrAutoLogin />
        <Probe />
      </QueryClientProvider>
    </Provider>,
  );
  await settle();
};

const signedInToSeerr = (cookies: string[] | undefined) => {
  storage.setAny(SEERR_USER_STORAGE_KEY, ACCOUNT);
  if (cookies) storage.setAny(SEERR_COOKIES_STORAGE_KEY, cookies);
  store.set(seerrUserAtom, ACCOUNT as never);
};

const kept = () => {
  expect(store.get(seerrUserAtom)).toBe(ACCOUNT);
  expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual(ACCOUNT);
  expect(storage.get(SEERR_COOKIES_STORAGE_KEY)).toEqual(["connect.sid=a"]);
};

beforeEach(() => {
  clearMmkv();
  storage.set("settings", JSON.stringify({ seerrServerUrl: SEERR }));
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
  store.set(userAtom, { Id: "user-1", Name: "alice" } as never);
  signedInToSeerr(["connect.sid=a"]);
  server = new MockAdapter(axios);
  server.onGet(/\/settings\/public$/).reply(200, {});
});

afterEach(async () => {
  await act(async () => {
    store.set(seerrUserAtom, undefined);
    store.set(userAtom, null);
  });
  server.restore();
});

// The rights were kept from the sign-in for good: an admin who gave the right
// to report issues saw no button appear until the user signed out of Seerr.
describe("the Seerr rights at launch", () => {
  test("follow what Seerr gave since the sign-in", async () => {
    server.onGet(ACCOUNT_URL).reply(200, { ...ACCOUNT, permissions: AFTER });

    await launch();

    await waitFor(() => expect(seerr.seerrUser?.permissions).toBe(AFTER));
    // Nor is the next launch back to the old ones.
    expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual({
      ...ACCOUNT,
      permissions: AFTER,
    });
  });

  // With the key, Seerr's "who am I" is the key's owner, an admin.
  test("are the user's own when an API key signs the requests", async () => {
    clearMmkv();
    storage.set(
      "settings",
      JSON.stringify({ seerrServerUrl: SEERR, seerrApiKey: "key" }),
    );
    signedInToSeerr(undefined);
    server.onGet(/\/auth\/me$/).reply(200, {
      id: 1,
      permissions: Permission.ADMIN,
    });
    server.onGet(ACCOUNT_URL).reply(200, { ...ACCOUNT, permissions: AFTER });

    await launch();

    await waitFor(() => expect(seerr.seerrUser?.permissions).toBe(AFTER));
    expect(seerr.seerrUser?.id).toBe(ACCOUNT.id);
    expect(askedForAccount()[0].headers?.["X-Api-Key"]).toBe("key");
  });

  test("are asked for once, though the image cache rebuilds the client", async () => {
    server.onGet(/\/settings\/public$/).reply(200, { cacheImages: true });
    server.onGet(ACCOUNT_URL).reply(200, ACCOUNT);

    await launch();

    await waitFor(() => expect(seerr.seerrApi?.cacheImages).toBe(true));
    await settle();
    expect(askedForAccount()).toHaveLength(1);
  });

  // The account is what the client is built on, and every page's queries with
  // it: a new copy of the same one would reload them all.
  test("leave the account as it is when they have not changed", async () => {
    server.onGet(ACCOUNT_URL).reply(200, { ...ACCOUNT, requestCount: 12 });

    await launch();

    expect(askedForAccount()).toHaveLength(1);
    kept();
  });

  test.each<[string, (account: string) => void]>([
    ["is out of reach", (url) => server.onGet(url).networkError()],
    ["times out", (url) => server.onGet(url).timeout()],
    ["answers 401", (url) => server.onGet(url).reply(401)],
    ["answers 403", (url) => server.onGet(url).reply(403)],
    ["answers 500", (url) => server.onGet(url).reply(500)],
    ["gives no rights", (url) => server.onGet(url).reply(200, { id: 7 })],
    [
      "gives rights it cannot read",
      (url) => server.onGet(url).reply(200, { ...ACCOUNT, permissions: null }),
    ],
    ["gives nothing", (url) => server.onGet(url).reply(200)],
    [
      "is a proxy's page",
      (url) => server.onGet(url).reply(200, "<html></html>"),
    ],
  ])("stay, session included, when Seerr %s", async (_what, answer) => {
    answer(ACCOUNT_URL);

    await launch();

    expect(askedForAccount()).toHaveLength(1);
    kept();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test("hold nothing up while Seerr is slow", async () => {
    const answer = answersLate();

    await launch();
    expect(seerr.seerrApi).toBeDefined();
    kept();

    answer();
    await waitFor(() => expect(seerr.seerrUser?.permissions).toBe(AFTER));
  });

  test("are dropped when they arrive after a sign-out, for the next account too", async () => {
    const answer = answersLate();
    await launch();
    expect(askedForAccount()).toHaveLength(1);
    const next = { id: 9, permissions: BEFORE };

    await act(async () => {
      await seerr.clearAllSeerrData();
      storage.setAny(SEERR_USER_STORAGE_KEY, next);
      store.set(seerrUserAtom, next as never);
    });
    answer();
    await settle();

    expect(store.get(seerrUserAtom)).toBe(next);
    expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual(next);
    expect(askedForAccount()).toHaveLength(1);
  });

  // An admin moves the plugin's Seerr: the account is still the old one's.
  test("are dropped when they arrive after a change of server", async () => {
    const answer = answersLate();
    await launch();
    expect(askedForAccount()).toHaveLength(1);

    await act(async () =>
      store.set(settingsAtom, {
        ...store.get(settingsAtom),
        seerrServerUrl: "https://other-seerr.example.com",
      }),
    );
    answer();
    await settle();

    kept();
  });

  // Kept without its cookies, the account would pass for signed in at the next
  // launch, and the automatic sign-in would leave it at that.
  test("bring back no session another refusal ended meanwhile", async () => {
    const answer = answersLate();
    server.onGet(/\/settings\/discover$/).reply(403);
    await launch();
    await act(async () => {
      await seerr.seerrApi?.discoverSettings().catch(() => {});
    });
    expect(storage.get(SEERR_USER_STORAGE_KEY)).toBeUndefined();

    answer();
    await settle();

    expect(storage.get(SEERR_USER_STORAGE_KEY)).toBeUndefined();
  });

  test("are dropped when the user signed in again meanwhile", async () => {
    const answer = answersLate();
    await launch();
    const next = { id: 9, permissions: BEFORE };

    await act(async () => store.set(seerrUserAtom, next as never));
    answer();
    await settle();

    expect(store.get(seerrUserAtom)).toBe(next);
  });

  // It comes with its rights.
  test.each([
    ["a signed-out launch", undefined],
    ["a launch whose session was lost", { ...ACCOUNT, id: 3 }],
  ])(
    "are not asked for after a sign-in that follows %s",
    async (_what, kept) => {
      storage.remove(SEERR_COOKIES_STORAGE_KEY);
      store.set(seerrUserAtom, kept as never);
      await launch();
      expect(seerr.seerrApi).toBeUndefined();

      await act(async () => signedInToSeerr(["connect.sid=a"]));
      await settle();

      expect(seerr.seerrApi).toBeDefined();
      expect(askedForAccount()).toEqual([]);
    },
  );
});

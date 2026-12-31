import { act, render, waitFor } from "@testing-library/react-native";
import { atom, Provider } from "jotai";
import { SeerrApi } from "@/hooks/useSeerr";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { pluginSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import {
  holdSeerrSignIn,
  seerrSignInsAtLoginAtom,
} from "@/utils/seerrSignInAtLogin";
import { store } from "@/utils/store";
import { SeerrAutoLogin } from "./SeerrAutoLogin";

const mockSignInWithQuickConnect = jest.fn();
const mockGetSeerrPassword = jest.fn();
const mockSeerr = { login: jest.fn() };
const mockSeerrUserAtom = atom<{ id: number } | undefined>(undefined);

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = require("jotai");
  return {
    apiAtom: atom(null),
    userAtom: atom(null),
  };
});
jest.mock("@/hooks/useSeerr", () => ({
  SeerrApi: jest.fn(() => mockSeerr),
  useSeerr: () => {
    const { useAtom } = require("jotai");
    const [seerrUser, setSeerrUser] = useAtom(mockSeerrUserAtom);
    return { seerrUser, setSeerrUser };
  },
}));
jest.mock("@/utils/customHeaders", () => ({
  getIntegrationHeaders: () => ({}),
}));
const mockHeldBackAtom = atom<string | null>(null);
jest.mock("@/hooks/useHeldBackHeaders", () => ({
  useHeldBackOrigin: () => require("jotai").useAtomValue(mockHeldBackAtom),
}));
jest.mock("@/utils/seerrPassword", () => ({
  deleteSeerrPassword: jest.fn(async () => {}),
  getSeerrPassword: (...args: unknown[]) => mockGetSeerrPassword(...args),
}));
jest.mock("@/utils/seerrQuickConnect", () => ({
  signInWithQuickConnect: (...args: unknown[]) =>
    mockSignInWithQuickConnect(...args),
}));

const renderAutoLogin = () =>
  render(
    <Provider store={store}>
      <SeerrAutoLogin />
    </Provider>,
  );

const switchTo = (Id: string) =>
  act(async () => {
    store.set(mockSeerrUserAtom, undefined);
    store.set(userAtom, { Id, Name: Id } as never);
  });

// A password sign-in brings the plugin's Seerr address with its refresh, which
// starts this component while that sign-in is still running Quick Connect for
// the same user. Both ran, and opened two Seerr sessions for one user.
describe("signing in to Seerr at launch", () => {
  beforeEach(() => {
    mockSignInWithQuickConnect.mockReset();
    mockSignInWithQuickConnect.mockResolvedValue(undefined);
    mockGetSeerrPassword.mockReset();
    mockGetSeerrPassword.mockResolvedValue(undefined);
    mockSeerr.login.mockReset();
    clearMmkv();
    storage.set("serverUrl", "https://jellyfin.test");
    store.set(settingsAtom, { autoLoginSeerr: true });
    store.set(pluginSettingsAtom, {
      seerrServerUrl: { locked: false, value: "https://seerr.test" },
    } as never);
    store.set(userAtom, { Id: "user", Name: "alex" } as never);
    store.set(apiAtom, {} as never);
  });

  afterEach(() => {
    store.set(seerrSignInsAtLoginAtom, new Map());
    store.set(mockSeerrUserAtom, undefined);
    store.set(userAtom, null);
    store.set(apiAtom, null);
  });

  test("runs at once when no sign-in is in progress", async () => {
    await renderAutoLogin();

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  // The session kept from the last launch turned out to have expired (#3022).
  test("signs in again once the session restored at launch has ended", async () => {
    store.set(mockSeerrUserAtom, { id: 7 });
    await renderAutoLogin();
    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();

    await act(async () => store.set(mockSeerrUserAtom, undefined));

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  test("stays signed out when the user turned the automatic sign-in off", async () => {
    store.set(settingsAtom, { autoLoginSeerr: false });

    await renderAutoLogin();

    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();
  });

  // At a cold start the session and the plugin's address are there from the
  // first render, and the stored settings only after it. The defaults standing
  // in for them turn the sign-in on, and signed in a user who had it off.
  test("stays signed out at a cold start when the stored settings turn it off", async () => {
    storage.set("settings", JSON.stringify({ autoLoginSeerr: false }));
    store.set(settingsAtom, null);

    await renderAutoLogin();

    expect(store.get(settingsAtom)).toMatchObject({ autoLoginSeerr: false });
    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();
  });

  // The slash tells the two apart: before the load the address is the plugin's
  // own text.
  test("signs in once at a cold start, with the stored settings", async () => {
    storage.set(
      "settings",
      JSON.stringify({
        autoLoginSeerr: true,
        seerrServerUrl: "https://seerr.test/",
      }),
    );
    store.set(settingsAtom, null);

    await renderAutoLogin();

    expect(
      jest.mocked(SeerrApi).mock.calls.map(([address]) => address),
    ).toEqual(["https://seerr.test/"]);
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  // The stored password was kept for the plugin's Seerr, and approving a Quick
  // Connect code opens a Jellyfin session for whoever asked for it.
  test("tries nothing on a Seerr of the user's own", async () => {
    mockGetSeerrPassword.mockResolvedValue("secret");
    store.set(settingsAtom, {
      autoLoginSeerr: true,
      seerrServerUrl: "https://own-seerr.test",
    });

    await renderAutoLogin();
    await act(async () => {});

    expect(SeerrApi).not.toHaveBeenCalled();
    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();
    expect(mockSeerr.login).not.toHaveBeenCalled();
  });

  // Not spent while that sign-in runs: one that could not open a session
  // leaves this its turn.
  test("waits while a password sign-in signs the same user in", async () => {
    const end = holdSeerrSignIn("user");
    await renderAutoLogin();
    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();

    await act(async () => end());

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  test("has nothing left to do once the held sign-in opened a session", async () => {
    const end = holdSeerrSignIn("user");
    await renderAutoLogin();

    await act(async () => {
      store.set(mockSeerrUserAtom, { id: 7 });
      end();
    });

    expect(mockSignInWithQuickConnect).not.toHaveBeenCalled();
  });

  test("is not held by another user's sign-in", async () => {
    const end = holdSeerrSignIn("someone-else");
    await renderAutoLogin();

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
    end();
  });

  test("signs in with the stored password when Quick Connect could not", async () => {
    mockGetSeerrPassword.mockResolvedValue("secret");
    mockSeerr.login.mockResolvedValue({ id: 8 });

    await renderAutoLogin();

    await waitFor(() =>
      expect(store.get(mockSeerrUserAtom)).toEqual({ id: 8 }),
    );
  });

  // Leaving cuts the sign-in on its way. The cut one may not have ended yet
  // when its account is back.
  test.each([
    ["has ended", true],
    ["is still ending", false],
  ])(
    "tries again for an account whose sign-in was cut and %s",
    async (_what, ended) => {
      const { promise, reject } = Promise.withResolvers<undefined>();
      mockSignInWithQuickConnect.mockReturnValueOnce(promise);
      await renderAutoLogin();
      await switchTo("next");
      if (ended) await act(async () => reject(new Error("canceled")));
      expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);

      mockSignInWithQuickConnect.mockResolvedValue({ id: 7 });
      await switchTo("user");

      await waitFor(() =>
        expect(store.get(mockSeerrUserAtom)).toEqual({ id: 7 }),
      );
      expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
      if (!ended) await act(async () => reject(new Error("canceled")));
      expect(store.get(mockSeerrUserAtom)).toEqual({ id: 7 });
    },
  );

  test("asks the Seerr the plugin moved to during the sign-in, and keeps nothing of the first", async () => {
    const { promise, resolve } = Promise.withResolvers<{ id: number }>();
    mockSignInWithQuickConnect.mockReturnValueOnce(promise);
    await renderAutoLogin();
    await act(async () =>
      store.set(pluginSettingsAtom, {
        seerrServerUrl: { locked: false, value: "https://moved.test" },
      } as never),
    );

    mockSignInWithQuickConnect.mockResolvedValue({ id: 12 });
    await act(async () => resolve({ id: 7 }));

    expect(store.get(mockSeerrUserAtom)).toEqual({ id: 12 });
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
  });

  test("asks a Seerr that took over once, even when it refuses", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    mockSignInWithQuickConnect.mockReturnValueOnce(promise);
    await renderAutoLogin();
    await act(async () =>
      store.set(pluginSettingsAtom, {
        seerrServerUrl: { locked: false, value: "https://moved.test" },
      } as never),
    );
    mockSignInWithQuickConnect.mockRejectedValue(new Error("refused"));
    await act(async () => resolve(undefined));
    await act(async () => {});

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["the next account", undefined, 1],
    ["its account, back since", "user", 2],
  ])(
    "leaves %s no extra try once a cut sign-in ends",
    async (_who, back, tries) => {
      const { promise, reject } = Promise.withResolvers<undefined>();
      mockSignInWithQuickConnect.mockReturnValueOnce(promise);
      mockSignInWithQuickConnect.mockRejectedValue(new Error("refused"));
      await renderAutoLogin();
      await switchTo("next");
      if (back) await switchTo(back);

      await act(async () => reject(new Error("canceled")));
      await act(async () => {});

      expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(tries);
    },
  );

  test("does not try again for an account whose sign-in failed", async () => {
    mockSignInWithQuickConnect.mockRejectedValue(new Error("refused"));
    await renderAutoLogin();

    await switchTo("next");
    await switchTo("user");

    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  test("tries once more when the headers held back from Seerr go at last", async () => {
    mockSignInWithQuickConnect.mockRejectedValue(new Error("refused"));
    store.set(mockHeldBackAtom, "https://seerr.test");
    await renderAutoLogin();
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);

    await act(async () => store.set(mockHeldBackAtom, null));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
    await act(async () => store.set(mockHeldBackAtom, "https://seerr.test"));
    await act(async () => store.set(mockHeldBackAtom, null));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
  });

  test("tries once more when they go while the sign-in without them still runs", async () => {
    const { promise, reject } = Promise.withResolvers<undefined>();
    mockSignInWithQuickConnect.mockReturnValueOnce(promise);
    store.set(mockHeldBackAtom, "https://seerr.test");
    await renderAutoLogin();
    await act(async () => store.set(mockHeldBackAtom, null));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);

    mockSignInWithQuickConnect.mockRejectedValue(new Error("refused"));
    await act(async () => reject(new Error("refused")));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
  });

  // The plugin moved Seerr under the session this one opened: it is refused
  // without the headers, and ends once they go.
  test("opens another session when the headers held back from its own go at last", async () => {
    mockSignInWithQuickConnect.mockResolvedValue({ id: 7 });
    await renderAutoLogin();
    expect(store.get(mockSeerrUserAtom)).toEqual({ id: 7 });

    const sendThem = () =>
      act(async () => {
        store.set(mockHeldBackAtom, null);
        store.set(mockSeerrUserAtom, undefined);
      });
    await act(async () => store.set(mockHeldBackAtom, "https://moved.test"));
    mockSignInWithQuickConnect.mockResolvedValue(undefined);
    await sendThem();
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);

    // Once for that agreement, whatever came of it.
    await act(async () => store.set(mockHeldBackAtom, "https://moved.test"));
    await sendThem();
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(2);
  });

  test("leaves signed out who signs out while its headers are held back", async () => {
    mockSignInWithQuickConnect.mockResolvedValue({ id: 7 });
    await renderAutoLogin();
    await act(async () => store.set(mockHeldBackAtom, "https://moved.test"));
    await act(async () => store.set(mockSeerrUserAtom, undefined));

    await act(async () => store.set(mockHeldBackAtom, null));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  test("leaves signed out who signs out after a session outlived its headers", async () => {
    mockSignInWithQuickConnect.mockResolvedValue({ id: 7 });
    await renderAutoLogin();
    await act(async () => store.set(mockHeldBackAtom, "https://moved.test"));
    await act(async () => store.set(mockHeldBackAtom, null));

    await act(async () => store.set(mockSeerrUserAtom, undefined));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
  });

  // A sign-out or an account switch clears the Seerr data, and a sign-in still
  // on its way would bring the previous account's session back for the next.
  test("drops the session of an account that left while its stored password signed it in", async () => {
    mockGetSeerrPassword.mockResolvedValue("secret");
    mockSeerr.login.mockImplementation(async () => {
      store.set(userAtom, { Id: "next", Name: "sam" } as never);
      return { id: 8 };
    });

    await renderAutoLogin();

    await waitFor(() => expect(store.get(userAtom)?.Id).toBe("next"));
    await act(async () => {});
    expect(store.get(mockSeerrUserAtom)).toBeUndefined();
  });

  test("drops Quick Connect's session for an account that left before it was handed over", async () => {
    mockSignInWithQuickConnect.mockImplementation(async () => {
      store.set(userAtom, { Id: "next", Name: "sam" } as never);
      return { id: 7 };
    });

    await renderAutoLogin();

    await waitFor(() => expect(store.get(userAtom)?.Id).toBe("next"));
    await act(async () => {});
    expect(store.get(mockSeerrUserAtom)).toBeUndefined();
  });
});

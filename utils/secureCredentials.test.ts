jest.mock("./log", () => ({ logAndCaptureError: jest.fn() }));

import * as SecureStore from "expo-secure-store";

import { ACCOUNT_REMOVAL_WAIT_MS } from "@/constants/Jellyfin";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  clearSecureStore,
  lockSecureStore,
  secureStoreValues,
} from "@/test-utils/secureStore";
import { storage } from "./mmkv";
import {
  addServerToList,
  credentialKey,
  getAccountCredential,
  getCredentialOrForgetAccount,
  getPreviousServers,
  getServerCustomHeaders,
  getServerLocalConfig,
  makeServerHeadersReadableWhileLocked,
  removeSavedAccount,
  removeServerFromList,
  renameSavedServer,
  type ServerCredential,
  saveAccountCredential,
  updateServerCustomHeaders,
  updateServerLocalConfig,
} from "./secureCredentials";
import { getSeerrPassword, saveSeerrPassword } from "./seerrPassword";

const SERVER = "https://jellyfin.example.com";

const credential = (userId: string): ServerCredential => ({
  serverUrl: SERVER,
  serverName: "Home",
  token: `token-${userId}`,
  userId,
  username: `user-${userId}`,
  savedAt: 1,
  securityType: "none",
});

const listedAccounts = () =>
  getPreviousServers()
    .find((server) => server.address === SERVER)
    ?.accounts?.map((account) => account.userId);

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
});

describe("getCredentialOrForgetAccount", () => {
  test("hands back the credential of a saved account", async () => {
    await saveAccountCredential(credential("a"));

    expect(await getCredentialOrForgetAccount(SERVER, "a")).toMatchObject({
      token: "token-a",
    });
    expect(listedAccounts()).toEqual(["a"]);
  });

  // REACT-NATIVE-2K: the account was on the list, its credential was not in
  // the keychain, and every attempt to pick it failed with "No saved
  // credential found" while the tile stayed where it was.
  test("forgets an account that is listed without a credential", async () => {
    await saveAccountCredential(credential("a"));
    await saveAccountCredential(credential("b"));
    secureStoreValues.delete(credentialKey(SERVER, "a"));

    expect(await getCredentialOrForgetAccount(SERVER, "a")).toBeNull();
    expect(listedAccounts()).toEqual(["b"]);
  });
});

describe("removeServerFromList", () => {
  // The list was read before the keychain answered and written back after it.
  test("leaves what was added or removed meanwhile", async () => {
    const OTHER = "https://other.example.com";
    const ADDED = "https://added.example.com";
    await saveAccountCredential(credential("ana"));
    await saveAccountCredential({ ...credential("ana"), serverUrl: OTHER });

    const removals = [
      removeServerFromList(SERVER),
      removeServerFromList(OTHER),
    ];
    addServerToList(ADDED);
    await Promise.all(removals);

    expect(getPreviousServers().map(({ address }) => address)).toEqual([ADDED]);
  });

  // As removing one account does: the Seerr password must not outlive the
  // credential it belongs to.
  test("forgets the password each account signs in to Seerr with", async () => {
    await saveAccountCredential(credential("a"));
    await saveAccountCredential(credential("b"));
    await saveSeerrPassword(SERVER, "a", "hunter2");
    await saveSeerrPassword(SERVER, "b", "hunter3");

    await removeServerFromList(SERVER);

    expect(await getSeerrPassword(SERVER, "a")).toBeNull();
    expect(await getSeerrPassword(SERVER, "b")).toBeNull();
  });
});

// Jellyfin 12 stopped answering under /emby, so a server saved with that
// suffix has to move to its root address, with everything saved under it.
describe("renameSavedServer", () => {
  const OLD = "https://jellyfin.example.com/emby";
  const NEW = "https://jellyfin.example.com";

  const saved = (userId: string, extra: Partial<ServerCredential> = {}) =>
    saveAccountCredential({
      ...credential(userId),
      serverUrl: OLD,
      ...extra,
    });
  const addresses = () => getPreviousServers().map((server) => server.address);
  /** Lets the fire-and-forget keychain deletes of the header values land. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("moves the accounts with their credentials and their protection", async () => {
    await saved("a", { securityType: "pin", pinHash: "hash-a" });
    await saved("b");

    await renameSavedServer(OLD, NEW);

    expect(addresses()).toEqual([NEW]);
    expect(
      getPreviousServers()[0].accounts.map((account) => [
        account.userId,
        account.securityType,
      ]),
    ).toEqual([
      ["a", "pin"],
      ["b", "none"],
    ]);
    // A PIN that did not come along would leave the account open.
    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      serverUrl: NEW,
      token: "token-a",
      securityType: "pin",
      pinHash: "hash-a",
    });
    expect(await getAccountCredential(NEW, "b")).toMatchObject({
      serverUrl: NEW,
      token: "token-b",
    });
    expect(await getAccountCredential(OLD, "a")).toBeNull();
    expect(await getAccountCredential(OLD, "b")).toBeNull();
  });

  test("keeps the name, the local network setup and the custom headers", async () => {
    await saved("a");
    const localNetworkConfig = {
      localUrl: "http://192.168.1.10:8096",
      homeWifiSSIDs: ["Home"],
      enabled: true,
    };
    updateServerLocalConfig(OLD, localNetworkConfig);
    updateServerCustomHeaders(OLD, [
      { key: "CF-Access-Client-Secret", value: "s3cret", enabled: true },
    ]);
    const oldValueKeys = [...secureStoreValues.keys()].filter((key) =>
      key.startsWith("header_value_"),
    );
    expect(oldValueKeys).toHaveLength(1);

    await renameSavedServer(OLD, NEW);
    await settle();

    expect(getPreviousServers()[0].name).toBe("Home");
    expect(getServerLocalConfig(NEW)).toEqual(localNetworkConfig);
    expect(getServerCustomHeaders(NEW)).toEqual([
      expect.objectContaining({
        key: "CF-Access-Client-Secret",
        value: "s3cret",
        enabled: true,
      }),
    ]);
    // The value lives under the new address now, and only there.
    expect(secureStoreValues.has(oldValueKeys[0])).toBe(false);
  });

  test("moves the password Seerr signs in with", async () => {
    await saved("a");
    await saveSeerrPassword(OLD, "a", "hunter2");

    await renameSavedServer(OLD, NEW);

    expect(await getSeerrPassword(NEW, "a")).toBe("hunter2");
    expect(await getSeerrPassword(OLD, "a")).toBeNull();
  });

  // The probe that finds the root address saves the headers it got through
  // with under it, so an entry can be there already, without accounts.
  test("merges into an entry the new address already has", async () => {
    await saved("a");
    updateServerCustomHeaders(OLD, [
      { key: "X-Gateway", value: "old", enabled: true },
    ]);
    updateServerCustomHeaders(NEW, [
      { key: "X-Gateway", value: "new", enabled: true },
    ]);
    await saveAccountCredential({
      ...credential("b"),
      serverUrl: NEW,
    });

    await renameSavedServer(OLD, NEW);

    expect(addresses()).toEqual([NEW]);
    expect(
      getPreviousServers()[0]
        .accounts.map((account) => account.userId)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(getServerCustomHeaders(NEW)).toEqual([
      expect.objectContaining({ key: "X-Gateway", value: "new" }),
    ]);
  });

  test("keeps the fresher credential when the account is saved under both", async () => {
    await saved("a", { token: "stale", savedAt: 1 });
    await saveAccountCredential({
      ...credential("a"),
      serverUrl: NEW,
      token: "fresh",
      savedAt: 2,
    });

    await renameSavedServer(OLD, NEW);

    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "fresh",
    });
    expect(getPreviousServers()[0].accounts).toEqual([
      expect.objectContaining({ userId: "a", savedAt: 2 }),
    ]);
  });

  // The same account saved under both addresses, protected under one only.
  // Keeping the fresher of the two as it was would have taken the PIN off.
  test.each<["old" | "new"]>([["old"], ["new"]])(
    "keeps the PIN an account has under the %s address only",
    async (protectedUnder) => {
      const pin = { securityType: "pin" as const, pinHash: "hash-a" };
      await saved("a", {
        token: "old-token",
        savedAt: protectedUnder === "old" ? 1 : 2,
        ...(protectedUnder === "old" ? pin : {}),
      });
      await saveAccountCredential({
        ...credential("a"),
        serverUrl: NEW,
        token: "new-token",
        savedAt: protectedUnder === "old" ? 2 : 1,
        ...(protectedUnder === "new" ? pin : {}),
      });

      await renameSavedServer(OLD, NEW);

      // The fresher token, and the protection either way.
      expect(await getAccountCredential(NEW, "a")).toMatchObject({
        token: protectedUnder === "old" ? "new-token" : "old-token",
        securityType: "pin",
        pinHash: "hash-a",
      });
      expect(getPreviousServers()[0].accounts).toEqual([
        expect.objectContaining({ userId: "a", securityType: "pin" }),
      ]);
    },
  );

  // The sign-in screen asks for the PIN when the list says so, and signs in
  // with the credential: a list entry that says "none" for a credential that
  // has a PIN would let the prompt be skipped.
  test("lists an account with the protection its credential has", async () => {
    await saved("a", { securityType: "pin", pinHash: "hash-a" });
    const servers = getPreviousServers();
    servers[0].accounts[0].securityType = "none";
    storage.set("previousServers", JSON.stringify(servers));

    await renameSavedServer(OLD, NEW);

    expect(getPreviousServers()[0].accounts).toEqual([
      expect.objectContaining({ userId: "a", securityType: "pin" }),
    ]);
  });

  // The keychain refuses partway, on the second account here. A sign-in that
  // then falls back to the old address looks the first account up there, and
  // an account whose credential is missing is taken off the list for good.
  test("leaves the old address whole when the keychain refuses partway", async () => {
    await saved("a");
    await saved("b");
    const write = jest
      .spyOn(SecureStore, "setItemAsync")
      .mockImplementation(async (key, value) => {
        if (key === credentialKey(NEW, "b")) {
          throw new Error("User interaction is not allowed");
        }
        secureStoreValues.set(key, value);
      });

    await expect(renameSavedServer(OLD, NEW)).rejects.toThrow();
    write.mockRestore();

    expect(addresses()).toEqual([OLD]);
    expect(await getCredentialOrForgetAccount(OLD, "a")).toMatchObject({
      token: "token-a",
    });
    expect(await getCredentialOrForgetAccount(OLD, "b")).toMatchObject({
      token: "token-b",
    });

    // And the next run does the whole move.
    await renameSavedServer(OLD, NEW);
    expect(addresses()).toEqual([NEW]);
    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "token-a",
    });
    expect(await getAccountCredential(OLD, "a")).toBeNull();
  });

  // A keychain that will not let go of the old items does not undo a move
  // the list already shows.
  test("is done once the list is written, whatever the clean-up meets", async () => {
    await saved("a");
    const remove = jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockRejectedValue(new Error("User interaction is not allowed"));

    await renameSavedServer(OLD, NEW);
    expect(remove).toHaveBeenCalledWith(credentialKey(OLD, "a"));
    remove.mockRestore();

    expect(addresses()).toEqual([NEW]);
    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "token-a",
    });
  });

  // Left by a run of an earlier shape of this move: the old entry is still
  // listed, one credential is already under the new address only.
  test("finishes a move that was cut short", async () => {
    await saved("a");
    await saved("b");
    secureStoreValues.set(
      credentialKey(NEW, "a"),
      JSON.stringify({ ...credential("a"), serverUrl: NEW }),
    );
    secureStoreValues.delete(credentialKey(OLD, "a"));

    await renameSavedServer(OLD, NEW);

    expect(addresses()).toEqual([NEW]);
    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "token-a",
    });
    expect(await getAccountCredential(NEW, "b")).toMatchObject({
      token: "token-b",
    });
    expect(
      getPreviousServers()[0]
        .accounts.map((account) => account.userId)
        .sort(),
    ).toEqual(["a", "b"]);
  });

  test("leaves the other servers and their order alone", async () => {
    await saveAccountCredential({
      ...credential("x"),
      serverUrl: "https://first.example.com",
    });
    await saved("a");
    await saveAccountCredential({
      ...credential("y"),
      serverUrl: "https://last.example.com",
    });

    await renameSavedServer(OLD, NEW);

    expect(addresses()).toEqual([
      "https://first.example.com",
      NEW,
      "https://last.example.com",
    ]);
    expect(
      await getAccountCredential("https://first.example.com", "x"),
    ).toMatchObject({ token: "token-x" });
  });

  // "Forgot PIN?" with a keychain that takes its time, while the launch or a
  // sign-in moves the server off its old address.
  test.each<["before" | "after"]>([["before"], ["after"]])(
    "does not bring back an account whose removal started just %s the move",
    async (order) => {
      await saved("a");
      await saved("b");
      await saveSeerrPassword(OLD, "a", "hunter2");
      const slowly =
        <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
        async (...args: A) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return call(...args);
        };
      const { getItemAsync, setItemAsync, deleteItemAsync } = SecureStore;
      jest
        .spyOn(SecureStore, "getItemAsync")
        .mockImplementation(slowly(getItemAsync));
      jest
        .spyOn(SecureStore, "setItemAsync")
        .mockImplementation(slowly(setItemAsync));
      jest
        .spyOn(SecureStore, "deleteItemAsync")
        .mockImplementation(slowly(deleteItemAsync));

      if (order === "before") {
        const removed = removeSavedAccount(OLD, "a");
        await Promise.all([removed, renameSavedServer(OLD, NEW)]);
      } else {
        const moved = renameSavedServer(OLD, NEW);
        await Promise.all([moved, removeSavedAccount(OLD, "a")]);
      }
      jest.restoreAllMocks();

      expect({
        listed: getPreviousServers().map(({ address, accounts }) => [
          address,
          accounts.map((account) => account.userId),
        ]),
        token: (await getAccountCredential(NEW, "a"))?.token,
        seerrPassword: await getSeerrPassword(NEW, "a"),
      }).toEqual({
        listed: [[NEW, ["b"]]],
        token: undefined,
        seerrPassword: null,
      });
    },
  );

  // A page opened before the move still asks for the old address, and opening
  // the sign-in form from there lists that one again, with no account.
  test.each<[string, () => void]>([
    ["left", () => {}],
    ["left and that was added again", () => addServerToList(OLD)],
  ])(
    "removes an account asked for under the address its server %s",
    async (_case, before) => {
      await saved("a");
      await renameSavedServer(OLD, NEW);
      before();

      expect(await removeSavedAccount(OLD, "a")).toMatchObject({
        serverUrl: NEW,
        token: "token-a",
      });

      expect(getPreviousServers().flatMap(({ accounts }) => accounts)).toEqual(
        [],
      );
      expect(await getAccountCredential(NEW, "a")).toBeNull();
    },
  );

  // The accounts sheet on phones keeps a removed account until it is opened
  // again. The same user can be saved at the root too, as another entry.
  test("leaves the account saved at the root when the one under the prefix is removed twice", async () => {
    // A server no test here moves: a move is remembered while the app runs.
    const ROOT = "https://twice.example.com";
    const PREFIXED = `${ROOT}/emby`;
    await saved("a", { serverUrl: PREFIXED });
    await saved("a", { serverUrl: ROOT, token: "token-root" });

    await removeSavedAccount(PREFIXED, "a");
    expect(await removeSavedAccount(PREFIXED, "a")).toBeNull();

    expect(await getAccountCredential(PREFIXED, "a")).toBeNull();
    expect(await getAccountCredential(ROOT, "a")).toMatchObject({
      token: "token-root",
    });
    expect(
      getPreviousServers().map(({ address, accounts }) => [
        address,
        accounts.length,
      ]),
    ).toEqual([
      [PREFIXED, 0],
      [ROOT, 1],
    ]);
  });

  // Unlike a removal the user asked for, one that only found no credential
  // under the old address must not reach the account at the new one.
  test("keeps an account a sign-in did not find under the address its server left", async () => {
    await saved("a");
    await renameSavedServer(OLD, NEW);

    expect(await getCredentialOrForgetAccount(OLD, "a")).toBeNull();

    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "token-a",
    });
    expect(getPreviousServers()[0].accounts).toHaveLength(1);
  });

  test("does not hold the move for good when the keychain never answers a removal", async () => {
    await saved("a");
    await saved("b");
    jest.useFakeTimers();
    try {
      jest
        .spyOn(SecureStore, "deleteItemAsync")
        .mockImplementationOnce(() => new Promise(() => {}));
      void removeSavedAccount(OLD, "a");
      const moved = renameSavedServer(OLD, NEW);

      await jest.advanceTimersByTimeAsync(ACCOUNT_REMOVAL_WAIT_MS - 1);
      expect(addresses()).toEqual([OLD]);
      await jest.advanceTimersByTimeAsync(1);
      await moved;
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }

    expect(addresses()).toEqual([NEW]);
  });

  // The time spent behind a removal that never ends is not the next one's.
  test("waits for a removal that itself had to wait", async () => {
    await saved("a");
    await saved("b");
    await saved("c");
    const remove = SecureStore.deleteItemAsync;
    const firstDelete = new Map<string, () => Promise<unknown>>([
      [credentialKey(OLD, "a"), () => new Promise(() => {})],
      [credentialKey(OLD, "b"), () => new Promise((r) => setTimeout(r, 5000))],
    ]);
    jest.useFakeTimers();
    try {
      jest
        .spyOn(SecureStore, "deleteItemAsync")
        .mockImplementation(async (key) => {
          const wait = firstDelete.get(key);
          firstDelete.delete(key);
          await wait?.();
          await remove(key);
        });
      void removeSavedAccount(OLD, "a");
      void removeSavedAccount(OLD, "b");
      const moved = renameSavedServer(OLD, NEW);
      await jest.advanceTimersByTimeAsync(2 * ACCOUNT_REMOVAL_WAIT_MS);
      await moved;
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }

    expect(
      getPreviousServers()[0].accounts.map((account) => account.userId),
    ).toEqual(["a", "c"]);
    expect(await getAccountCredential(NEW, "b")).toBeNull();
  });

  test("does nothing for an address nothing is saved under", async () => {
    await saveAccountCredential({ ...credential("a"), serverUrl: NEW });
    const before = getPreviousServers();

    await renameSavedServer(OLD, NEW);
    await renameSavedServer(NEW, NEW);

    expect(getPreviousServers()).toEqual(before);
    expect(await getAccountCredential(NEW, "a")).toMatchObject({
      token: "token-a",
    });
  });
});

// iOS can launch the app in the background while the phone is locked, where
// the Keychain refuses what earlier builds stored (Sentry REACT-NATIVE-16,
// REACT-NATIVE-AA). The values are stored again, once, as items that can be
// read there.
describe("makeServerHeadersReadableWhileLocked", () => {
  const LEGACY_KEY = "custom_header_value_c2VydmVy_0";

  /** A server whose gateway secret an earlier build stored. */
  const savedByAnEarlierBuild = async () => {
    await saveAccountCredential(credential("a"));
    const servers = getPreviousServers();
    servers[0].customHeaders = [
      {
        key: "CF-Access-Client-Secret",
        value: "",
        enabled: true,
        secureValueKey: LEGACY_KEY,
      },
    ];
    storage.set("previousServers", JSON.stringify(servers));
    secureStoreValues.set(LEGACY_KEY, "secret");
  };

  /** Lets the removal of the old items, which is asynchronous, finish. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  const secretOnALockedPhone = () => {
    lockSecureStore();
    try {
      return getServerCustomHeaders(SERVER)[0]?.value;
    } finally {
      lockSecureStore(false);
    }
  };

  test("makes a value from an earlier build readable on a locked phone", async () => {
    await savedByAnEarlierBuild();
    expect(secretOnALockedPhone).toThrow("User interaction is not allowed");

    makeServerHeadersReadableWhileLocked();
    await settled();

    expect(secretOnALockedPhone()).toBe("secret");
    // One copy, under the new key, and the rest of the server as it was.
    expect([...secureStoreValues.keys()]).not.toContain(LEGACY_KEY);
    expect(listedAccounts()).toEqual(["a"]);
  });

  test("changes nothing the second time", async () => {
    await savedByAnEarlierBuild();
    makeServerHeadersReadableWhileLocked();
    await settled();
    const servers = storage.getString("previousServers");
    const stored = new Map(secureStoreValues);

    makeServerHeadersReadableWhileLocked();
    await settled();

    expect(storage.getString("previousServers")).toBe(servers);
    expect(new Map(secureStoreValues)).toEqual(stored);
  });

  test("leaves everything in place on a locked phone, for the next launch", async () => {
    await savedByAnEarlierBuild();
    const servers = storage.getString("previousServers");
    lockSecureStore();

    makeServerHeadersReadableWhileLocked();
    await settled();

    expect(storage.getString("previousServers")).toBe(servers);
    expect(secureStoreValues.get(LEGACY_KEY)).toBe("secret");

    lockSecureStore(false);
    makeServerHeadersReadableWhileLocked();
    await settled();

    expect(secretOnALockedPhone()).toBe("secret");
  });

  // The old item goes last. Removed any earlier, a failure to save the rows
  // would leave them pointing at a value that no longer exists.
  test("keeps the old value when the rows pointing at the new one are not saved", async () => {
    await savedByAnEarlierBuild();
    const servers = storage.getString("previousServers");
    const save = jest.spyOn(storage, "set").mockImplementationOnce(() => {
      throw new Error("disk full");
    });

    makeServerHeadersReadableWhileLocked();
    await settled();

    save.mockRestore();
    expect(storage.getString("previousServers")).toBe(servers);
    expect(getServerCustomHeaders(SERVER)[0]?.value).toBe("secret");

    makeServerHeadersReadableWhileLocked();
    await settled();

    expect(secretOnALockedPhone()).toBe("secret");
    expect(secureStoreValues.size).toBe(2);
  });
});

describe("a header holding a character that cannot be sent", () => {
  const OLD = "https://jellyfin.example.com/emby";
  const NEW = "https://jellyfin.example.com";

  const plain = { key: "X-Plain", value: "abc", enabled: true };
  const accent = { key: "X-Accent", value: "clé", enabled: true };
  const saved = () =>
    getServerCustomHeaders(OLD).map(({ key, value, enabled }) => ({
      key,
      value,
      enabled,
    }));
  /** What a build that took any character left on the device. */
  const storeAccent = () => {
    updateServerCustomHeaders(OLD, [plain, { ...accent, value: "cle" }]);
    const [, { secureValueKey }] = getServerCustomHeaders(OLD);
    secureStoreValues.set(secureValueKey as string, "clé");
  };

  test("is not saved, and the others are", () => {
    updateServerCustomHeaders(OLD, [accent, plain]);
    expect(saved()).toEqual([plain]);
  });

  test("leaves the value saved before it", () => {
    updateServerCustomHeaders(OLD, [plain]);
    const [row] = getServerCustomHeaders(OLD);

    updateServerCustomHeaders(OLD, [{ ...row, value: "clé" }]);
    expect(saved()).toEqual([plain]);
  });

  // An editor still open holds a row it added without its key.
  test.each([
    ["its value", { value: "clé" }],
    ["its name", { key: "X-Plainé" }],
    ["both", { key: "X-Plainé", value: "changed" }],
  ])("leaves a row just added as it was saved: %s", (_what, typed) => {
    const added = { ...plain, rowId: "row-1" };
    updateServerCustomHeaders(OLD, [added]);

    updateServerCustomHeaders(OLD, [{ ...added, ...typed }]);
    expect(saved()).toEqual([plain]);

    // Corrected: the same row, not one more.
    updateServerCustomHeaders(OLD, [{ ...added, key: "X-Fixed" }]);
    expect(saved()).toEqual([{ ...plain, key: "X-Fixed" }]);
    expect(storage.getString("previousServers")).not.toContain("row-1");
  });

  test("is not mistaken for a saved one of the same name", () => {
    updateServerCustomHeaders(OLD, [plain]);
    const rows = getServerCustomHeaders(OLD);

    updateServerCustomHeaders(OLD, [
      ...rows,
      { ...plain, value: "clé", rowId: "row-2" },
    ]);
    expect(saved()).toEqual([plain]);
  });

  test("leaves the name and the value saved together", () => {
    updateServerCustomHeaders(OLD, [plain]);
    const [row] = getServerCustomHeaders(OLD);

    updateServerCustomHeaders(OLD, [
      { ...row, key: "X-Plainé", value: "changed", enabled: false },
    ]);
    // Turned off all the same.
    expect(saved()).toEqual([{ ...plain, enabled: false }]);

    updateServerCustomHeaders(OLD, [{ ...row, key: "X-Other", value: "clé" }]);
    expect(saved()).toEqual([plain]);
  });

  test("stays listed when an earlier build saved it, and can be turned off", () => {
    storeAccent();
    const rows = getServerCustomHeaders(OLD);

    updateServerCustomHeaders(OLD, rows);
    expect(saved()).toEqual([plain, accent]);

    updateServerCustomHeaders(OLD, [rows[0], { ...rows[1], enabled: false }]);
    expect(saved()).toEqual([plain, { ...accent, enabled: false }]);
  });

  test("follows its server to a new address, to be corrected there", async () => {
    storeAccent();
    await renameSavedServer(OLD, NEW);
    expect(getServerCustomHeaders(NEW)).toEqual([
      expect.objectContaining(plain),
      expect.objectContaining(accent),
    ]);
  });
});

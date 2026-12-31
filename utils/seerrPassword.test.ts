import * as SecureStore from "expo-secure-store";
import { ACCOUNT_REMOVAL_WAIT_MS } from "@/constants/Jellyfin";
import {
  clearSecureStore,
  refuseSecureStoreDeletes,
  secureStoreValues,
} from "@/test-utils/secureStore";
import {
  deleteSeerrPassword,
  forgetSeerrPassword,
  getSeerrPassword,
  saveSeerrPassword,
} from "./seerrPassword";

const account = btoa("https://media.example:user-1").replace(
  /[^a-zA-Z0-9]/g,
  "_",
);

beforeEach(clearSecureStore);

// Auto-login signs in to Seerr with the Jellyfin password. Kept under the old
// name by an earlier build, it has to be found on the first launch after the
// update, or nobody gets signed in.
test("finds the password an earlier build kept, and moves it", async () => {
  secureStoreValues.set(`jellyseerrpw_${account}`, "correct horse");

  expect(await getSeerrPassword("https://media.example", "user-1")).toBe(
    "correct horse",
  );
  expect(secureStoreValues.get(`seerrpw_${account}`)).toBe("correct horse");
  expect(secureStoreValues.has(`jellyseerrpw_${account}`)).toBe(false);
});

test("reads the new name first", async () => {
  secureStoreValues.set(`seerrpw_${account}`, "battery staple");
  secureStoreValues.set(`jellyseerrpw_${account}`, "correct horse");

  expect(await getSeerrPassword("https://media.example", "user-1")).toBe(
    "battery staple",
  );
});

// Signing in again after the update writes the new name before anything has
// read the old one. The copy left under the old name, possibly an older
// password, would otherwise stay on the device until the user signs out.
test("saving forgets the copy an earlier build kept", async () => {
  secureStoreValues.set(`jellyseerrpw_${account}`, "correct horse");

  await saveSeerrPassword("https://media.example", "user-1", "battery staple");

  expect(secureStoreValues.get(`seerrpw_${account}`)).toBe("battery staple");
  expect(secureStoreValues.has(`jellyseerrpw_${account}`)).toBe(false);
});

// Signing out has to forget the password under either name.
test("deletes it under both names", async () => {
  secureStoreValues.set(`seerrpw_${account}`, "a");
  secureStoreValues.set(`jellyseerrpw_${account}`, "b");

  await deleteSeerrPassword("https://media.example", "user-1");

  expect(secureStoreValues.size).toBe(0);
});

// The launch reads it, and moves the copy an earlier build kept: writing the
// new name after a reset had cleared both brought the password back.
test("a password being moved does not come back after it is deleted", async () => {
  secureStoreValues.set(`jellyseerrpw_${account}`, "correct horse");

  const moving = getSeerrPassword("https://media.example", "user-1");
  await deleteSeerrPassword("https://media.example", "user-1");
  await moving;

  expect(secureStoreValues.size).toBe(0);
});

describe("a keychain slow to delete", () => {
  const SLOW_MS = ACCOUNT_REMOVAL_WAIT_MS / 2;
  const never = () => new Promise<void>(() => {});
  const slowly = () =>
    new Promise<void>((resolve) => setTimeout(resolve, SLOW_MS));
  const deletions = () => jest.spyOn(SecureStore, "deleteItemAsync");

  /** Asks for the password to be deleted, and says whether that is done. */
  const askToDelete = (userId: string) => {
    const done = jest.fn();
    void deleteSeerrPassword("https://media.example", userId).then(done);
    return done;
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("does not hold the next deletion for good when it never answers", async () => {
    deletions().mockImplementationOnce(never);
    const stuck = askToDelete("never");
    const next = askToDelete("never");

    await jest.advanceTimersByTimeAsync(ACCOUNT_REMOVAL_WAIT_MS - 1);
    expect(next).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(next).toHaveBeenCalled();
    expect(stuck).not.toHaveBeenCalled();
  });

  test("still holds the next one while it can answer", async () => {
    deletions().mockImplementationOnce(slowly);
    const slow = askToDelete("slow");
    const next = askToDelete("slow");

    await jest.advanceTimersByTimeAsync(SLOW_MS - 1);
    expect(slow).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(slow).toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  // The next one has already gone ahead of a read that slow.
  test.each([
    ["erased", deleteSeerrPassword, undefined],
    [
      "changed",
      (serverUrl: string, userId: string) =>
        saveSeerrPassword(serverUrl, userId, "battery staple"),
      "battery staple",
    ],
  ])(
    "does not bring back a password %s while its old copy was read",
    async (_what, change, kept) => {
      secureStoreValues.set(`jellyseerrpw_${account}`, "correct horse");
      jest
        .spyOn(SecureStore, "getItemAsync")
        .mockResolvedValueOnce(null)
        .mockImplementationOnce(async () => {
          await new Promise((resolve) =>
            setTimeout(resolve, 2 * ACCOUNT_REMOVAL_WAIT_MS),
          );
          return "correct horse";
        });
      const moving = getSeerrPassword("https://media.example", "user-1");
      const changed = change("https://media.example", "user-1");

      await jest.advanceTimersByTimeAsync(2 * ACCOUNT_REMOVAL_WAIT_MS);
      await Promise.all([moving, changed]);

      expect(secureStoreValues.get(`seerrpw_${account}`)).toBe(kept);
      expect(secureStoreValues.has(`jellyseerrpw_${account}`)).toBe(false);
    },
  );

  // The time spent behind one that never ends is not the next one's.
  test("holds the next one even after it had to wait itself", async () => {
    deletions()
      .mockImplementationOnce(never)
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(slowly);
    askToDelete("waited");
    const slow = askToDelete("waited");
    const next = askToDelete("waited");

    await jest.advanceTimersByTimeAsync(ACCOUNT_REMOVAL_WAIT_MS + SLOW_MS - 1);
    expect(slow).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(slow).toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });
});

describe("forgetting it, for a message that has to be true", () => {
  test("says it is gone", async () => {
    secureStoreValues.set(`seerrpw_${account}`, "a");

    expect(await forgetSeerrPassword("https://media.example", "user-1")).toBe(
      true,
    );
    expect(secureStoreValues.size).toBe(0);
  });

  test.each([`seerrpw_${account}`, `jellyseerrpw_${account}`])(
    "says it stayed when %s could not be deleted",
    async (key) => {
      secureStoreValues.set(key, "a");
      refuseSecureStoreDeletes();

      expect(await forgetSeerrPassword("https://media.example", "user-1")).toBe(
        false,
      );
    },
  );

  // Most accounts have none: nothing stayed, whatever the keychain answers.
  test("says it is gone when there was none to delete", async () => {
    refuseSecureStoreDeletes();

    expect(await forgetSeerrPassword("https://media.example", "user-1")).toBe(
      true,
    );
  });
});

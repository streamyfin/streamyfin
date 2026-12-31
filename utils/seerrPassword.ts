import * as SecureStore from "expo-secure-store";
import { ACCOUNT_REMOVAL_WAIT_MS } from "@/constants/Jellyfin";
import {
  LEGACY_SEERR_PASSWORD_KEY_PREFIX,
  SEERR_PASSWORD_KEY_PREFIX,
} from "@/constants/Seerr";
import { writeErrorLog } from "@/utils/log";
import { settledWithin } from "./settledWithin";

function seerrPasswordKey(
  serverUrl: string,
  userId: string,
  prefix = SEERR_PASSWORD_KEY_PREFIX,
): string {
  const encoded = btoa(`${serverUrl}:${userId}`).replace(/[^a-zA-Z0-9]/g, "_");
  return `${prefix}${encoded}`;
}

/**
 * One operation at a time per account. Moving the password an earlier build
 * kept writes the new name after a read: a deletion that ran in between would
 * see it come back.
 */
const lastByAccount = new Map<string, Promise<void>>();
/** The operation each account is at. */
const currentByAccount = new Map<string, symbol>();
const inTurn = <T>(
  serverUrl: string,
  userId: string,
  run: (isCurrent: () => boolean) => Promise<T>,
): Promise<T> => {
  const account = seerrPasswordKey(serverUrl, userId);
  const last = lastByAccount.get(account) ?? Promise.resolve();
  const turn = last.then(() => {
    const current = Symbol();
    currentByAccount.set(account, current);
    return run(() => currentByAccount.get(account) === current);
  });
  // A keychain that never answers must not hold up the next one for good. Its
  // time starts once it runs, not while it waits for the one before.
  lastByAccount.set(
    account,
    last.then(() => settledWithin(turn, ACCOUNT_REMOVAL_WAIT_MS)),
  );
  return turn;
};

/** The accounts whose password could not be erased since the app started. */
const notErased = new Set<string>();
export const seerrPasswordLeft = (serverUrl: string, userId: string) =>
  notErased.has(seerrPasswordKey(serverUrl, userId));

/**
 * Remember the Jellyfin password so Seerr can be signed in automatically
 * on launch.
 *
 * Seerr's /auth/jellyfin endpoint authenticates with the *password*, not
 * the Jellyfin access token, so there is no token-shaped way to do this: the
 * password itself has to be kept. It lives in the platform secure store
 * (Keychain / Android Keystore, and the OS keystore via Electron safeStorage on
 * desktop), never in MMKV. Only stored when the user opts in via the
 * `autoLoginSeerr` setting, and removed on logout with the rest of the
 * account's credentials.
 */
export function saveSeerrPassword(
  serverUrl: string,
  userId: string,
  password: string,
): Promise<void> {
  return inTurn(serverUrl, userId, async () => {
    await SecureStore.setItemAsync(
      seerrPasswordKey(serverUrl, userId),
      password,
    );
    // A copy an earlier build kept under the old name is stale from here on.
    await SecureStore.deleteItemAsync(
      seerrPasswordKey(serverUrl, userId, LEGACY_SEERR_PASSWORD_KEY_PREFIX),
    );
    notErased.delete(seerrPasswordKey(serverUrl, userId));
  });
}

export function getSeerrPassword(
  serverUrl: string,
  userId: string,
): Promise<string | null> {
  return inTurn(serverUrl, userId, async (isCurrent) => {
    const key = seerrPasswordKey(serverUrl, userId);
    const current = await SecureStore.getItemAsync(key);
    if (current !== null) return current;

    // Kept by a build from before the rename: moved on first use.
    const legacyKey = seerrPasswordKey(
      serverUrl,
      userId,
      LEGACY_SEERR_PASSWORD_KEY_PREFIX,
    );
    const legacy = await SecureStore.getItemAsync(legacyKey);
    // Too slow, the next operation went ahead: what it erased or saved stands.
    if (legacy !== null && isCurrent()) {
      await SecureStore.setItemAsync(key, legacy);
      await SecureStore.deleteItemAsync(legacyKey);
    }
    return legacy;
  });
}

const bothKeys = (serverUrl: string, userId: string) => [
  seerrPasswordKey(serverUrl, userId),
  seerrPasswordKey(serverUrl, userId, LEGACY_SEERR_PASSWORD_KEY_PREFIX),
];

/** Forgets the password under its current name and the one it had before. */
export function deleteSeerrPassword(
  serverUrl: string,
  userId: string,
): Promise<void> {
  return inTurn(serverUrl, userId, async () => {
    // Both are tried: one that fails must not leave the other behind.
    const deletions = await Promise.allSettled(
      bothKeys(serverUrl, userId).map((key) =>
        SecureStore.deleteItemAsync(key),
      ),
    );
    const failed = deletions.find(({ status }) => status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
    notErased.delete(seerrPasswordKey(serverUrl, userId));
  });
}

/**
 * Forgets the password, and returns whether none is left on the device: for
 * the screens that tell the user it is gone.
 */
export async function forgetSeerrPassword(
  serverUrl: string,
  userId: string,
): Promise<boolean> {
  try {
    await deleteSeerrPassword(serverUrl, userId);
    return true;
  } catch (e) {
    writeErrorLog(`Failed to delete Seerr password: ${e}`);
  }
  // Unreadable is not gone.
  const left = await Promise.all(
    bothKeys(serverUrl, userId).map((key) => SecureStore.getItemAsync(key)),
  ).catch(() => ["unreadable"]);
  const gone = left.every((password) => password === null);
  const account = seerrPasswordKey(serverUrl, userId);
  if (gone) notErased.delete(account);
  else notErased.add(account);
  return gone;
}

import * as SecureStore from "expo-secure-store";
import { Settings } from "react-native";
import type { MMKV } from "react-native-mmkv";
import {
  DURABLE_STORAGE_BACKUP_PREFIX,
  DURABLE_STORAGE_INSTALLED_KEY,
  DURABLE_STORAGE_KEYS,
  DURABLE_STORAGE_NUMBER_KEYS,
} from "@/constants/DurableStorage";
import { INACTIVITY_LAST_ACTIVITY_STORAGE_KEY } from "@/constants/Inactivity";

type Storage = Pick<
  MMKV,
  "set" | "remove" | "contains" | "getString" | "getNumber"
>;

const durableKeys = new Set<string>(DURABLE_STORAGE_KEYS);

const backupKey = (key: string) => `${DURABLE_STORAGE_BACKUP_PREFIX}${key}`;

// The store's methods are read-only properties of its Nitro prototype, so
// assigning one throws; an own property defined on the instance shadows it.
const override = <K extends keyof Storage>(
  storage: Storage,
  name: K,
  value: Storage[K],
) =>
  Object.defineProperty(storage, name, {
    value,
    writable: true,
    configurable: true,
  });

// A failed Keychain copy must not fail the write it shadows. Warned, not
// logged: utils/log writes to this same storage.
const quietly = (work: () => void) => {
  try {
    work();
    return true;
  } catch (error) {
    console.warn(
      "Durable storage copy failed:",
      error instanceof Error ? error.message : error,
    );
    return false;
  }
};

const copy = (key: string, value: string) =>
  SecureStore.setItem(backupKey(key), value);

// Blanked, not deleted: the write is synchronous like every other copy, so
// they all land in the order the store was written in.
const forget = (key: string) => copy(key, "");

const readCopy = (key: string) => SecureStore.getItem(backupKey(key)) || null;

const read = (storage: Storage, key: string) =>
  DURABLE_STORAGE_NUMBER_KEYS.includes(key)
    ? storage.getNumber(key)?.toString()
    : storage.getString(key);

const restore = (storage: Storage, key: string, saved: string) => {
  storage.set(
    key,
    DURABLE_STORAGE_NUMBER_KEYS.includes(key) ? Number(saved) : saved,
  );
  // The purge took the last activity too. Counting from now would leave a TV
  // left alone past its inactivity timeout signed in, so count from long ago:
  // InactivityProvider signs out if there is a timeout.
  if (key === "token") storage.set(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY, 0);
};

/**
 * On tvOS react-native-mmkv keeps its file in Library/Caches, which the system
 * empties when it needs space, usually while the app is not running. This puts
 * back from the Keychain each durable key the store lost, then mirrors every
 * later write and removal of one to it. Without it the Apple TV app opens on
 * the server setup screen after a purge (streamyfin#2390). It must run before
 * anything reads the store.
 *
 * The Keychain also outlives the app: on the first launch of an install its
 * copies are an earlier install's, and are forgotten instead.
 */
export const keepDurableKeysAcrossPurges = (storage: Storage) => {
  const installed = Boolean(Settings.get(DURABLE_STORAGE_INSTALLED_KEY));
  let settled = true;

  for (const key of DURABLE_STORAGE_KEYS) {
    const done = quietly(() => {
      const saved = readCopy(key);
      if (!storage.contains(key)) {
        if (saved === null) return;
        if (installed) restore(storage, key, saved);
        else forget(key);
        return;
      }
      // A value with no copy yet, as on the first launch after an update:
      // copy it now rather than at its next write, which a purge may beat.
      const current = read(storage, key);
      if (current !== undefined && current !== saved) copy(key, current);
    });
    settled = settled && done;
  }

  // Not while an earlier install's copy may be left: the next launch would
  // take it for this one's.
  if (!installed && settled) {
    Settings.set({ [DURABLE_STORAGE_INSTALLED_KEY]: true });
  }

  const set = storage.set.bind(storage);
  const remove = storage.remove.bind(storage);

  override(storage, "set", (key, value) => {
    set(key, value);
    if (!durableKeys.has(key)) return;
    quietly(() => {
      if (typeof value === "string" || typeof value === "number") {
        copy(key, String(value));
      } else {
        // A sign-in with no token writes undefined; keeping the old copy would
        // bring the old token back after a purge.
        forget(key);
      }
    });
  });

  override(storage, "remove", (key) => {
    const removed = remove(key);
    if (durableKeys.has(key)) quietly(() => forget(key));
    return removed;
  });
};

import * as SecureStore from "expo-secure-store";
import { Settings } from "react-native";
import type { MMKV } from "react-native-mmkv";
import {
  DURABLE_STORAGE_BACKUP_PREFIX,
  DURABLE_STORAGE_KEYS,
  DURABLE_STORAGE_NUMBER_KEYS,
  DURABLE_STORAGE_OUTDATED_KEY,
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

const readCopy = (key: string) => SecureStore.getItem(backupKey(key)) || null;

const read = (storage: Storage, key: string) =>
  DURABLE_STORAGE_NUMBER_KEYS.includes(key)
    ? storage.getNumber(key)?.toString()
    : storage.getString(key);

// Undefined when the store has no list, or a damaged one.
const readStoredList = (storage: Storage): unknown => {
  try {
    return JSON.parse(storage.getString(DURABLE_STORAGE_OUTDATED_KEY) ?? "");
  } catch {
    return undefined;
  }
};

const restore = (storage: Storage, key: string, saved: string) => {
  // The purge took the last activity too. Counting from now would leave a TV
  // left alone past its inactivity timeout signed in, so count from long ago:
  // InactivityProvider signs out if there is a timeout. Before the token:
  // killed in between, the next launch restores both.
  if (key === "token") storage.set(INACTIVITY_LAST_ACTIVITY_STORAGE_KEY, 0);
  storage.set(
    key,
    DURABLE_STORAGE_NUMBER_KEYS.includes(key) ? Number(saved) : saved,
  );
};

/**
 * On tvOS react-native-mmkv keeps its file in Library/Caches, which the system
 * empties when it needs space, usually while the app is not running. This puts
 * back from the Keychain each durable key the store lost, then mirrors every
 * later write and removal of one to it. Without it the Apple TV app opens on
 * the server setup screen after a purge (streamyfin#2390). It must run before
 * anything reads the store.
 *
 * A copy that could not be brought up to date is never put back: its key is
 * listed, in the store and in UserDefaults, until it is. The store has the
 * list at once, should the app be killed; UserDefaults gets it a moment later,
 * and keeps it through a purge. The Keychain also outlives the app, so with
 * neither list yet, on the first launch of an install, every copy is an
 * earlier install's and is outdated.
 */
export const keepDurableKeysAcrossPurges = (storage: Storage) => {
  const set = storage.set.bind(storage);
  const remove = storage.remove.bind(storage);

  const lists = [
    readStoredList(storage),
    Settings.get(DURABLE_STORAGE_OUTDATED_KEY),
  ].filter(Array.isArray);
  // Either list can have missed the last change: a key in one is outdated.
  const outdated = new Set<string>(
    lists.length > 0 ? lists.flat() : DURABLE_STORAGE_KEYS,
  );

  const mirror = (key: string, value: string) => {
    const copied = quietly(() => SecureStore.setItem(backupKey(key), value));
    // A refusal is noted again even if listed: one list may lack it.
    if (copied && !outdated.has(key)) return;
    if (copied) outdated.delete(key);
    else outdated.add(key);
    const list = [...outdated];
    quietly(() => set(DURABLE_STORAGE_OUTDATED_KEY, JSON.stringify(list)));
    Settings.set({ [DURABLE_STORAGE_OUTDATED_KEY]: list });
  };

  for (const key of DURABLE_STORAGE_KEYS) {
    quietly(() => {
      const current = read(storage, key);
      if (outdated.has(key)) {
        mirror(key, current ?? "");
        return;
      }
      const saved = readCopy(key);
      if (!storage.contains(key)) {
        if (saved !== null) restore(storage, key, saved);
      } else if (current !== undefined && current !== saved) {
        // Written past the overrides below, or just before the app was killed.
        mirror(key, current);
      }
    });
  }

  override(storage, "set", (key, value) => {
    set(key, value);
    if (durableKeys.has(key)) mirror(key, String(value));
  });

  // The copy first: killed in between, the app must not find it at its next
  // launch with the value gone, and put it back. Blanked, not deleted: the
  // write is synchronous like every other copy, so they land in order.
  override(storage, "remove", (key) => {
    if (durableKeys.has(key)) mirror(key, "");
    return remove(key);
  });
};

import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";
import type { NetworkAccess } from "../engine/types";

// Until the system has said: native has the last word on what can start, and a title must not
// show as waiting for a network that is there.
let access: NetworkAccess = "unmetered";
let isWatching = false;
const listeners = new Set<(access: NetworkAccess) => void>();

function note({ isConnected, details }: NetInfoState): void {
  const before = access;
  if (isConnected === false) access = "none";
  else access = details?.isConnectionExpensive ? "metered" : "unmetered";
  if (access === before) return;
  for (const listener of listeners) listener(access);
}

function watch(): void {
  if (isWatching) return;
  isWatching = true;
  NetInfo.addEventListener(note);
}

/** The connection the device has, as the system last said. */
export function networkAccess(): NetworkAccess {
  watch();
  return access;
}

/** @returns what stops it. */
export function onNetworkChange(
  listener: (access: NetworkAccess) => void,
): () => void {
  watch();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Asks native again: a change made while the app was away may not have been told, and Android tells
 * none for a Wi-Fi that becomes metered. `fetch` would answer with what the library last heard.
 */
export async function refreshNetworkAccess(): Promise<void> {
  watch();
  try {
    note(await NetInfo.refresh());
  } catch {
    // What it last said still stands.
  }
}

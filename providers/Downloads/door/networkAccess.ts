import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";
import type { NetworkAccess } from "../engine/types";

// Until the system has said: native has the last word on what can start, and a title must not
// show as waiting for a network that is there.
let access: NetworkAccess = "unmetered";
let isWatching = false;

function note({ isConnected, details }: NetInfoState): void {
  if (isConnected === false) access = "none";
  else access = details?.isConnectionExpensive ? "metered" : "unmetered";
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

/** Asks the system: iOS may not tell a change made while the app was away. */
export async function refreshNetworkAccess(): Promise<void> {
  watch();
  try {
    note(await NetInfo.fetch());
  } catch {
    // What it last said still stands.
  }
}

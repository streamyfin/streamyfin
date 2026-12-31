import { t } from "i18next";
import { AppState, Platform } from "react-native";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { accountSignal, noteAccounts, stopDownloads } from "./account";
import { carryOverPending } from "./carryPending";
import type { DoorContext } from "./context";
import { applyNetwork } from "./nativeEvents";
import {
  networkAccess,
  onNetworkChange,
  refreshNetworkAccess,
} from "./networkAccess";
import { onceCompared, reconcile, type Settled } from "./reconcile";

/** What the door goes by at this moment, for a caller that is not rendered again when it changes. */
export const currentDoorContext = (): DoorContext => ({
  api: store.get(apiAtom),
  userId: store.get(userAtom)?.Id,
  serverId: store.get(userAtom)?.ServerId ?? undefined,
  serverUrl: storage.getString("serverUrl"),
  signal: accountSignal(),
  audioMode: store.get(effectiveSettingsAtom).audioTranscodeMode,
  network: networkAccess(),
  t,
});

/** Undefined while nobody is signed in: a title carried over then would belong to no account. */
function currentSession(): string | undefined {
  const api = store.get(apiAtom);
  const userId = store.get(userAtom)?.Id;
  if (!api?.accessToken || !userId) return undefined;
  return [userId, api.basePath, api.accessToken].join("|");
}

async function settleDownloads(
  onSettled: (settled: Settled) => void,
): Promise<void> {
  await refreshNetworkAccess();
  if (!currentSession()) return;
  const context = currentDoorContext();
  try {
    carryOverPending(context);
  } catch (error) {
    // Tried again at the next opening. Native keeps their transfers until then.
    writeErrorLog("Could not carry over the waiting downloads", error);
  }
  try {
    noteAccounts(context);
  } catch (error) {
    // A full phone. The comparison goes on: it finishes the removals that make room.
    writeErrorLog("Could not note whose the downloads are", error);
  }
  const settled = await reconcile(context, onSettled);
  // Native could not be asked: nothing ended, but the titles carried over are there to show.
  onSettled(settled ?? { finished: [], failed: [] });
}

let lastOpening: Promise<void> = Promise.resolve();

/** One at a time, and none shares the result of another: what ended is told once. */
function open(onSettled: (settled: Settled) => void): void {
  lastOpening = lastOpening
    .then(() => settleDownloads(onSettled))
    .catch((error) => {
      writeErrorLog("Could not settle the downloads", error);
    });
}

/**
 * Stops the downloads of the account that leaves, right away: an opening that waits for its server
 * can take minutes. The next opening waits for it, or it would find them in native still.
 */
function leave(): void {
  const stopping = stopDownloads().catch((error) => {
    writeErrorLog("Could not stop the downloads of an account", error);
  });
  lastOpening = lastOpening.then(() => stopping);
}

/**
 * Settles the downloads at launch, each time the app comes back to the front and when somebody
 * signs in: native goes on without the app, and nobody was there to hear its events. Stops them when
 * the account leaves, whichever way: signed out, refused by the server, or replaced by another.
 *
 * @param onSettled gets what ended meanwhile, after each opening, also when nothing did. Called twice
 * when titles are handed over to native: before, so that nothing on screen waits for the server, and
 * after, with what failed then. Also called, with nothing, as soon as an account leaves.
 * @returns what stops it.
 */
export function watchOpenings(
  onSettled: (settled: Settled) => void,
): () => void {
  if (Platform.isTV) return () => {};
  let session: string | undefined;
  let account: string | undefined;
  let wasAway = false;

  const onSessionChange = () => {
    const current = currentSession();
    if (current === session) return;
    session = current;
    const userId = current && store.get(userAtom)?.Id;
    if (account && account !== userId) {
      leave();
      // Its cards go now: the next opening can wait minutes for one still asking its server.
      onSettled({ finished: [], failed: [] });
    }
    account = userId;
    if (current) open(onSettled);
  };
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "background") wasAway = true;
    // Not after `inactive` alone, which is a call or the control center on iOS.
    if (state !== "active" || !wasAway) return;
    wasAway = false;
    if (session) open(onSettled);
  });
  const unsubscribes = [
    // Native tells a failure once: one passed over for a record that changed would be lost.
    onNetworkChange((network) => {
      // Whether a cut was recent is told from here: native can take long to answer.
      const heardAt = Date.now();
      onceCompared(() => applyNetwork(network, heardAt));
    }),
    store.sub(apiAtom, onSessionChange),
    store.sub(userAtom, onSessionChange),
  ];
  onSessionChange();
  // Signed out, and not only a session that is still being read: the app was closed before native
  // had let go of everything.
  if (!session && !storage.getString("token")) leave();

  return () => {
    appState.remove();
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

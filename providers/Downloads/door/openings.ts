import { t } from "i18next";
import { AppState, Platform } from "react-native";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { writeErrorLog } from "@/utils/log";
import { store } from "@/utils/store";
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
 * Settles the downloads at launch, each time the app comes back to the front and when somebody
 * signs in: native goes on without the app, and nobody was there to hear its events.
 *
 * @param onSettled gets what ended meanwhile, after each opening, also when nothing did. Called twice
 * when titles are handed over to native: before, so that nothing on screen waits for the server, and
 * after, with what failed then.
 * @returns what stops it.
 */
export function watchOpenings(
  onSettled: (settled: Settled) => void,
): () => void {
  if (Platform.isTV) return () => {};
  let session: string | undefined;
  let wasAway = false;

  const onSessionChange = () => {
    const current = currentSession();
    if (current === session) return;
    session = current;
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

  return () => {
    appState.remove();
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { OFFLINE_PROGRESS_SYNC_TIMEOUT_MS } from "@/constants/Downloads";
import { PLAYBACK_PROGRESS_QUERY_KEYS } from "@/constants/Playback";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { useDownload } from "@/providers/DownloadProvider";
import {
  checkApiReachable,
  useNetworkStatus,
} from "@/providers/NetworkStatusProvider";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import {
  clearOfflineProgress,
  getOfflineProgress,
  isQueuedSave,
  type OfflineProgress,
} from "@/utils/offlineProgressQueue";
import { onAppForeground } from "@/utils/onAppForeground";
import { useTwoWaySync } from "./useTwoWaySync";

/**
 * Pushes the watch progress of downloads watched while the server could not
 * be reached, as soon as it answers again, and takes the server's state for
 * items watched more recently elsewhere (useTwoWaySync decides which side
 * wins).
 *
 * Works from the queue usePlaybackManager fills (utils/offlineProgressQueue):
 * only the signed-in user's own offline progress is sent, so switching
 * accounts never writes one user's progress into another's, and a launch with
 * nothing queued sends nothing.
 *
 * Before this, the reconciliation only ran when a player closed (often still
 * offline, so it did nothing) or on a pull to refresh: progress made on a
 * plane stayed on the phone until the user happened to refresh Home.
 */
export function useOfflineProgressSync() {
  const { serverConnected } = useNetworkStatus();
  const api = useAtomValue(apiAtom);
  const userId = useAtomValue(userAtom)?.Id;
  const { getDownloadedItemById, triggerRefresh } = useDownload();
  const { syncPlaybackStateDetailed } = useTwoWaySync();
  const queryClient = useNetworkAwareQueryClient();

  // The sync reads the api, the user and the connection when it runs, so
  // keep the latest closures instead of re-subscribing on every render.
  const latest = useRef({
    api,
    userId,
    serverConnected,
    getDownloadedItemById,
    syncPlaybackStateDetailed,
    queryClient,
    triggerRefresh,
  });
  latest.current = {
    api,
    userId,
    serverConnected,
    getDownloadedItemById,
    syncPlaybackStateDetailed,
    queryClient,
    triggerRefresh,
  };

  const runningRef = useRef(false);
  // A trigger that arrived mid-run, and whether it asked to probe.
  const rerunRef = useRef<{ probe: boolean } | null>(null);
  const syncRef = useRef<(probe?: boolean) => void>(() => {});

  /**
   * [probe] checks the server even when the last known status says it is
   * unreachable: nothing re-probes it on its own when the app returns to the
   * foreground.
   */
  syncRef.current = (probe = false) => {
    // A trigger while a run is in flight (a quick Wi-Fi to cellular hop) is
    // not dropped: the run goes again once it is done.
    if (runningRef.current) {
      rerunRef.current = { probe: probe || rerunRef.current?.probe === true };
      return;
    }
    const current = latest.current;
    // null is "not probed yet"; false is unreachable.
    if ((current.serverConnected !== true && !probe) || !current.userId) {
      return;
    }
    const user = current.userId;
    const queued = getOfflineProgress(user);
    const ids = Object.keys(queued);
    if (ids.length === 0) return;
    writeToLog("DEBUG", `Offline progress sync: ${ids.length} queued`);

    const only = (keep: string[]): OfflineProgress =>
      Object.fromEntries(keep.map((id) => [id, queued[id]]));

    runningRef.current = true;
    const run = async () => {
      // Dropped with nothing to push: a download deleted since, and local
      // progress saved again since this user's, by another account on the
      // device (downloads carry no owner) or by this one while online. That
      // progress is not this user's to send.
      const stale = ids.filter((id) => {
        const local = current.getDownloadedItemById(id);
        return (
          !local ||
          !isQueuedSave(local.item.UserData?.LastPlayedDate, queued[id])
        );
      });
      const items = ids.filter((id) => !stale.includes(id));
      if (stale.length > 0) clearOfflineProgress(user, only(stale));
      if (items.length === 0) return;

      // serverConnected starts out true before anything was probed.
      if (!(await checkApiReachable(current.api?.basePath))) {
        writeToLog("DEBUG", "Offline progress sync: server not answering yet");
        return;
      }
      // Read again after the probe: the network status, the api and the user
      // may all have changed while it was out.
      const fresh = latest.current;
      // Signed out or switched while the probe was out: not this user's turn.
      if (fresh.userId !== user) return;

      const results = await Promise.allSettled(
        items.map((id) =>
          fresh.syncPlaybackStateDetailed(id, { stamp: queued[id] }),
        ),
      );
      const outcome = (i: number) => {
        const result = results[i];
        return result.status === "fulfilled" ? result.value : "failed";
      };
      // Reconciled, whichever side won, or gone from the server, leaves the
      // queue; a failed one stays for the next attempt. Progress saved again
      // during the sync stays too (clearOfflineProgress compares).
      clearOfflineProgress(
        user,
        only(items.filter((_, i) => outcome(i) !== "failed")),
      );

      const count = (result: string) =>
        items.filter((_, i) => outcome(i) === result).length;
      const pushed = count("pushed");
      writeToLog(
        "DEBUG",
        `Offline progress sync: ${items.map((_, i) => outcome(i)).join(", ")}`,
      );
      if (pushed > 0) {
        writeToLog("INFO", `Synced offline progress of ${pushed} item(s)`);
      }
      // A pull rewrote the downloaded record: cached pages show the old one,
      // and the downloads views read the records directly.
      if (pushed + count("pulled") === 0) return;
      fresh.triggerRefresh();
      await Promise.all(
        PLAYBACK_PROGRESS_QUERY_KEYS.map((queryKey) =>
          fresh.queryClient.invalidateQueries({ queryKey: [...queryKey] }),
        ),
      );
    };

    // A request that never settles (a proxy with no upstream timeout, a
    // half-open connection) must not keep the sync off for the rest of the
    // process: the run is released after a bound, and the next trigger tries
    // again. Pushing an entry twice is harmless, the server takes the same state.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<"timeout">((resolve) => {
      timer = setTimeout(
        () => resolve("timeout"),
        OFFLINE_PROGRESS_SYNC_TIMEOUT_MS,
      );
    });
    Promise.race([run(), bound])
      .then((outcome) => {
        if (outcome === "timeout") {
          writeToLog(
            "WARN",
            "Offline progress sync timed out, retrying on the next trigger",
          );
        }
      })
      .catch((error) => {
        logAndCaptureError("Offline progress sync failed", error);
      })
      .finally(() => {
        clearTimeout(timer);
        runningRef.current = false;
        const rerun = rerunRef.current;
        if (rerun) {
          rerunRef.current = null;
          syncRef.current(rerun.probe);
        }
      });
  };

  // The server answering again, a sign-in (the queue is per user), and the
  // server being set again (the user stays signed in meanwhile).
  const basePath = api?.basePath;
  // biome-ignore lint/correctness/useExhaustiveDependencies(basePath): a change of any of these starts a sync
  // biome-ignore lint/correctness/useExhaustiveDependencies(serverConnected): a change of any of these starts a sync
  // biome-ignore lint/correctness/useExhaustiveDependencies(userId): a change of any of these starts a sync
  useEffect(() => {
    syncRef.current();
  }, [serverConnected, userId, basePath]);

  // A reconnect that happened while the queue was still empty, or one the
  // network events never told us about: probe, whatever the last status.
  useEffect(() => onAppForeground(() => syncRef.current(true)), []);
}

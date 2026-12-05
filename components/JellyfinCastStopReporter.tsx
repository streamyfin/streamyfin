import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import {
  currentCastSession,
  onCastSessionEvent,
  remoteTarget,
  useCastDevice,
  useCastMediaStatus,
} from "@/modules/mpv-player/src/cast";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  receiverNameFor,
  toReceiverDeviceName,
} from "@/utils/cast/jellyfinReceiver";
import { reportOrphanedReceiverStop } from "@/utils/cast/reportOrphanedReceiverStop";
import { logAndCaptureError, writeInfoLog } from "@/utils/log";

interface LastCast {
  deviceId?: string;
  deviceName?: string;
  itemId?: string;
  playSessionId?: string;
  // The session lost its TV: a stop asked since may never have reached it.
  lost?: boolean;
}

/**
 * Mounted once for the whole app: a cast can be stopped from the notification
 * or the native Cast dialog while no casting screen is open. Renders nothing.
 * Once the stop is reported, the pages read the resume point again, as the
 * phone's player has them do when it closes: an item page left open meanwhile
 * still holds the one from before the cast, and its Play would send that.
 */
export function JellyfinCastStopReporter() {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const castDevice = useCastDevice();
  const mediaStatus = useCastMediaStatus();
  // A new function every render: the session listener reads the latest one.
  const refreshProgress = useInvalidatePlaybackProgressCache();
  const refreshProgressRef = useRef(refreshProgress);
  useEffect(() => {
    refreshProgressRef.current = refreshProgress;
  }, [refreshProgress]);

  // The device and media status are already gone by the time the session has
  // ended, so the last values seen are kept for then.
  const lastCast = useRef<LastCast>({});

  useEffect(() => {
    // The same name the cast handed the receiver, after the receiver's cleanup.
    const receiverName = receiverNameFor(castDevice);
    if (receiverName) {
      lastCast.current.deviceName = toReceiverDeviceName(receiverName);
      lastCast.current.deviceId = castDevice?.deviceId;
    }
  }, [castDevice]);

  useEffect(() => {
    const customData = mediaStatus?.mediaInfo?.customData as
      | { itemId?: string; playSessionId?: string }
      | undefined;
    if (customData?.itemId) {
      lastCast.current.itemId = customData.itemId;
      lastCast.current.playSessionId = customData.playSessionId;
    }
  }, [mediaStatus]);

  // One report per TV at most: the connection-loss path waits long enough
  // for the cast or the account to change underneath it, and a switch keeps
  // the check of the TV left running while the next one plays.
  const pendingReports = useRef(
    new Set<{ controller: AbortController; deviceId?: string }>(),
  );

  // Cancels the checks of this TV, all of them when it is unknown: a check
  // whose TV is unknown could be this one's.
  const cancelPendingReport = useCallback((deviceId?: string) => {
    for (const pending of pendingReports.current) {
      if (deviceId && pending.deviceId && pending.deviceId !== deviceId) {
        continue;
      }
      pending.controller.abort();
      pendingReports.current.delete(pending);
    }
  }, []);

  // A pending report belongs to the server and account it started with.
  useEffect(
    () => () => cancelPendingReport(),
    [api?.basePath, api?.accessToken, user?.Id, cancelPendingReport],
  );

  useEffect(() => {
    // After a report, which may be what writes the receiver's last position.
    const readResumePointsAgain = () =>
      void refreshProgressRef.current().catch((refreshError) => {
        logAndCaptureError(
          "Cast: reading the resume points again failed",
          refreshError,
        );
      });

    const subscription = onCastSessionEvent(({ event, error, withoutStop }) => {
      // A new cast on the same TV must not be stopped by a check left over from
      // the previous session. A switch starts the next TV's session right after
      // the end of the one left, whose check goes on: the session names its
      // TV only once it has started.
      if (event === "started" || event === "resumed") {
        lastCast.current.lost = false;
        cancelPendingReport(currentCastSession()?.device?.deviceId);
        return;
      }
      if (event === "suspended" || event === "resuming") {
        lastCast.current.lost = true;
        return;
      }
      if (event !== "ended") return;

      const last = lastCast.current;
      lastCast.current = {};
      // Only this TV's: the check of a TV left before it goes on.
      cancelPendingReport(last.deviceId);

      if (!api?.accessToken || !user?.Id || !last.deviceName || !last.itemId) {
        return;
      }

      // A switch stops the receiver app of the TV it leaves, though that end
      // comes with an error (2155 on Android): once the target is another TV,
      // the TV left is closed. Its report then needs no wait, nor the timers
      // Android holds while a screen covers the app, as the Cast controls a
      // Play opens do. A lost session's TV may play on: it keeps the check.
      const target = remoteTarget();
      const leftForAnother =
        !last.lost &&
        !!last.deviceId &&
        (target.state === "connecting" || target.state === "connected") &&
        target.target?.kind === "cast" &&
        target.target.id !== last.deviceId;

      const controller = new AbortController();
      const pending = { controller, deviceId: last.deviceId };
      pendingReports.current.add(pending);

      reportOrphanedReceiverStop({
        api,
        userId: user.Id,
        deviceName: last.deviceName,
        // The module leaves `error` out for a stop, which closes the receiver
        // app, and for a disconnect without stop, which closes it only when
        // this session launched it: that one and any error may leave the TV
        // playing, so the report first checks that the receiver went quiet.
        receiverClosed: (!error && !withoutStop) || leftForAnother,
        itemId: last.itemId,
        playSessionId: last.playSessionId,
        signal: controller.signal,
        // A Play on a page during the check that follows would send the resume point from before the cast.
        onFirstCheck: readResumePointsAgain,
      })
        .then((reported) => {
          if (reported) {
            writeInfoLog(
              `Cast: reported the stop the receiver "${last.deviceName}" could not`,
            );
          }
        })
        .catch((reportError) => {
          logAndCaptureError(
            "Cast: reporting the receiver stop failed",
            reportError,
          );
        })
        .finally(() => {
          pendingReports.current.delete(pending);
          readResumePointsAgain();
        });
    });

    return () => subscription.remove();
  }, [api, user, cancelPendingReport]);

  return null;
}

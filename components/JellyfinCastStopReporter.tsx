import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import {
  RECEIVER_CLOSED_STOP_GRACE_MS,
  RECEIVER_STATUS_TIMEOUT_MS,
} from "@/constants/Cast";
import { useInvalidatePlaybackProgressCache } from "@/hooks/useRevalidatePlaybackProgressCache";
import {
  type CastMediaStatus,
  castClientFor,
  currentCastSession,
  onCastMediaStatusChanged,
  onCastSessionEvent,
  onReceiverStopping,
  remoteTarget,
  reportReceiverStopped,
  useCastDevice,
  useCastMediaStatus,
} from "@/modules/mpv-player/src/cast";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { finishedCastItemStep } from "@/utils/cast/finishedCastItem";
import {
  receiverNameFor,
  toReceiverDeviceName,
} from "@/utils/cast/jellyfinReceiver";
import {
  type ReceiverStopStep,
  reportOrphanedReceiverStop,
  watchReceiverStop,
} from "@/utils/cast/reportOrphanedReceiverStop";
import { logAndCaptureError, writeErrorLog, writeInfoLog } from "@/utils/log";
import { onAppForeground } from "@/utils/onAppForeground";

interface LastCast {
  deviceId?: string;
  deviceName?: string;
  itemId?: string;
  playSessionId?: string;
  // The session lost its TV: a stop asked since may never have reached it.
  lost?: boolean;
  // The receiver's last status heard, which a session back from its suspension weighs an empty answer against.
  heard?: CastMediaStatus;
  // The output sheet's Stop stopped its media: when the receiver has had its time to report that stop. A TV picked
  // meanwhile ends the session before then. On performance.now(), which a change of the phone's clock does not move.
  stopWaitedAt?: number;
}

// The item a status names, from the customData the cast handed the receiver.
const noteItem = (last: LastCast, status: CastMediaStatus | null) => {
  const customData = status?.mediaInfo?.customData as
    | { itemId?: string; playSessionId?: string }
    | undefined;
  if (customData?.itemId) {
    // A session can outlive the Stop (iOS refused its end): what plays next on it had no wait.
    if (
      customData.itemId !== last.itemId ||
      customData.playSessionId !== last.playSessionId
    ) {
      last.stopWaitedAt = undefined;
    }
    last.itemId = customData.itemId;
    last.playSessionId = customData.playSessionId;
  }
};

// Two stops for one end read as a double report without the reason the next ones went out.
const STOP_LOG_SUFFIX: Record<ReceiverStopStep, string> = {
  first: "",
  again: ", again after a late report of it",
  last: ", again once it stayed silent",
};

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
    if (mediaStatus) lastCast.current.heard = mediaStatus;
    noteItem(lastCast.current, mediaStatus);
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

  // The check started when the receiver finished an item, and the playback it checks.
  const finishedCheck = useRef<{ key?: string; controller?: AbortController }>(
    {},
  );

  // A pending report belongs to the server and account it started with.
  // biome-ignore lint/correctness/useExhaustiveDependencies(api?.accessToken): cancels when the server or the account changes
  // biome-ignore lint/correctness/useExhaustiveDependencies(api?.basePath): cancels when the server or the account changes
  // biome-ignore lint/correctness/useExhaustiveDependencies(user?.Id): cancels when the server or the account changes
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

    // Reports the stop the receiver may have lost for the last item seen on it, once the server still plays it.
    const reportReceiverStop = (last: LastCast, receiverClosed: boolean) => {
      if (!api?.accessToken || !user?.Id || !last.deviceName || !last.itemId) {
        return;
      }
      const controller = new AbortController();
      const pending = { controller, deviceId: last.deviceId };
      pendingReports.current.add(pending);

      const reported = reportOrphanedReceiverStop({
        api,
        userId: user.Id,
        deviceName: last.deviceName,
        receiverClosed,
        stopWaited:
          last.stopWaitedAt !== undefined &&
          performance.now() >= last.stopWaitedAt,
        itemId: last.itemId,
        playSessionId: last.playSessionId,
        signal: controller.signal,
        // A Play on a page during the check that follows would send the resume point from before the cast.
        onFirstCheck: readResumePointsAgain,
        // Written as it goes through, beside the server's line: the looks after a stop take 20 s. The TV's name, which
        // its owner gave it, stays in the local data: the line itself is a Sentry breadcrumb.
        onStop: (which) =>
          writeInfoLog(
            `Cast: reported the stop the receiver could not${STOP_LOG_SUFFIX[which]}`,
            { receiver: last.deviceName },
          ),
      })
        .catch((reportError) => {
          logAndCaptureError(
            "Cast: reporting the receiver stop failed",
            reportError,
          );
          // A check that failed was not made: the end heard again can start it anew.
          controller.abort();
          return false;
        })
        .finally(() => pendingReports.current.delete(pending));
      return { controller, reported };
    };

    // The receiver's own stop of its last item does not reach the server (see finishedCastItemStep): the phone
    // checks for it while the session goes on, the end of the session cancelling that check for its own.
    const onStatus = (
      status: CastMediaStatus | null,
      heardBeforeReturn?: CastMediaStatus,
    ) => {
      // Before the render that names it: an item whose end is the first status heard of it would check the one before.
      noteItem(lastCast.current, status);
      // A check cancelled before it ran (the session back, the server's address or the account changed) was not made.
      if (finishedCheck.current.controller?.signal.aborted) {
        finishedCheck.current = {};
      }
      const step = finishedCastItemStep(
        status,
        lastCast.current,
        finishedCheck.current.key,
        heardBeforeReturn,
      );
      if (step.action === "none") return;
      finishedCheck.current.controller?.abort();
      finishedCheck.current = {};
      if (step.action === "cancel") return;

      const last = { ...lastCast.current };
      const check = reportReceiverStop(last, false);
      if (!check) return;
      writeInfoLog(
        "Cast: the receiver finished its item, checking the server took its stop",
        { receiver: last.deviceName },
      );
      finishedCheck.current = { key: step.key, controller: check.controller };
      void check.reported.then((stopped) => {
        if (stopped) readResumePointsAgain();
      });
    };
    const statusSubscription = onCastMediaStatusChanged(onStatus);

    // iOS suspends the session in the background: an end the receiver reports then reaches no one, and is not told
    // again once the session is back. The receiver is asked on the way back, the app in the foreground or its session
    // resumed; an end whose check already started keeps that one. Release builds write no native line: the app's
    // log says what the way back found and heard.
    let mounted = true;
    // One ask at a time: the SDK replaces a status request still in flight with the next one, which alone hears the
    // receiver. A way back while one is out joins it, and the session's return makes it the session's.
    let askOut: { sessionId: string; from: "app" | "session" } | undefined;
    const askStatusAgain = (from: "app" | "session") => {
      const session = currentCastSession();
      const joins = !!session && askOut?.sessionId === session.id;
      // A suspended session has no client to answer: its return asks.
      const waits = from === "app" && !!session && !!lastCast.current.lost;
      if (from === "app" && (session || lastCast.current.deviceName)) {
        const found = !session
          ? "no session"
          : waits
            ? "its session suspended, asking once it resumes"
            : joins
              ? "its session, its status already asked"
              : "its session, asking its status";
        writeInfoLog(`Cast: the app came back with ${found}`);
      }
      if (!session || waits) return;
      if (askOut && joins) {
        if (from === "session") askOut.from = "session";
        return;
      }
      const ask = { sessionId: session.id, from };
      askOut = ask;
      const askedAt = Date.now();
      void castClientFor(session)
        .requestMediaStatus(RECEIVER_STATUS_TIMEOUT_MS)
        .then((status) => {
          if (!mounted) return;
          // Unanswered, the record is the report held from before: no news.
          const fresh =
            status && "playerState" in status && status.fresh ? status : null;
          const heard = !status
            ? "no media"
            : fresh
              ? `${fresh.playerState} (${fresh.idleReason ?? "none"})`
              : "no answer";
          // The time tells an ask unanswered at once from one that waited its whole bound.
          writeInfoLog(
            `Cast: asked the receiver its status again as the ${ask.from} came back: ${heard} in ${Date.now() - askedAt} ms`,
          );
          if (fresh) {
            onStatus(fresh);
          } else if (!status && ask.from === "session") {
            // The receiver drops its media session once its item finished; only a session back from its suspension
            // missed that end, the app's return without one hears an end as it comes.
            onStatus(null, lastCast.current.heard);
          }
        })
        .catch((error) => {
          writeErrorLog("Cast: asking the receiver its status again", error);
        })
        .finally(() => {
          if (askOut === ask) askOut = undefined;
        });
    };
    const stopForeground = onAppForeground(() => askStatusAgain("app"));

    // The output sheet's Stop stopped the receiver's media and keeps its app open until the server has the receiver's
    // own stop, which only JS can read: closing it first dropped that stop on the Google TV Streamer (bench, 15/12).
    // The session's end stops the watch, and the native wait bounds it.
    let stopWatch: AbortController | undefined;
    const stopWatchSubscription = onReceiverStopping((deviceId) => {
      const last = lastCast.current;
      if (
        deviceId !== last.deviceId ||
        !api?.accessToken ||
        !user?.Id ||
        !last.deviceName ||
        !last.itemId
      ) {
        return;
      }
      last.stopWaitedAt = performance.now() + RECEIVER_CLOSED_STOP_GRACE_MS;
      stopWatch?.abort();
      const watch = new AbortController();
      stopWatch = watch;
      void watchReceiverStop({
        api,
        userId: user.Id,
        deviceName: last.deviceName,
        itemId: last.itemId,
        signal: watch.signal,
      })
        .then((stopped) => {
          if (!stopped || watch.signal.aborted) return;
          // Gone once another playback started meanwhile.
          if (last.stopWaitedAt !== undefined) {
            last.stopWaitedAt = performance.now();
          }
          writeInfoLog("Cast: the server has the receiver's stop, closing it");
          return reportReceiverStopped(deviceId);
        })
        .catch((error) => {
          writeErrorLog(
            "Cast: watching the server for the receiver's stop",
            error,
          );
        });
    });

    const subscription = onCastSessionEvent(({ event, error, withoutStop }) => {
      if (
        event === "suspended" ||
        event === "resuming" ||
        event === "resumed"
      ) {
        writeInfoLog(`Cast: session ${event}`);
      }
      // A new cast on the same TV must not be stopped by a check left over from
      // the previous session. A switch starts the next TV's session right after
      // the end of the one left, whose check goes on: the session names its
      // TV only once it has started.
      if (event === "started" || event === "resumed") {
        lastCast.current.lost = false;
        cancelPendingReport(currentCastSession()?.device?.deviceId);
        if (event === "resumed") askStatusAgain("session");
        return;
      }
      if (event === "suspended" || event === "resuming") {
        lastCast.current.lost = true;
        // An ask still out belongs to the connection suspended, which answers nothing: the session's return asks anew.
        askOut = undefined;
        return;
      }
      if (event !== "ended") return;
      stopWatch?.abort();
      stopWatch = undefined;

      const last = lastCast.current;
      lastCast.current = {};
      // Only this TV's: the check of a TV left before it goes on.
      cancelPendingReport(last.deviceId);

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

      void reportReceiverStop(
        last,
        // The module leaves `error` out for a stop, which closes the receiver
        // app, and for a disconnect without stop, which closes it only when
        // this session launched it: that one and any error may leave the TV
        // playing, so the report first checks that the receiver went quiet.
        (!error && !withoutStop) || leftForAnother,
      )?.reported.then(() => readResumePointsAgain());
    });

    return () => {
      mounted = false;
      subscription.remove();
      statusSubscription.remove();
      stopWatchSubscription.remove();
      stopWatch?.abort();
      stopForeground();
    };
  }, [api, user, cancelPendingReport]);

  return null;
}

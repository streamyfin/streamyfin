import type { Api } from "@jellyfin/sdk";
import type { SessionInfoDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api/session-api";
import {
  JELLYFIN_RECEIVER_CLIENT,
  RECEIVER_CLOSED_STOP_GRACE_MS,
  RECEIVER_LIVENESS_WINDOW_MS,
  RECEIVER_SESSION_WINDOW_SECONDS,
  RECEIVER_STOP_GRACE_MS,
  RECEIVER_STOP_POLL_MS,
  RECEIVER_STOP_RECHECK_LATEST_MS,
  RECEIVER_STOP_RECHECK_MS,
  RECEIVER_STOP_WATCH_MS,
} from "@/constants/Cast";
import { getJellyfinHeaders } from "@/utils/customHeaders";
import { writeErrorLog } from "@/utils/log";
import { msToTicks } from "@/utils/time";

/**
 * A receiver whose stop never reaches the server leaves its item "playing"
 * there until the server's idle check gives up, 5 to 10 minutes later, and the
 * dashboard card freezes on it. Ending the Cast session from the phone closes
 * the receiver app outright. Streamyfin's receiver reports its stop as the app
 * closes on the Chromecast, but not on the Google TV Streamer, whose runtime
 * drops the receiver's page at once (bench, 15/12: 20 stops out of 20 on each
 * TV); Jellyfin's receiver only reports it once an item finishes. So the output
 * sheet's Stop stops the media first, a stop Streamyfin's receiver reports on
 * both TVs, and closes the app once the server has it or the Cast port's wait
 * is over. The SDK's own controls, the notification among them, and a switch
 * still close the app outright, and a TV that lost its power or its network
 * says nothing at all.
 *
 * So once a session has ended, the phone reports the stop on the receiver's
 * behalf if the server still has it playing, after leaving a closed receiver
 * the time to report it first, unless the Stop already did.
 */

/** Which stop of a check went through: see `onStop`. */
export type ReceiverStopStep = "first" | "again" | "last";

export interface EndedReceiverSession {
  api: Api;
  userId: string;
  deviceName: string;
  /**
   * True when the receiver app is known to be closed, so a session still
   * playing once its grace is over is one it did not stop: the session ended
   * with no error, which the Cast module reports only when casting was stopped,
   * or a switch to another TV ended it, which stops the TV left though that end
   * comes with an error. False on a connection loss, where the TV may still be
   * playing.
   */
  receiverClosed: boolean;
  /**
   * The output sheet's Stop stopped the receiver's media first and left the
   * receiver the Cast port's wait (6 s) to report that stop before it closed
   * the app: a closed receiver then gets no grace on top.
   */
  stopWaited?: boolean;
  /**
   * A closed receiver can still have a progress report on its way, which the
   * server takes after the stop and plays the session on from, so the server
   * is checked once more a few seconds on. Called once the first check is
   * done, before that wait.
   */
  onFirstCheck?: () => void;
  /**
   * Called as each stop goes through, as the looks that follow a stop take 20 s: "first", then "again" for the
   * recheck's once a late report played the session on, "last" for the last look's once it stayed silent.
   */
  onStop?: (which: ReceiverStopStep) => void;
  /**
   * The item the phone last saw the receiver play, from its media customData.
   * Only that playback gets stopped: anything else on the receiver was started
   * after this session.
   */
  itemId: string;
  playSessionId?: string;
  /** Aborted when a new Cast session starts on the same TV, or the user or server changes. */
  signal?: AbortSignal;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** The receiver's session on the server while it plays `itemId`: also what the remote player's technical info reads. */
export const findPlayingReceiverSession = async ({
  api,
  userId,
  deviceName,
  itemId,
  signal,
}: Pick<
  EndedReceiverSession,
  "api" | "userId" | "deviceName" | "itemId" | "signal"
>): Promise<SessionInfoDto | undefined> => {
  const { data } = await getSessionApi(api).getSessions(
    { activeWithinSeconds: RECEIVER_SESSION_WINDOW_SECONDS },
    { signal },
  );

  // Admins get every user's sessions back, and two TVs can share a name, so
  // the user has to match as well as the device.
  return data.find(
    (session) =>
      session.Client === JELLYFIN_RECEIVER_CLIENT &&
      session.UserId === userId &&
      session.DeviceName === deviceName &&
      session.NowPlayingItem?.Id === itemId,
  );
};

/**
 * Reads the server while the output sheet's Stop waits on the receiver: true
 * once the receiver's session, seen playing `itemId`, plays it no more, its own
 * stop taken. False when cancelled or past RECEIVER_STOP_WATCH_MS, and when no
 * such session was ever seen: an empty answer from the start tells no stop.
 */
export const watchReceiverStop = async (
  watched: Pick<
    EndedReceiverSession,
    "api" | "userId" | "deviceName" | "itemId" | "signal"
  >,
): Promise<boolean> => {
  // The time runs out during a read as well: a slow server's answer is dropped with it.
  const watch = new AbortController();
  const end = () => watch.abort();
  const timer = setTimeout(end, RECEIVER_STOP_WATCH_MS);
  watched.signal?.addEventListener("abort", end, { once: true });
  if (watched.signal?.aborted) end();
  const { signal } = watch;
  let seenPlaying = false;
  try {
    while (!signal.aborted) {
      const playing = await findPlayingReceiverSession({ ...watched, signal });
      if (signal.aborted) return false;
      if (playing) seenPlaying = true;
      else if (seenPlaying) return true;
      await sleep(RECEIVER_STOP_POLL_MS, signal);
    }
  } catch (error) {
    // A cancelled read rejects on its own; cancelling is not a failure.
    if (signal.aborted) return false;
    throw error;
  } finally {
    clearTimeout(timer);
    watched.signal?.removeEventListener("abort", end);
  }
  return false;
};

/**
 * Resolves the receiver session to stop, or undefined when it reported the
 * stop itself or is still alive.
 */
const findOrphanedReceiverSession = async (
  ended: EndedReceiverSession,
): Promise<SessionInfoDto | undefined> => {
  // The receiver reports its own stop as its app closes, a few seconds on:
  // looking at once found it still playing and stopped it a second time. On
  // Android this wait sits frozen while the app is in the background (a stop
  // from the notification, an app left right after): the look then comes once
  // the app is back, and a TV whose receiver says nothing keeps its session
  // playing on the server until then. A Stop that waited gave it that time.
  if (ended.receiverClosed) {
    if (!ended.stopWaited) {
      await sleep(RECEIVER_CLOSED_STOP_GRACE_MS, ended.signal);
      if (ended.signal?.aborted) return undefined;
    }
    return findPlayingReceiverSession(ended);
  }

  await sleep(RECEIVER_STOP_GRACE_MS, ended.signal);
  if (ended.signal?.aborted) return undefined;
  const before = await findPlayingReceiverSession(ended);
  if (!before) return undefined;

  // A paused receiver stops reporting progress whether it is alive or not, so
  // there is nothing left to tell the two apart: leave it to the server's own
  // idle check rather than risk cutting a live playback.
  if (before.PlayState?.IsPaused || !before.LastPlaybackCheckIn) {
    return undefined;
  }

  await sleep(RECEIVER_LIVENESS_WINDOW_MS, ended.signal);
  if (ended.signal?.aborted) return undefined;
  const after = await findPlayingReceiverSession(ended);
  const stillCheckingIn =
    !after ||
    after.Id !== before.Id ||
    after.LastPlaybackCheckIn !== before.LastPlaybackCheckIn;

  return stillCheckingIn ? undefined : after;
};

/**
 * Between two reports of a client, the server moves a playing session's
 * position on by itself, a second every second (SessionInfo's automatic
 * progress), and LastActivityDate with it, while LastPlaybackCheckIn keeps
 * the time of the last report. A receiver stalled in buffering reports
 * nothing, so its position ran on: a Chromecast stuck at 8:46 was reported
 * stopped 171 s further. The gap between the two dates is what the server
 * added; the receiver reports every 5 s or so while it plays, so the position
 * kept errs a few seconds early at most. Jellyfin's own idle cleanup stops a
 * session at the reported position for the same reason.
 */
const lastReportedPositionTicks = (
  session: SessionInfoDto,
): number | undefined => {
  const position = session.PlayState?.PositionTicks ?? undefined;
  // The server does not move a paused session on.
  if (position === undefined || session.PlayState?.IsPaused) return position;

  const checkIn = Date.parse(session.LastPlaybackCheckIn ?? "");
  const activity = Date.parse(session.LastActivityDate ?? "");
  if (Number.isNaN(checkIn) || Number.isNaN(activity)) return position;

  const added = msToTicks(Math.max(0, activity - checkIn));
  // The server refuses a negative position.
  return Math.max(0, position - added);
};

/**
 * Written the way the receiver identifies itself, so the server resolves it to
 * the receiver's own session. The server lets a "Chromecast" client share a
 * token without rewriting the token's device, so this leaves the phone's
 * device record alone.
 */
const receiverAuthorization = (session: SessionInfoDto, token: string) =>
  `MediaBrowser Client="${JELLYFIN_RECEIVER_CLIENT}", Device="${encodeURIComponent(
    session.DeviceName ?? "",
  )}", DeviceId="${encodeURIComponent(
    session.DeviceId ?? "",
  )}", Version="${encodeURIComponent(
    session.ApplicationVersion ?? "",
  )}", Token="${token}"`;

/**
 * Returns true when a stop was reported, false when there was nothing to do
 * (the receiver reported it, moved on, is still alive, or the check was
 * cancelled).
 */
export const reportOrphanedReceiverStop = async (
  ended: EndedReceiverSession,
): Promise<boolean> => {
  try {
    return await reportStop(ended);
  } catch (error) {
    // A cancelled request rejects on its own; cancelling is not a failure.
    if (ended.signal?.aborted) return false;
    throw error;
  }
};

const reportStop = async (ended: EndedReceiverSession): Promise<boolean> => {
  if (!ended.api.accessToken) return false;

  const orphan = await findOrphanedReceiverSession(ended);
  // From the stop, past a closed receiver's grace.
  const since = Date.now();
  const reported = await stopSession(ended, orphan);
  if (reported) ended.onStop?.("first");
  // A receiver that may still play is only stopped once it went quiet: no report of it is left on its way.
  if (!ended.receiverClosed) return reported;
  ended.onFirstCheck?.();

  // Once, whether this stop or the TV's own went first: the report that plays it on can follow either.
  await sleep(RECEIVER_STOP_RECHECK_MS, ended.signal);
  const late = () => Date.now() - since > RECEIVER_STOP_RECHECK_LATEST_MS;
  if (ended.signal?.aborted || late()) return reported;
  const again = await findPlayingReceiverSession(ended);
  // The stop before it let go of the live stream already; by now the TV may
  // play a new cast of that channel from another device, whose stream this
  // would close. Found past the limit, it may even be a new cast of that item:
  // that one is only stopped once it stays silent, below.
  const stoppedAgain = !late() && (await stopSession(ended, again, false));
  if (stoppedAgain) ended.onStop?.("again");
  if (ended.signal?.aborted) return reported || stoppedAgain;
  // Without the time of its last report, a session that plays on by itself cannot be told from one that reports.
  if (again && !again.LastPlaybackCheckIn) return reported || stoppedAgain;

  // A slow server can finish that late report after the recheck or after this stop, and play the session on with no
  // report since (beta, 03/12). Once a report would have come, only that same silent session is stopped. Out at the
  // recheck, the session the late report may still bring back is looked for a window later first.
  try {
    let seen = again;
    if (!seen) {
      await sleep(RECEIVER_LIVENESS_WINDOW_MS, ended.signal);
      if (ended.signal?.aborted) return reported;
      seen = await findPlayingReceiverSession(ended);
      if (!seen?.LastPlaybackCheckIn) return reported;
    }
    await sleep(RECEIVER_LIVENESS_WINDOW_MS, ended.signal);
    if (ended.signal?.aborted) return reported || stoppedAgain;
    const revived = await findPlayingReceiverSession(ended);
    // A paused receiver reports nothing, alive or not: left to the server's own idle check, as above.
    const silent =
      !revived?.PlayState?.IsPaused &&
      revived?.Id === seen.Id &&
      revived?.LastPlaybackCheckIn === seen.LastPlaybackCheckIn;
    const stoppedLast = await stopSession(
      ended,
      silent ? revived : undefined,
      false,
    );
    if (stoppedLast) ended.onStop?.("last");
    return reported || stoppedAgain || stoppedLast;
  } catch (error) {
    // The stops that went through stay reported: this last look failing does not undo them.
    if (!ended.signal?.aborted)
      writeErrorLog("Cast: the last look at a stopped receiver failed", error);
    return reported || stoppedAgain;
  }
};

const stopSession = async (
  ended: EndedReceiverSession,
  session: SessionInfoDto | undefined,
  closeLiveStream = true,
): Promise<boolean> => {
  const { api, playSessionId, signal } = ended;
  if (!session || signal?.aborted) return false;

  // Plain fetch rather than api.axiosInstance: a 401 there would sign the user
  // out, and this request speaks for the receiver, not for the app.
  const gatewayHeaders = Object.fromEntries(
    Object.entries(getJellyfinHeaders(api.basePath)).filter(
      ([key]) => key.toLowerCase() !== "authorization",
    ),
  );

  const response = await fetch(`${api.basePath}/Sessions/Playing/Stopped`, {
    method: "POST",
    signal,
    headers: {
      ...gatewayHeaders,
      "Content-Type": "application/json",
      Authorization: receiverAuthorization(session, api.accessToken),
    },
    body: JSON.stringify({
      ItemId: session.NowPlayingItem?.Id,
      MediaSourceId: session.PlayState?.MediaSourceId ?? undefined,
      PositionTicks: lastReportedPositionTicks(session),
      // A live stream stays open on the server, its tuner held, until a stop names it.
      LiveStreamId: closeLiveStream
        ? (session.PlayState?.LiveStreamId ?? undefined)
        : undefined,
      // Lets the server kill the receiver's transcode right away.
      PlaySessionId: playSessionId,
    }),
  });

  if (!response.ok) {
    throw new Error(`Reporting the receiver stop failed: ${response.status}`);
  }

  return true;
};

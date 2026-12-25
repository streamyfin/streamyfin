import {
  DOWNLOAD_LANE_LIMITS,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import type {
  DownloadRecord,
  DownloadRequest,
  DownloadRequestKind,
} from "../store/types";
import { engineResume } from "./resume";
import type { DownloadLane, NetworkAccess } from "./types";

const LANE_OF_KIND: Record<DownloadRequestKind, DownloadLane> = {
  movie: "video",
  episode: "video",
  season: "video",
  "series-rule": "video",
  // Music. What a request for a video wants stays a video, even when a playlist holds it too.
  album: "audio",
  playlist: "audio",
  track: "audio",
  book: "audio",
  cache: "cache",
};

/**
 * The lane of a title, from the requests that want it. Playback comes first: a track that an
 * album wants and that is about to play must not wait for the album's turn.
 */
export function laneFor(requests: DownloadRequest[]): DownloadLane {
  const lanes = requests.map(({ kind }) => LANE_OF_KIND[kind]);
  if (lanes.includes("cache")) return "cache";
  return lanes.includes("video") ? "video" : "audio";
}

/**
 * The connection a title waits for, or undefined when it can run now. What playback caches ahead
 * is part of playback, which plays on any network.
 */
export function missingNetwork(
  requests: DownloadRequest[],
  network: NetworkAccess,
): "network" | "wifi" | undefined {
  if (network === "none") return "network";
  if (network === "unmetered" || laneFor(requests) === "cache")
    return undefined;
  return requests.some(({ allowMetered }) => allowMetered) ? undefined : "wifi";
}

export interface QueueState {
  /** The saved requests that want a record. */
  requestsFor: (record: DownloadRecord) => DownloadRequest[];
  network: NetworkAccess;
  /** The one pause button of the queue. It does not hold the cache lane. */
  paused: boolean;
  now: number;
}

/**
 * The records to start now, in order, for the room their lanes have left.
 *
 * A record between two quick tries, or waiting for space, keeps its turn: the one behind it would
 * meet the same server or the same full disk, and a conversion would download gigabytes to find
 * out. Once the quick tries are over it goes behind the queue, since its server may be the only
 * one that is down. One that waits for a network gives its turn up at once, so that a download
 * allowed on mobile data passes.
 */
export function recordsToStart(
  records: DownloadRecord[],
  { requestsFor, network, paused, now }: QueueState,
): DownloadRecord[] {
  const free: Record<DownloadLane, number> = { ...DOWNLOAD_LANE_LIMITS };
  const due: DownloadRecord[] = [];
  const held: DownloadRecord[] = [];
  const queued: DownloadRecord[] = [];
  const overdue: DownloadRecord[] = [];
  const retryAt = (record: DownloadRecord) => engineResume(record).retryAt ?? 0;

  for (const record of records) {
    // About to be removed. It has no lane, and must not take the turn of one that is wanted.
    if (requestsFor(record).length === 0) continue;
    if (record.state === "running") free[laneFor(requestsFor(record))] -= 1;
    else if (record.state === "queued") queued.push(record);
    else if (record.state !== "waiting") continue;
    else if (record.waitReason === "space") held.push(record);
    else if (record.waitReason === "server") {
      const wait = retryAt(record) - now;
      // No wait is longer than the interval, unless the clock went back since it was set.
      const isDue = wait <= 0 || wait > DOWNLOAD_RETRY_INTERVAL_MS;
      const keepsItsTurn =
        engineResume(record).tries <= DOWNLOAD_RETRY_DELAYS_MS.length;
      if (!keepsItsTurn) {
        if (isDue) overdue.push(record);
      } else if (isDue) due.push(record);
      // Its next try could not run on this network, so there is no turn to keep.
      else if (!missingNetwork(requestsFor(record), network)) held.push(record);
    }
  }

  const starting: DownloadRecord[] = [];
  const startWhatFits = (list: DownloadRecord[]) => {
    for (const record of list) {
      const requests = requestsFor(record);
      const lane = laneFor(requests);
      if (
        free[lane] <= 0 ||
        (paused && lane !== "cache") ||
        missingNetwork(requests, network)
      ) {
        continue;
      }
      free[lane] -= 1;
      starting.push(record);
    }
  };
  const byAge = (a: DownloadRecord, b: DownloadRecord) =>
    a.createdAt - b.createdAt;

  startWhatFits(due.sort(byAge));
  for (const record of held) free[laneFor(requestsFor(record))] -= 1;
  startWhatFits(queued.sort(byAge));
  // The longest wait first, so that a few slow failures cannot take every turn.
  startWhatFits(overdue.sort((a, b) => retryAt(a) - retryAt(b)));
  return starting;
}

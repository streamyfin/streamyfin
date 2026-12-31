import { BITRATES } from "@/constants/Playback";
import { getRequest, listRecords } from "../store/store";
import type { DownloadRecord, DownloadRecordState } from "../store/types";
import type { JobStatus } from "../types";
import { isOfAccount } from "./context";
import { cancelEach } from "./door";
import { isInQueue } from "./nativeQueue";
import { currentDoorContext } from "./openings";
import { getTransfer } from "./transferStore";

/** A card knows neither a wait nor a pause: both read as a title in line. */
const CARD_STATUS: Record<DownloadRecordState, JobStatus["status"]> = {
  queued: "queued",
  running: "downloading",
  waiting: "queued",
  paused: "queued",
  failed: "error",
  done: "completed",
};

function askedBitrate({ wantedBy }: DownloadRecord): JobStatus["maxBitrate"] {
  const value = wantedBy.flatMap((id) => getRequest(id) ?? [])[0]?.quality
    ?.bitrate;
  return (
    BITRATES.find((bitrate) => bitrate.value === value) ?? {
      key: String(value),
      value,
    }
  );
}

/** A record as the cards read it. Undefined for one that does not say what it downloads. */
export function toJobStatus(record: DownloadRecord): JobStatus | undefined {
  const { itemId, media, state } = record;
  if (!media) return undefined;
  const transfer = getTransfer(record.id);
  return {
    id: itemId,
    itemId,
    inputUrl: transfer?.url ?? "",
    deviceId: transfer?.deviceId ?? "",
    item: media.item,
    mediaSource: media.mediaSource,
    maxBitrate: transfer?.maxBitrate ?? askedBitrate(record),
    status: CARD_STATUS[state],
    progress: 0,
    bytesDownloaded: 0,
    // Its own times are of no use here: a stall is counted from this one until the first byte.
    timestamp: new Date(),
    trickPlayData: media.trickPlayData,
    introSegments: media.introSegments,
    creditSegments: media.creditSegments,
    recapSegments: media.recapSegments,
    commercialSegments: media.commercialSegments,
    previewSegments: media.previewSegments,
    audioStreamIndex: media.userData?.audioStreamIndex,
    subtitleStreamIndex: media.userData?.subtitleStreamIndex,
  };
}

/** Whether the title is still to come: in line, running, waiting or paused. */
export const isOnItsWay = (record: DownloadRecord): boolean =>
  isInQueue(record) || record.state === "paused";

const isOurs = (record: DownloadRecord): boolean =>
  isOfAccount(record, currentDoorContext());

/** The titles still to come of the accounts that are not signed in. They have no card. */
export const listOfOthers = (): DownloadRecord[] =>
  listRecords().filter((record) => isOnItsWay(record) && !isOurs(record));

/** Gives them up, with the bytes they kept. */
export const cancelOfOthers = (): number => cancelEach(listOfOthers());

/** One that shows how its download ended, for the moment before it leaves the screen. */
export const isOver = ({ status }: JobStatus): boolean =>
  status === "error" || status === "completed";

function refreshed(card: JobStatus, status: JobStatus["status"]): JobStatus {
  if (card.status === status) return card;
  if (status !== "downloading") return { ...card, status };
  // Each try is as fast, and as quiet, as it is itself.
  return {
    ...card,
    status,
    startTime: new Date(),
    lastProgressUpdateTime: undefined,
    speed: undefined,
  };
}

/**
 * The cards of the titles on their way, from the ones on screen: those keep their place and what
 * was measured of their transfer, which the store does not have. The same list when nothing changed.
 */
export function listJobs(onScreen: JobStatus[]): JobStatus[] {
  const onTheirWay = new Map(
    listRecords()
      .filter((record) => isOnItsWay(record) && isOurs(record))
      .map((record) => [record.itemId, record]),
  );
  const jobs = onScreen.flatMap((card) => {
    const record = onTheirWay.get(card.id);
    if (!record) return isOver(card) ? [card] : [];
    onTheirWay.delete(card.id);
    // Asked for again before the card of its last try left.
    if (isOver(card)) return toJobStatus(record) ?? [];
    return refreshed(card, CARD_STATUS[record.state]);
  });
  for (const record of onTheirWay.values()) {
    const job = toJobStatus(record);
    if (job) jobs.push(job);
  }
  const isSame =
    jobs.length === onScreen.length &&
    jobs.every((job, index) => job === onScreen[index]);
  return isSame ? onScreen : jobs;
}

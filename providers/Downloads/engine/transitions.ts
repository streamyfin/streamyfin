import type { DownloadRecord, DownloadRequest } from "../store/types";
import { missingNetwork } from "./lanes";
import { engineResume } from "./resume";
import { failureRule, retryDelayMs, retryLimit } from "./retryPolicy";
import type {
  EngineEvent,
  EngineResume,
  NetworkAccess,
  TransferFailure,
} from "./types";

export interface RecordContext {
  /** The saved requests that want the record. */
  requests: DownloadRequest[];
  /** Read when the event is handled: a transfer often breaks before the system says why. */
  network: NetworkAccess;
  /** Whether the server converts the file. Such a transfer has no byte to resume from. */
  transcoded: boolean;
  now: number;
}

type FailedEvent = Extract<EngineEvent, { type: "failed" }>;

const failureCode = (failure: TransferFailure): string =>
  failure.kind === "http" ? `http_${failure.status}` : failure.kind;

/** A file the server no longer has can only be deleted. */
export const canRetry = ({ state, lastError }: DownloadRecord): boolean =>
  state === "failed" && lastError?.code !== "http_404";

function withResume(
  record: DownloadRecord,
  changes: Partial<EngineResume>,
): DownloadRecord {
  return { ...record, resume: { ...engineResume(record), ...changes } };
}

/** Notes where the transfer stopped. New ground clears the failures: they are not in a row. */
function withKeptBytes(
  record: DownloadRecord,
  bytes: number,
  { transcoded }: RecordContext,
): DownloadRecord {
  const keptBytes = transcoded ? 0 : bytes;
  if (keptBytes <= engineResume(record).reachedBytes) {
    return withResume(record, { keptBytes });
  }
  return withResume(
    { ...record, attempts: 0 },
    { keptBytes, reachedBytes: keptBytes, tries: 0, freshAddress: undefined },
  );
}

const enqueue = (record: DownloadRecord): DownloadRecord => ({
  ...record,
  state: "queued",
  waitReason: undefined,
});

function retryLater(
  record: DownloadRecord,
  counted: boolean,
  now: number,
): DownloadRecord {
  const { tries } = engineResume(record);
  return withResume(
    {
      ...record,
      state: "waiting",
      waitReason: "server",
      attempts: record.attempts + (counted ? 1 : 0),
    },
    { tries: tries + 1, retryAt: now + retryDelayMs(tries) },
  );
}

function afterFailure(
  running: DownloadRecord,
  { failure, keptBytes }: FailedEvent,
  context: RecordContext,
): DownloadRecord {
  const record: DownloadRecord = {
    ...withKeptBytes(running, keptBytes, context),
    lastError: { code: failureCode(failure), at: context.now },
  };
  const { freshAddress, restarted } = engineResume(record);
  const failed: DownloadRecord = { ...record, state: "failed" };

  switch (failureRule(failure)) {
    case "wait":
    case "count": {
      // Without the network it needs, a transfer cannot do anything but break.
      if (missingNetwork(context.requests, context.network)) {
        return enqueue(record);
      }
      const counted = failureRule(failure) === "count";
      return counted && record.attempts >= retryLimit(context.transcoded)
        ? failed
        : retryLater(record, counted, context.now);
    }
    case "space":
      return { ...record, state: "waiting", waitReason: "space" };
    case "refresh":
      return freshAddress
        ? failed
        : enqueue(withResume(record, { freshAddress: "needed" }));
    case "restart":
      return restarted
        ? withResume(failed, { keptBytes: 0 })
        : enqueue({
            ...record,
            attempts: 0,
            lastError: undefined,
            resume: {
              keptBytes: 0,
              reachedBytes: 0,
              tries: 0,
              restarted: true,
            },
          });
    case "fail":
      return failed;
  }
}

/** The record after an event, or the same object when the event no longer applies to it. */
function transition(
  record: DownloadRecord,
  event: EngineEvent,
  context: RecordContext,
): DownloadRecord {
  const { state, waitReason } = record;
  switch (event.type) {
    case "started": {
      if (state !== "queued" && state !== "waiting") return record;
      const { freshAddress } = engineResume(record);
      return withResume(
        { ...record, state: "running", waitReason: undefined },
        { retryAt: undefined, freshAddress: freshAddress && "tried" },
      );
    }
    case "paused": {
      if (state !== "queued" && state !== "waiting" && state !== "running") {
        return record;
      }
      // Only a running record has a transfer to report on.
      const stopped =
        state === "running"
          ? withKeptBytes(record, event.keptBytes, context)
          : record;
      return withResume(
        { ...stopped, state: "paused", waitReason: undefined },
        { retryAt: undefined },
      );
    }
    case "resumed":
      return state === "paused" ? enqueue(record) : record;
    case "interrupted":
      return state === "running"
        ? enqueue(withKeptBytes(record, event.keptBytes, context))
        : record;
    case "failed":
      return state === "running"
        ? afterFailure(record, event, context)
        : record;
    case "space_freed":
      return state === "waiting" && waitReason === "space"
        ? enqueue(record)
        : record;
    case "retried": {
      if (!canRetry(record)) return record;
      const { keptBytes } = engineResume(record);
      return enqueue({
        ...record,
        attempts: 0,
        lastError: undefined,
        resume: { keptBytes, reachedBytes: keptBytes, tries: 0 },
      });
    }
    case "completed":
      if (state === "done") return record;
      return {
        ...record,
        state: "done",
        waitReason: undefined,
        attempts: 0,
        lastError: undefined,
        resume: undefined,
      };
  }
}

/**
 * Moves a record between the queue and the wait for a network. Call it on every record when the
 * network changes, or when a request does: it returns the same object when there is nothing to do.
 */
export function settleNetwork(
  record: DownloadRecord,
  { requests, network, now }: RecordContext,
): DownloadRecord {
  const { state, waitReason, lastError, attempts } = record;
  const waitsForNetwork =
    state === "waiting" && (waitReason === "network" || waitReason === "wifi");
  const waitsForServer = state === "waiting" && waitReason === "server";
  if (state !== "queued" && !waitsForNetwork && !waitsForServer) return record;

  const missing = missingNetwork(requests, network);
  if (!missing) {
    return waitsForNetwork ? { ...enqueue(record), updatedAt: now } : record;
  }
  if (waitReason === missing) return record;

  const waiting: DownloadRecord = {
    ...record,
    state: "waiting",
    waitReason: missing,
    updatedAt: now,
  };
  if (!waitsForServer) return waiting;
  // The transfer broke, and then the system said the network was gone: that cut was no fault of
  // the server, and it must not cost a conversion its only new try.
  const blamed = lastError?.code === "cut" && attempts > 0;
  return withResume(
    { ...waiting, attempts: blamed ? attempts - 1 : attempts },
    { retryAt: undefined, tries: 0 },
  );
}

/**
 * The record after something happened to it. The record given is never changed, and comes back as
 * is when the event does not apply: the native side can still report on a transfer that was just
 * paused.
 */
export function nextRecord(
  record: DownloadRecord,
  event: EngineEvent,
  context: RecordContext,
): DownloadRecord {
  const next = transition(record, event, context);
  if (next === record) return record;
  return settleNetwork({ ...next, updatedAt: context.now }, context);
}

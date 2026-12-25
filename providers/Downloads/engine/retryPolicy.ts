import {
  DOWNLOAD_CONVERSION_RETRY_LIMIT,
  DOWNLOAD_ORIGINAL_RETRY_LIMIT,
  DOWNLOAD_RETRY_DELAYS_MS,
  DOWNLOAD_RETRY_INTERVAL_MS,
} from "@/constants/Downloads";
import { isGatewayStatus } from "@/utils/errors";
import type { TransferFailure } from "./types";

/**
 * What a failure calls for:
 * - "wait": the server is out of reach or asks for patience. Try again, as long as it takes.
 * - "count": the server was there and the transfer broke. Try again, a limited number of times.
 * - "space": wait for room on the device.
 * - "refresh": try once with the address and headers built again.
 * - "restart": the bytes kept are worthless, start over once.
 * - "fail": trying again would get the same answer.
 */
export type FailureRule =
  | "wait"
  | "count"
  | "space"
  | "refresh"
  | "restart"
  | "fail";

/** Request Timeout, Too Early, Too Many Requests: answers that change by themselves. */
const TRY_LATER_STATUSES = new Set([408, 425, 429]);

function statusRule(status: number): FailureRule {
  if (status === 401 || status === 403) return "refresh";
  // Range Not Satisfiable: the file is now shorter than what is already here.
  if (status === 416) return "restart";
  if (TRY_LATER_STATUSES.has(status) || isGatewayStatus(status)) return "wait";
  // A success is a web page in place of the file: gone once the user signed in to the network.
  if (status >= 200 && status < 300) return "count";
  return status >= 500 ? "count" : "fail";
}

export function failureRule(failure: TransferFailure): FailureRule {
  switch (failure.kind) {
    case "unreachable":
      return "wait";
    case "cut":
    case "incomplete":
      return "count";
    case "http":
      return statusRule(failure.status);
    case "no_space":
      return "space";
    case "file_changed":
      return "restart";
    case "other":
      return "fail";
  }
}

/** New tries in a row before a failure shows. */
export const retryLimit = (transcoded: boolean): number =>
  transcoded ? DOWNLOAD_CONVERSION_RETRY_LIMIT : DOWNLOAD_ORIGINAL_RETRY_LIMIT;

/** How long to wait before the next try, after `tries` of them without progress. */
export const retryDelayMs = (tries: number): number =>
  DOWNLOAD_RETRY_DELAYS_MS[tries] ?? DOWNLOAD_RETRY_INTERVAL_MS;

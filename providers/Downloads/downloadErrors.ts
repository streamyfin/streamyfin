import { isGatewayStatus } from "@/utils/errors";
import type { DownloadRecord } from "./store/types";

/**
 * What to do with a native download error:
 * - "environment": where the user is, their storage, or their server's proxy.
 *   Kept in the local log only.
 * - "report": anything else, with the `detail` to report it under.
 */
export type DownloadErrorClass =
  | { kind: "environment" }
  | { kind: "report"; detail: string };

// Native error payloads are plain strings, so user-environment failures are
// told by keyword: connectivity (walking out of Wi-Fi range is the normal
// downloads scenario), a full disk (NO_SPACE_PATTERN), and a TLS connection
// that broke under the transfer ("Read error: ssl=…: Failure in SSL library,
// usually a protocol error" is Android's wording for a connection cut
// mid-read; a certificate the device does not trust is the server's setup
// either way).
//
// A transfer cut on the way carries none of those words: "stream was reset:
// INTERNAL_ERROR" (Android, the peer or a proxy resetting the HTTP/2 stream),
// "unexpected end of stream" (Android, the connection closed before the body
// ended) and "cannot parse response" (iOS, an answer cut short or mangled).
//
// iOS hands over its errors in the user's language ("impossibile analizzare
// la risposta"), which no list of words covers: only the English wording is
// known here.
//
// "The server sent a web page instead of the file" is Android's wording for what iOS tells as a
// failure with a success status (isOutOfReach).
const ENVIRONMENT_PATTERN =
  /connect|network|internet|offline|time.?out|timed out|unreachable|resolve|dns|route|\bssl\b|\btls\b|handshake|certificate|stream was reset|unexpected end of stream|cannot parse response|sent a web page/i;

const NO_SPACE_PATTERN =
  /no space|enospc|disk full|not enough (?:free )?space|insufficient storage/i;

// The status the server refused the download with: "HTTP error: 500 Internal
// Server Error" on Android, "HTTP error: 500" and "Server responded with HTTP
// 500" on iOS.
const HTTP_STATUS_PATTERN = /\bHTTP(?: error:)? (\d{3})\b/i;

/**
 * The server could not be reached. A failure with a success status is a web page in place of the
 * file: a proxy's sign-in, or the portal of a hotel's Wi-Fi.
 */
const isOutOfReach = (status: number): boolean =>
  isGatewayStatus(status) || (status >= 200 && status < 300);

/**
 * Sorts a native download error the way the same failure is sorted when it
 * comes from axios: a download refused with a status is a request like any
 * other. A gateway status or a web page is the server being unreachable, and
 * a 401 is a session that ended (the app never reports those); every other status is
 * reported, as the status alone: the reason phrase after it differs from one
 * server and one HTTP version to the next, and each wording would otherwise
 * be an issue of its own.
 */
export const classifyDownloadError = (error: string): DownloadErrorClass => {
  const status = Number(HTTP_STATUS_PATTERN.exec(error)?.[1]);
  if (status) {
    if (status === 401 || isOutOfReach(status)) {
      return { kind: "environment" };
    }
    return { kind: "report", detail: `HTTP error: ${status}` };
  }
  if (ENVIRONMENT_PATTERN.test(error) || NO_SPACE_PATTERN.test(error)) {
    return { kind: "environment" };
  }
  return { kind: "report", detail: error };
};

/** Why a download failed, as the user is told: a sentence of home.downloads.failure. */
export type DownloadFailureReason = {
  kind: "conversion" | "refused" | "no_space" | "connection" | "other";
  /** The status the server refused the download with. */
  status?: number;
};

/**
 * Reads a native download error for the user. A gateway status or a web page is the server out of
 * reach, like a dropped connection. A transcoded download the server answers with any other 5xx is
 * one it could not convert (an encoder it lacks, a codec its GPU cannot write), and the original
 * file at Max quality downloads all the same.
 */
export const downloadFailureReason = (
  error: string,
  transcoded: boolean,
): DownloadFailureReason => {
  const status = Number(HTTP_STATUS_PATTERN.exec(error)?.[1]);
  if (status) {
    if (isOutOfReach(status)) {
      return { kind: "connection" };
    }
    if (transcoded && status >= 500) {
      return { kind: "conversion" };
    }
    return { kind: "refused", status };
  }
  if (NO_SPACE_PATTERN.test(error)) {
    return { kind: "no_space" };
  }
  if (ENVIRONMENT_PATTERN.test(error)) {
    return { kind: "connection" };
  }
  return { kind: "other" };
};

/**
 * Why a download whose response ended cleanly is still cut short. A transcode ends where its
 * encoder stopped; the source file itself only stops early when something on the way cut it.
 */
export const cutShortReason = (transcoded: boolean): DownloadFailureReason => ({
  kind: transcoded ? "conversion" : "connection",
});

/** The same for a record that failed while nobody listened: native's sentence is gone by then. */
export function recordFailureReason(
  record: DownloadRecord,
): DownloadFailureReason {
  const transcoded = !!record.media?.mediaSource.TranscodingUrl;
  const code = record.lastError?.code ?? "";
  const status = /^http_(\d+)$/.exec(code)?.[1];
  if (status) return downloadFailureReason(`HTTP error: ${status}`, transcoded);
  switch (code) {
    case "incomplete":
      return cutShortReason(transcoded);
    case "no_space":
      return { kind: "no_space" };
    case "cut":
    case "unreachable":
      return { kind: "connection" };
    default:
      return { kind: "other" };
  }
}

import * as Sentry from "@sentry/react-native";
import { useQuery } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useFocusEffect } from "expo-router";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  MAX_SYSTEM_LOG_LINE_BYTES,
  SYSTEM_LOG_CUT_MARKER,
  UNRENDERABLE_LOG_VALUE,
} from "@/constants/Logs";
import { MAX_SESSION_REPORT_KEYS } from "@/constants/Sentry";
import { write as writeSystemLogLine } from "@/modules/system-log";
import { describeErrorForLog } from "./describeErrorForLog";
import {
  describeHttpError,
  describeHttpResponse,
  isAbortLikeError,
  isEnvironmentError,
  isErrorReported,
  isExpectedError,
  isPlainObject,
  isStaleIdError,
  markErrorReported,
} from "./errors";
import { admitHttpFailure } from "./httpFailureGate";
import {
  type LogEntry,
  type LogLevel,
  readFromLog,
  storeLogEntry,
} from "./logStorage";
import { redactCredentials } from "./redactCredentials";

export type { LogLevel };
export { readFromLog };

const SENTRY_BREADCRUMB_LEVELS: Record<LogLevel, Sentry.SeverityLevel> = {
  INFO: "info",
  WARN: "warning",
  ERROR: "error",
  DEBUG: "debug",
};

const LogContext = createContext<ReturnType<typeof useLogProvider> | null>(
  null,
);
const _DownloadContext = createContext<ReturnType<
  typeof useLogProvider
> | null>(null);

function useLogProvider() {
  const [watchers, setWatchers] = useState(0);
  // gcTime 0 keeps the query out of the persisted cache, and it polls only
  // while the logs page reads it: every fetch emits a cache event, and the
  // persister rewrites the whole cache on each one.
  const { data: logs } = useQuery({
    queryKey: ["logs"],
    queryFn: async () => readFromLog(),
    refetchInterval: 1000,
    gcTime: 0,
    enabled: watchers > 0,
  });

  // Stable, so a consumer's effect does not re-register on every new log.
  const watch = useCallback(() => {
    setWatchers((count) => count + 1);
    return () => setWatchers((count) => count - 1);
  }, []);

  return useMemo(() => ({ logs, watch }), [logs, watch]);
}

// Catch blocks pass whatever they caught as the message and the stored entry
// keeps it as it is, so an object would print as [object Object]; JSON shows
// what the in-app log shows. This runs inside those catch blocks: it cannot
// throw.
const systemLogMessage = (message: unknown): string => {
  if (typeof message === "string") {
    return message;
  }
  try {
    return JSON.stringify(message) ?? UNRENDERABLE_LOG_VALUE;
  } catch {
    return UNRENDERABLE_LOG_VALUE;
  }
};

// What the code point takes in UTF-8. A lone surrogate counts 3, as the
// replacement character it is encoded as.
const utf8Size = (codePoint: number): number => {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
};

const CUT_MARKER_BYTES = [...SYSTEM_LOG_CUT_MARKER].reduce(
  (bytes, char) => bytes + utf8Size(char.codePointAt(0) ?? 0),
  0,
);

// Unified logging counts bytes, so the limit does too. A line past it is cut
// at a code point boundary, never inside a surrogate pair, so that the kept
// text and the marker fit. Counted by hand, as Hermes may lack TextEncoder,
// and no further than the limit: an entry can hold far more than a line.
const cutToSystemLogBytes = (line: string): string => {
  let bytes = 0;
  let keptEnd = 0;
  for (const char of line) {
    bytes += utf8Size(char.codePointAt(0) ?? 0);
    if (bytes > MAX_SYSTEM_LOG_LINE_BYTES) {
      return line.slice(0, keptEnd) + SYSTEM_LOG_CUT_MARKER;
    }
    if (bytes <= MAX_SYSTEM_LOG_LINE_BYTES - CUT_MARKER_BYTES) {
      keptEnd += char.length;
    }
  }
  return line;
};

// The stored entry, already redacted, as one line: what a developer reads in
// Xcode, Console or logcat. A longer line is cut with a marker, not split.
const formatSystemLogLine = (entry: LogEntry): string => {
  const message = systemLogMessage(entry.message);
  const line =
    entry.data === undefined
      ? `[${entry.level}] ${message}`
      : `[${entry.level}] ${message} ${JSON.stringify(entry.data)}`;
  return cutToSystemLogBytes(line);
};

// The logging path is often inside a catch block: this must never throw.
const writeSystemLog = (entry: LogEntry) => {
  try {
    writeSystemLogLine(entry.level, formatSystemLogLine(entry));
  } catch {
    // The system log is a convenience sink; the stored log is the record.
  }
};

// The app log goes to three sinks: MMKV (what Settings → Logs shows), the
// operating system's log (unified logging, logcat: the same redacted text, with
// no capacity limit, so a device log collected afterwards has every line), and
// Sentry as breadcrumbs so crash reports carry the log trail leading up to
// them. The Sentry `data` stays local: it can hold raw URLs and payloads the
// URL scrubber wouldn't reach (hosts without a scheme, tokens).
const appendLogEntry = (level: LogLevel, message: string, data?: any) => {
  const entry = storeLogEntry(level, message, data);
  writeSystemLog(entry);

  // Last, and with the entry's copy of the message: the breadcrumb hook scrubs
  // in place, and the caller may have passed an object it still uses.
  Sentry.addBreadcrumb({
    category: "app.log",
    level: SENTRY_BREADCRUMB_LEVELS[level],
    message: entry.message,
  });
};

// Sentry capture is always explicit (logAndCaptureError), never a side
// effect of log level: writeErrorLog has dozens of legacy call sites that
// include routine environmental noise (permission denials, servers without
// the plugin), and a level-triggered capture would silently opt in every
// present and future one of them.
export const writeToLog = (level: LogLevel, message: string, data?: any) => {
  // Callers pass what they caught, as the data or as the message itself: an
  // error is reduced before it is stored, whoever logs it.
  appendLogEntry(
    level,
    reduceErrorsForLog(message) as string,
    reduceErrorsForLog(data),
  );
};

const stringifyErrorValue = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return undefined;
  try {
    // Redacted before the cut: half a secret is no longer recognised after it.
    return redactCredentials(JSON.stringify(value)).slice(0, 500);
  } catch {
    return String(value);
  }
};

// A spread copy of an AxiosError is a plain object that still carries
// isAxiosError and its config, so it counts as the request it is.
const isErrorForLog = (value: unknown): boolean =>
  isAxiosError(value) || value instanceof Error;

// A value that serializes itself is read the way storage's JSON.stringify
// reads it, through its own toJSON: what that leaves out stays out.
const serializedForLog = (value: unknown): unknown =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { toJSON?: unknown }).toJSON === "function"
    ? (value as { toJSON: (key: string) => unknown }).toJSON("")
    : value;

// A caller can wrap what it caught ({ itemId, error }) or list several, so
// the values one level down are reduced too. Only a plain object or an array
// that holds an error is rebuilt: anything else keeps the JSON it already had.
const reduceErrorsForLog = (data: unknown): unknown => {
  // Reading a value can throw (a getter) and the logger must not. The value
  // unreduced is no fallback: it would keep what reduction is there to drop.
  try {
    if (isErrorForLog(data)) return describeErrorForLog(data);
    // An error the wrapper's toJSON hands back is reduced like any other.
    const value = serializedForLog(data);
    if (isErrorForLog(value)) return describeErrorForLog(value);
    if (!Array.isArray(value) && !isPlainObject(value)) return value;
    if (!Object.values(value).some(isErrorForLog)) return value;
    if (Array.isArray(value)) return value.map(describeErrorForLog);
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        describeErrorForLog(entry),
      ]),
    );
  } catch {
    return UNRENDERABLE_LOG_VALUE;
  }
};

// A heap address in a native message ("ssl=0xb400007329635958") is different
// on every run, so a fingerprint that keeps it opens one issue per event. It
// points at nothing anyone can look up, so the message loses it too. Nine hex
// digits and up: a 32-bit error code ("0x80001001") is worth keeping.
const NATIVE_ADDRESS_PATTERN = /\b0x[0-9a-f]{9,16}\b/gi;

/** A native error string with what changes from one run to the next taken out. */
export const normalizeNativeDetail = (detail: string): string =>
  detail.replace(NATIVE_ADDRESS_PATTERN, "0x[addr]");

// One Sentry event per distinct native failure per session. Native errors
// arrive as strings, one per failed job: a queue of 58 episodes refused with
// the same status was 58 events from one user in forty minutes.
const reportedNativeFailures = new Set<string>();

/**
 * Records a failure both in the local log and as a Sentry exception — the
 * ONLY path that turns handled errors into Sentry events. Prefer it over
 * writeErrorLog when the caught error object is available.
 *
 * Every failure reaches the local log. What reaches Sentry is narrower:
 * - expected outcomes, aborted requests and the user's environment (no HTTP
 *   response, a gateway error, a gateway's own refusal or page) are never
 *   sent: an unreachable server is not an app bug
 * - nor is an id the server no longer has, a library renamed or deleted
 *   (isStaleIdError)
 * - an error is sent once, however many layers catch and log it
 * - an HTTP failure is sent once per route and status per session, and one
 *   server failing on every route at once is one event (utils/httpFailureGate)
 * - a native error string is sent once per session
 *
 * `context` is SENT to Sentry (after URL scrubbing), so pass only curated
 * values (codecs, status codes, item IDs) — never raw payloads or settings
 * blobs.
 */
export const logAndCaptureError = (
  message: string,
  error: unknown,
  context?: Record<string, unknown>,
) => {
  appendLogEntry("ERROR", message, reduceErrorsForLog(error));
  // Expected errors (markExpectedError) are user-facing outcomes — a wrong
  // URL, a server that can't satisfy the device profile — logged locally
  // like everything else, but never a Sentry event.
  if (
    isExpectedError(error) ||
    isAbortLikeError(error) ||
    isEnvironmentError(error) ||
    isStaleIdError(error)
  ) {
    return;
  }
  // A 401 is the session ending, on whichever request happened to be in
  // flight: JellyfinProvider's interceptor signs the user out and the login
  // screen says the rest. Or the server refuses what the user may not do,
  // which is no bug either. utils/reportDataError leaves both out the same way.
  if (isAxiosError(error) && error.response?.status === 401) {
    return;
  }
  // The same error object caught by a second layer, or one whose twin the
  // Seerr interceptor already sent: under another message it would be a
  // second issue for the same failure.
  if (isErrorReported(error)) {
    return;
  }
  // If this error is later rethrown into React Query, the global handler in
  // utils/reportDataError.ts must not report it again.
  markErrorReported(error);
  const http = describeHttpError(error);
  if (http && admitHttpFailure(error) !== "report") {
    return;
  }
  let nativeDetail: string | undefined;
  if (!(error instanceof Error)) {
    const detail = stringifyErrorValue(error);
    nativeDetail = detail ? normalizeNativeDetail(detail) : undefined;
    const key = `${message}|${nativeDetail ?? ""}`;
    if (reportedNativeFailures.has(key)) {
      return;
    }
    if (reportedNativeFailures.size < MAX_SESSION_REPORT_KEYS) {
      reportedNativeFailures.add(key);
    }
  }
  Sentry.withScope((scope) => {
    if (context) {
      scope.setContext("details", context);
    }
    if (http) {
      // An AxiosError's stack has no app frames (it is built inside axios),
      // so left to Sentry every HTTP failure in the app lands in ONE issue.
      // Group by what actually separates them: which call failed, to which
      // route, with which status.
      scope.setContext("http", http);
      scope.setContext("http_response", describeHttpResponse(error) ?? null);
      scope.setFingerprint([
        message,
        http.method,
        http.path,
        String(http.status),
      ]);
    }
    if (error instanceof Error) {
      scope.setExtra("log_message", message);
      Sentry.captureException(error);
    } else {
      // Non-Error values (native event strings, rejected payloads) get
      // wrapped in a synthetic Error whose stack points here, so group by
      // log message + detail instead: one issue per distinct failure, not
      // one blob per call site. (Fingerprints are scrubbed like the rest of
      // the event, so URLs in the detail don't fragment grouping.)
      scope.setFingerprint(nativeDetail ? [message, nativeDetail] : [message]);
      Sentry.captureException(
        new Error(nativeDetail ? `${message}: ${nativeDetail}` : message),
      );
    }
  });
};

export const writeInfoLog = (message: string, data?: any) =>
  writeToLog("INFO", message, data);
export const writeErrorLog = (message: string, data?: any) =>
  writeToLog("ERROR", message, data);
export const writeDebugLog = (message: string, data?: any) => {
  if (process.env.EXPO_PUBLIC_WRITE_DEBUG === "1") {
    writeToLog("DEBUG", message, data);
  }
};

export function useLog() {
  const context = useContext(LogContext);
  if (context === null) {
    throw new Error("useLog must be used within a LogProvider");
  }
  const { watch } = context;
  useFocusEffect(useCallback(() => watch(), [watch]));
  return { logs: context.logs };
}

export function LogProvider({ children }: { children: React.ReactNode }) {
  const provider = useLogProvider();

  return <LogContext.Provider value={provider}>{children}</LogContext.Provider>;
}

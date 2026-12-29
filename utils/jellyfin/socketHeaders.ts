import { Platform } from "react-native";

/** A character OkHttp refuses in a header value: anything but tab and printable ASCII. */
const REFUSED_BY_OKHTTP = /[^\t\x20-\x7e]/;

/**
 * `headers` for the session WebSocket, without the values Android cannot send.
 *
 * React Native hands them to OkHttp inside a native method that returns
 * nothing: its refusal has no promise to reject, so it stops the app, and the
 * native crash report, which no scrubber of ours sees, quotes the value. A
 * gateway that wants the header refuses the socket instead, and the app goes
 * without live updates.
 */
export const withoutValuesRefusedBySocket = (
  headers: Record<string, string>,
): Record<string, string> =>
  Platform.OS === "android"
    ? // Not lodash's omitBy: it drops a header called "constructor".
      Object.fromEntries(
        Object.entries(headers).filter(
          ([, value]) => !REFUSED_BY_OKHTTP.test(value),
        ),
      )
    : headers;

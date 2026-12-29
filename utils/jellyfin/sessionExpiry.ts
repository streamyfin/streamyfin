import { type AxiosResponse, isAxiosError } from "axios";

/**
 * Quick Connect's routes, at the end of the path: a server's base path can
 * carry any name, Quick Connect's included.
 */
const QUICK_CONNECT_ROUTE =
  /\/quickconnect\/(?:enabled|initiate|connect|authorize)\/?$/i;

/**
 * A 401 the request's own handler answered, so the token had been accepted: a
 * library the user may not open, an item they may not delete. It says why in
 * JSON. The one for a token that is no longer valid comes before any handler
 * runs, and has no body.
 */
const isRefusal = (response: AxiosResponse): boolean =>
  String(response.headers?.["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase() === "application/json";

/** The path of a request URL, without its query or fragment. */
const pathOf = (url: string) => url.split(/[?#]/)[0];

/**
 * Whether a failed request means the server no longer accepts this session.
 *
 * A 401 does, except one that only refuses this request (see `isRefusal`) and
 * one from Quick Connect: Jellyfin answers an approval with a 401 while Quick
 * Connect is turned off, and the token still works everywhere else.
 */
export const endsSession = (error: unknown): boolean =>
  isAxiosError(error) &&
  error.response?.status === 401 &&
  !isRefusal(error.response) &&
  !QUICK_CONNECT_ROUTE.test(pathOf(error.config?.url ?? ""));

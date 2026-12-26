import omitBy from "lodash/omitBy";

/**
 * Sends a probe with `fetch`, which resolves on the status and headers. axios
 * waits for the whole body, so a server that stalls there looked like one that
 * never answered, and the custom headers went on to http.
 *
 * @throws when no server answered.
 */
export async function fetchProbe(
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> {
  const response = await fetch(url, {
    signal,
    // Never Brotli, which expo/fetch asks for on Android: its decoder waits for
    // 4 KB of body before the status is handed over. A custom header must not
    // bring it back, however its name is spelled.
    headers: {
      ...omitBy(headers, (_, name) => name.toLowerCase() === "accept-encoding"),
      "Accept-Encoding": "gzip",
    },
  });
  // Given an address it cannot parse, iOS looks for a local file instead and
  // answers 404 itself: no server said that.
  if (response.url?.startsWith("file:")) throw new Error("Unreadable address");
  return response;
}

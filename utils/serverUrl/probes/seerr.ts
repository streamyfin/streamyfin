import { redirectedAddress } from "../redirectedAddress";
import type { ServerProbe } from "../types";
import { fetchProbe } from "./fetchProbe";

const STATUS_PATH = "/api/v1/status";

/** The parsed body, or undefined when it is not JSON (a login page). */
const parseJson = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Probe for a Seerr server. `/api/v1/status` is seerr/overseerr
 * specific and unauthenticated, so it both proves reachability and confirms we
 * hit the right service. The minimum-version requirement is enforced at login
 * time (see SeerrApi.test). It is not surfaced here, to keep the field UI clean.
 */
export const seerrProbe: ServerProbe = async (url, signal, headers) => {
  let answered: "refused" | "failed" | undefined;
  let redirectedTo: string | undefined;
  try {
    const statusUrl = `${url}${STATUS_PATH}`;
    const response = await fetchProbe(statusUrl, signal, headers);
    redirectedTo = redirectedAddress(statusUrl, response.url, STATUS_PATH);
    // Set before the body is read: a 200 that never ends has answered too.
    answered = response.ok || response.status >= 500 ? "failed" : "refused";
    if (!response.ok) return { status: "unreachable", answered, redirectedTo };

    const text = await response.text();
    const data = parseJson(text);
    // Android ends a body cut short (aborted, connection lost) with what had
    // arrived, without an error.
    const cutShort =
      data === undefined &&
      !!response.headers.get("content-type")?.includes("json");
    if (signal.aborted || cutShort)
      return { status: "unreachable", answered, redirectedTo };

    // A JSON body carrying version/commitTag identifies a real seerr.
    const looksLikeSeerr =
      !!data &&
      typeof data === "object" &&
      (typeof data.version === "string" || "commitTag" in data);
    if (!looksLikeSeerr) return { status: "wrong-service", redirectedTo };

    return { status: "ok", meta: { version: data.version } };
  } catch {
    return { status: "unreachable", answered, redirectedTo };
  }
};

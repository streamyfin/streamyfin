import type { ServerProbe } from "../types";
import { fetchProbe } from "./fetchProbe";

/**
 * Minimal probe for services without a known/unauthenticated health endpoint
 * (e.g. Marlin Search, Streamystats). Any HTTP response — even 4xx — proves the
 * host is up and speaking HTTP at this protocol/port, which is enough to pick
 * https vs http. It cannot detect a "wrong service".
 */
export const reachabilityProbe: ServerProbe = async (url, signal, headers) => {
  try {
    await fetchProbe(url, signal, headers);
    return { status: "ok" };
  } catch {
    return { status: "unreachable" };
  }
};

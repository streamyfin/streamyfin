import { storage } from "@/utils/mmkv";
import {
  getPreviousServers,
  getServerCustomHeaders,
} from "@/utils/secureCredentials";
import { getServerUrlCandidates } from "@/utils/serverUrl/candidates";
import { store } from "@/utils/store";
import { isOriginAccepted } from "./acceptedOrigins";
import {
  getIntegrationHeaderConfig,
  resolveIntegrationHeaders,
} from "./integrations";
import { normalizeCustomHeaders } from "./normalize";
import { hasHeaders } from "./optionalHeaders";
import { originOf } from "./origins";
import { customHeadersVersionAtom } from "./secureValues";
import type { IntegrationKey } from "./types";
import { isUrlForBaseUrl, normalizeHttpBaseUrl } from "./urlMatching";

/**
 * Resolving headers parses the saved-server list and reads SecureStore (a
 * synchronous Keychain call) once per header. Every image in the app asks for
 * them, so the answers are memoized until the configuration changes — that is
 * exactly what `customHeadersVersionAtom` counts.
 */
const serverHeaderCache = new Map<string, Record<string, string>>();
const integrationHeaderCache = new Map<string, Record<string, string>>();
const acceptedCache = new Map<string, boolean>();
let cachedServerAddresses: string[] | null = null;
let cachedVersion: number | null = null;

function withFreshCaches<T>(read: () => T): T {
  const version = store.get(customHeadersVersionAtom);
  if (version !== cachedVersion) {
    serverHeaderCache.clear();
    integrationHeaderCache.clear();
    acceptedCache.clear();
    cachedServerAddresses = null;
    cachedVersion = version;
  }
  return read();
}

/** Headers configured for a Jellyfin server, ready to put on a request. */
export function getJellyfinHeaders(
  serverUrl?: string | null,
): Record<string, string> {
  if (!serverUrl) return {};

  return withFreshCaches(() => {
    const cached = serverHeaderCache.get(serverUrl);
    if (cached) return cached;

    const headers = normalizeCustomHeaders(getServerCustomHeaders(serverUrl));
    serverHeaderCache.set(serverUrl, headers);
    return headers;
  });
}

const NO_HEADERS: Record<string, string> = {};

/**
 * The headers a self-hosted integration is set to send, wherever they may go,
 * resolving the "use the Jellyfin headers" option against the currently
 * connected server.
 */
function getConfiguredHeaders(
  integrationKey: IntegrationKey,
): Record<string, string> {
  return withFreshCaches(() => {
    // Keyed on the connected server too: a "use the Jellyfin headers"
    // integration resolves against it, and switching servers doesn't touch the
    // header configuration — so nothing else would invalidate this entry.
    const serverUrl = storage.getString("serverUrl");
    const cacheKey = `${integrationKey}\u0000${serverUrl ?? ""}`;
    const cached = integrationHeaderCache.get(cacheKey);
    if (cached) return cached;

    const headers = resolveIntegrationHeaders(
      getIntegrationHeaderConfig(integrationKey),
      () => getJellyfinHeaders(serverUrl),
    );
    integrationHeaderCache.set(cacheKey, headers);
    return headers;
  });
}

/**
 * The headers an integration is sent at `url`: none at an origin the user has
 * not agreed to send them to. They are secrets kept for the whole device,
 * while the address changes with the account and with the plugin's settings.
 */
export function getIntegrationHeaders(
  integrationKey: IntegrationKey,
  url: string,
): Record<string, string> {
  const headers = getConfiguredHeaders(integrationKey);
  if (!hasHeaders(headers)) return headers;

  // Asked for every image Seerr serves, always with the same address.
  const cacheKey = `${integrationKey}\u0000${url}`;
  let accepted = acceptedCache.get(cacheKey);
  if (accepted === undefined) {
    accepted = isOriginAccepted(integrationKey, originOf(url));
    acceptedCache.set(cacheKey, accepted);
  }
  return accepted ? headers : NO_HEADERS;
}

/** The origin of the address in force, when the headers do not go there. */
export function heldBackOrigin(
  integrationKey: IntegrationKey,
  address: string | null | undefined,
): string | null {
  const origin = originOf(address);
  const heldBack =
    origin !== null &&
    hasHeaders(getConfiguredHeaders(integrationKey)) &&
    !isOriginAccepted(integrationKey, origin);
  return heldBack ? origin : null;
}

/**
 * The origin the headers would go to first if this address were tried, when
 * the user has not agreed to it yet. Typed without a scheme, that is https:
 * http is then tried without them.
 */
export function originToAskAbout(
  integrationKey: IntegrationKey,
  typed: string,
): string | null {
  return heldBackOrigin(integrationKey, getServerUrlCandidates(typed)[0]);
}

/**
 * Headers for `url`, but only when it is actually served by the Jellyfin
 * server — an item can carry a poster or stream hosted somewhere else, and
 * those must never receive the proxy credentials.
 *
 * Returns `undefined` (not `{}`) when nothing applies, so call sites can leave
 * their request options untouched.
 */
export function getJellyfinHeadersForUrl(
  url: string | null | undefined,
  serverUrl: string | null | undefined,
): Record<string, string> | undefined {
  if (!url || !serverUrl || !isUrlForBaseUrl(url, serverUrl)) return undefined;

  const headers = getJellyfinHeaders(serverUrl);
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/**
 * Headers for a URL served by any *saved* server. Covers the screens that show
 * server images before a session exists (account pickers, server selection),
 * where there is no connected server to match against.
 */
function getSavedServerHeadersForUrl(
  url: string,
): Record<string, string> | undefined {
  return withFreshCaches(() => {
    // The whole point of this path is URLs that match nothing (TMDB artwork and
    // friends), so the address list is cached too rather than re-parsed per image.
    cachedServerAddresses ??= getPreviousServers().map(
      (server) => server.address,
    );

    const address = cachedServerAddresses.find((candidate) =>
      isUrlForBaseUrl(url, candidate),
    );
    if (!address) return undefined;

    const headers = getJellyfinHeaders(address);
    return Object.keys(headers).length > 0 ? headers : undefined;
  });
}

interface HeadersForUrlOptions {
  jellyfinBaseUrl?: string | null;
  seerrBaseUrl?: string | null;
}

/**
 * Picks the headers for an arbitrary URL by matching it against the configured
 * services. Used for images, which can point at Jellyfin, at Seerr, or at
 * a public host such as TMDB (no headers).
 *
 * Only the most specific match answers: an integration set to "none" sends
 * nothing even when it lives under the Jellyfin host.
 */
export function getHeadersForUrl(
  url: string | null | undefined,
  { jellyfinBaseUrl, seerrBaseUrl }: HeadersForUrlOptions,
): Record<string, string> | undefined {
  if (!url) return undefined;

  const match = [
    jellyfinBaseUrl
      ? {
          baseUrl: jellyfinBaseUrl,
          getHeaders: () => getJellyfinHeaders(jellyfinBaseUrl),
        }
      : null,
    seerrBaseUrl
      ? {
          baseUrl: seerrBaseUrl,
          getHeaders: () => getIntegrationHeaders("seerr", seerrBaseUrl),
        }
      : null,
  ]
    .filter((candidate) => candidate !== null)
    .filter((candidate) => isUrlForBaseUrl(url, candidate.baseUrl))
    .sort(
      (a, b) =>
        normalizeHttpBaseUrl(b.baseUrl).length -
        normalizeHttpBaseUrl(a.baseUrl).length,
    )[0];

  if (match) {
    const headers = match.getHeaders();
    return Object.keys(headers).length > 0 ? headers : undefined;
  }

  return getSavedServerHeadersForUrl(url);
}

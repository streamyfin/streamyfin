import { storage } from "@/utils/mmkv";
import {
  getPreviousServers,
  getServerCustomHeaders,
} from "@/utils/secureCredentials";
import { getServerUrlCandidates } from "@/utils/serverUrl/candidates";
import { store } from "@/utils/store";
import { isOriginAccepted, recordOrigin } from "./acceptedOrigins";
import {
  getIntegrationHeaderConfig,
  resolveIntegrationHeaders,
} from "./integrations";
import { normalizeCustomHeaders } from "./normalize";
import { hasHeaders } from "./optionalHeaders";
import { originOf } from "./origins";
import {
  bumpCustomHeadersVersion,
  customHeadersVersionAtom,
} from "./secureValues";
import type { HeaderSource, IntegrationKey } from "./types";
import { isUrlForBaseUrl, normalizeHttpBaseUrl } from "./urlMatching";

/**
 * Resolving headers parses the saved-server list and reads SecureStore (a
 * synchronous Keychain call) once per header. Every image in the app asks for
 * them, so the answers are memoized until the configuration changes — that is
 * exactly what `customHeadersVersionAtom` counts.
 */
const serverHeaderCache = new Map<string, Record<string, string>>();
interface ConfiguredHeaders {
  readonly source: HeaderSource;
  readonly headers: Record<string, string>;
  /** Whether they may go to an address, by the address. */
  readonly accepted: Map<string, boolean>;
}
const integrationHeaderCache = new Map<string, ConfiguredHeaders>();
let cachedServerAddresses: string[] | null = null;
let cachedVersion: number | null = null;

function withFreshCaches<T>(read: () => T): T {
  const version = store.get(customHeadersVersionAtom);
  if (version !== cachedVersion) {
    serverHeaderCache.clear();
    integrationHeaderCache.clear();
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
): ConfiguredHeaders {
  return withFreshCaches(() => {
    // Keyed on the connected server too: a "use the Jellyfin headers"
    // integration resolves against it, and switching servers doesn't touch the
    // header configuration — so nothing else would invalidate this entry.
    const serverUrl = storage.getString("serverUrl");
    const cacheKey = `${integrationKey}\u0000${serverUrl ?? ""}`;
    const cached = integrationHeaderCache.get(cacheKey);
    if (cached) return cached;

    const config = getIntegrationHeaderConfig(integrationKey);
    const configured: ConfiguredHeaders = {
      source: config.source,
      headers: resolveIntegrationHeaders(config, () =>
        getJellyfinHeaders(serverUrl),
      ),
      accepted: new Map(),
    };
    integrationHeaderCache.set(cacheKey, configured);
    return configured;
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
  const { source, headers, accepted } = getConfiguredHeaders(integrationKey);
  if (!hasHeaders(headers)) return headers;

  // Asked for every image Seerr serves, always with the same address.
  let mayGo = accepted.get(url);
  if (mayGo === undefined) {
    mayGo = isOriginAccepted(integrationKey, source, originOf(url));
    accepted.set(url, mayGo);
  }
  return mayGo ? headers : NO_HEADERS;
}

/** The user agreed to send this integration's headers to this address too. */
export function acceptOrigin(integrationKey: IntegrationKey, url: string) {
  const { source } = getConfiguredHeaders(integrationKey);
  recordOrigin(integrationKey, source, originOf(url), { alone: false });
  bumpCustomHeadersVersion();
}

/** The origin of the address in force, when the headers do not go there. */
export function heldBackOrigin(
  integrationKey: IntegrationKey,
  address: string | null | undefined,
): string | null {
  const origin = originOf(address);
  const { source, headers } = getConfiguredHeaders(integrationKey);
  const heldBack =
    hasHeaders(headers) && !isOriginAccepted(integrationKey, source, origin);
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

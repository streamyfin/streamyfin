import { isHttpUrl } from "@/utils/serverUrl/candidates";
import type { IntegrationKey } from "./types";

/** The setting that holds each integration's address. */
export const INTEGRATION_ADDRESS_KEYS = {
  seerr: "seerrServerUrl",
  streamystats: "streamyStatsServerUrl",
  marlin: "marlinServerUrl",
} as const satisfies Record<IntegrationKey, string>;

/**
 * One origin agreed to, as it is stored. The Jellyfin headers are those of the
 * server connected, which changes with the account: agreed to for that one.
 */
export const agreement = (
  origin: string,
  jellyfinOrigin: string | null,
): string => (jellyfinOrigin ? `${jellyfinOrigin} ${origin}` : origin);

/** MMKV: where an integration's headers may go. An origin is no secret. */
export const acceptedOriginsKey = (integration: IntegrationKey): string =>
  `custom_headers_origins_${integration}`;

/**
 * Scheme, host and port, or null for what is not a full address. Nor is one
 * with a backslash or a space in it: parsers disagree on the host it names, and
 * the one that sends the request is not this one.
 */
export const originOf = (url: string | null | undefined): string | null => {
  const address = url?.trim();
  if (!address || /[\\\s]/.test(address) || !isHttpUrl(address)) return null;
  const { protocol, host } = new URL(address);
  return `${protocol}//${host}`;
};

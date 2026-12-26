import { isHttpUrl } from "@/utils/serverUrl/candidates";
import type { IntegrationKey } from "./types";

/** The setting that holds each integration's address. */
export const INTEGRATION_ADDRESS_KEYS = {
  seerr: "seerrServerUrl",
  streamystats: "streamyStatsServerUrl",
  marlin: "marlinServerUrl",
} as const satisfies Record<IntegrationKey, string>;

/** MMKV: where an integration's headers may go. An origin is no secret. */
export const acceptedOriginsKey = (integration: IntegrationKey): string =>
  `custom_headers_origins_${integration}`;

/** Scheme, host and port, or null for what is not a full address. */
export const originOf = (url: string | null | undefined): string | null => {
  const address = url?.trim();
  if (!address || !isHttpUrl(address)) return null;
  const { protocol, host } = new URL(address);
  return `${protocol}//${host}`;
};

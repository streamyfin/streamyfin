import { storage } from "@/utils/mmkv";
import { acceptedOriginsKey, originOf } from "./origins";
import { bumpCustomHeadersVersion } from "./secureValues";
import type { IntegrationKey } from "./types";

const readOrigins = (integration: IntegrationKey): string[] => {
  try {
    const origins = JSON.parse(
      storage.getString(acceptedOriginsKey(integration)) ?? "[]",
    );
    return Array.isArray(origins) ? origins : [];
  } catch {
    return [];
  }
};

const writeOrigins = (
  integration: IntegrationKey,
  origins: readonly (string | null)[],
) =>
  storage.set(
    acceptedOriginsKey(integration),
    JSON.stringify(origins.filter(Boolean)),
  );

export const isOriginAccepted = (
  integration: IntegrationKey,
  origin: string | null,
): boolean => origin !== null && readOrigins(integration).includes(origin);

/** The user agreed to send this integration's headers to this address too. */
export const acceptOrigin = (integration: IntegrationKey, url: string) => {
  const origin = originOf(url);
  if (isOriginAccepted(integration, origin)) return;
  writeOrigins(integration, [...readOrigins(integration), origin]);
  bumpCustomHeadersVersion();
};

/** New headers were set over this address: no other one was agreed to. */
export const acceptOnlyOrigin = (
  integration: IntegrationKey,
  url: string | null | undefined,
) => writeOrigins(integration, [originOf(url)]);

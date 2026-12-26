import { storage } from "@/utils/mmkv";
import { acceptedOriginsKey, agreement, originOf } from "./origins";
import type { HeaderSource, IntegrationKey } from "./types";

const readAgreements = (integration: IntegrationKey): string[] => {
  try {
    const agreements = JSON.parse(
      storage.getString(acceptedOriginsKey(integration)) ?? "[]",
    );
    return Array.isArray(agreements) ? agreements : [];
  } catch {
    return [];
  }
};

const agreementFor = (source: HeaderSource, origin: string) =>
  agreement(
    origin,
    source === "jellyfin" ? originOf(storage.getString("serverUrl")) : null,
  );

/** Whether the user agreed to send the headers of this source to this origin. */
export const isOriginAccepted = (
  integration: IntegrationKey,
  source: HeaderSource,
  origin: string | null,
): boolean =>
  origin !== null &&
  readAgreements(integration).includes(agreementFor(source, origin));

/** Agrees to this origin, on top of the others or in their place. */
export const recordOrigin = (
  integration: IntegrationKey,
  source: HeaderSource,
  origin: string | null,
  { alone }: { readonly alone: boolean },
) => {
  const agreements = new Set(alone ? [] : readAgreements(integration));
  if (origin) agreements.add(agreementFor(source, origin));
  storage.set(acceptedOriginsKey(integration), JSON.stringify([...agreements]));
};

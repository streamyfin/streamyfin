import { isAxiosError } from "axios";
import { useAtomValue } from "jotai";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiAtom } from "@/utils/atoms/api";
import { customHeadersVersionAtom } from "@/utils/customHeaders";
import { getUnsentHeaderName } from "@/utils/secureCredentials";

/** The saved header the server goes without, said to the user, or undefined. */
const useUnsentHeaderMessage = (): string | undefined => {
  const { t } = useTranslation();
  const serverUrl = useAtomValue(apiAtom)?.basePath;
  // The header is corrected on another page, with this one still mounted.
  const version = useAtomValue(customHeadersVersionAtom);
  // Home renders often, and each look at the saved headers reads the Keychain.
  // biome-ignore lint/correctness/useExhaustiveDependencies(version): a new version reads the saved headers again
  const name = useMemo(
    () => serverUrl && getUnsentHeaderName(serverUrl),
    [serverUrl, version],
  );
  return name ? t("custom_headers.not_sent", { name }) : undefined;
};

/** Why the server does not answer, as far as the app can tell. */
export const useServerUnreachableMessage = (): string => {
  const { t } = useTranslation();
  return useUnsentHeaderMessage() ?? t("home.server_unreachable_message");
};

const isRefused = (error: unknown): boolean =>
  isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0);

/**
 * Why a request failed on a server that answers: a gateway can let the
 * connection test through and refuse the rest.
 */
export const useRequestFailedMessage = (error: unknown): string => {
  const { t } = useTranslation();
  const unsent = useUnsentHeaderMessage();
  // A query with no data forgets its error while it asks again.
  const [last, setLast] = useState(error);
  if (error && error !== last) setLast(error);
  return (
    (isRefused(error || last) && unsent) || t("companion_login.error_generic")
  );
};

import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { apiAtom } from "@/utils/atoms/api";
import { customHeadersVersionAtom } from "@/utils/customHeaders";
import { getUnsentHeaderName } from "@/utils/secureCredentials";

/** Why the server does not answer, as far as the app can tell. */
export const useServerUnreachableMessage = (): string => {
  const { t } = useTranslation();
  const serverUrl = useAtomValue(apiAtom)?.basePath;
  // The header is corrected on another page, with this one still mounted.
  useAtomValue(customHeadersVersionAtom);
  const name = serverUrl && getUnsentHeaderName(serverUrl);
  return name
    ? t("custom_headers.not_sent", { name })
    : t("home.server_unreachable_message");
};

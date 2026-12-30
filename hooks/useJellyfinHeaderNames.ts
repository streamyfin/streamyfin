import { useAtomValue } from "jotai";
import { useMemo } from "react";
import {
  customHeadersVersionAtom,
  getJellyfinHeaders,
  refusedHeaderNames,
} from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { getServerCustomHeaders } from "@/utils/secureCredentials";

/** The headers of the Jellyfin server, by name, for an integration that reuses them. */
export const useJellyfinHeaderNames = () => {
  const serverUrl = storage.getString("serverUrl");
  // They are edited on another page, with this one still mounted.
  const version = useAtomValue(customHeadersVersionAtom);
  // biome-ignore lint/correctness/useExhaustiveDependencies(version): a new version reads the saved headers again
  return useMemo(
    () => ({
      sent: Object.keys(getJellyfinHeaders(serverUrl)),
      /** Left out of every request, for a character they hold. */
      notSent: serverUrl
        ? refusedHeaderNames(getServerCustomHeaders(serverUrl))
        : [],
    }),
    [serverUrl, version],
  );
};

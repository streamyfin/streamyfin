import type { Api } from "@jellyfin/sdk";
import { getHeadersForUrl } from "@/utils/customHeaders";
import { withDownloadAuthorization } from "../downloadHeaders";

// Jellyfin names it either way, whatever the case.
const TOKEN_IN_LINK = /[?&]api_?key=([^&#]*)/i;

/** The header would win over the token in the link, and ask with the rights of another account. */
function isOfAnotherAccount(url: string, api: Api): boolean {
  const token = TOKEN_IN_LINK.exec(url)?.[1];
  return !!token && token !== encodeURIComponent(api.accessToken);
}

/**
 * The headers to ask for `url` with: those of the user's proxy, and Authorization when it goes to
 * the connected server for the account signed in now.
 *
 * Throws when the keychain cannot be read, on a phone not unlocked since it started.
 */
export function transferHeaders(
  url: string,
  api: Api | null | undefined,
): Record<string, string> | undefined {
  const proxyHeaders = getHeadersForUrl(url, {
    jellyfinBaseUrl: api?.basePath,
  });
  return withDownloadAuthorization(
    url,
    api && !isOfAnotherAccount(url, api) ? api : null,
    proxyHeaders,
  );
}

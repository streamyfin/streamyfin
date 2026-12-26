import type { Api } from "@jellyfin/sdk";
import { isUrlForBaseUrl } from "@/utils/customHeaders";
import { getAuthHeaders } from "@/utils/jellyfin/jellyfin";

/**
 * The headers to download the video at `url` with: `proxyHeaders`, plus Authorization when the
 * connected server serves it.
 *
 * The link already holds the token, so the server does not need the header. Cloudflare does: it
 * puts an .mp4 in its cache by default, up to 512 MB, and cuts a longer conversion on the way, as
 * that one does not announce its length. A request that carries Authorization skips the cache.
 */
export const withDownloadAuthorization = (
  url: string,
  api: Api | null | undefined,
  proxyHeaders: Record<string, string> | undefined,
): Record<string, string> | undefined =>
  api?.accessToken && isUrlForBaseUrl(url, api.basePath)
    ? { ...proxyHeaders, ...getAuthHeaders(api) }
    : proxyHeaders;

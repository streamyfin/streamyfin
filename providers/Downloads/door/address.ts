import type { Api } from "@jellyfin/sdk";
import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { getHeadersForUrl } from "@/utils/customHeaders";
import { getDownloadStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import { redactCredentials } from "@/utils/redactCredentials";
import { withDownloadAuthorization } from "../downloadHeaders";
import type { DownloadRecord, DownloadRequest } from "../store/types";
import type { DoorContext } from "./context";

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

/**
 * The record without the token its links have, as the server gave them: the one of a conversion and
 * those of the subtitles. The same object when there is none. The links are not used again.
 */
export function withoutToken(record: DownloadRecord): DownloadRecord {
  if (!record.media) return record;
  const saved = JSON.stringify(record.media.mediaSource);
  const redacted = redactCredentials(saved);
  if (redacted === saved) return record;
  return {
    ...record,
    media: { ...record.media, mediaSource: JSON.parse(redacted) },
  };
}

/** The index of a stream the source still has, or -1 for the server to choose. */
function streamIndex(
  { MediaStreams }: MediaSourceInfo,
  type: "Audio" | "Subtitle",
  index: number | undefined,
): number {
  const isThere = MediaStreams?.some(
    (stream) => stream.Type === type && stream.Index === index,
  );
  // Without a list there is nothing to check it against.
  return index !== undefined && (isThere || !MediaStreams) ? index : -1;
}

/**
 * Asks the server again where to download a title from, in the quality and with the tracks it was
 * asked for. Throws when the server cannot say.
 */
export async function resolveTransferUrl(
  { media, mediaSourceId, itemId }: DownloadRecord,
  request: DownloadRequest | undefined,
  { api, userId, audioMode }: DoorContext,
): Promise<{ url: string; mediaSource: MediaSourceInfo }> {
  if (!media) throw new Error("Nothing says what to download");
  const answer = await getDownloadStreamUrl({
    api,
    item: { ...media.item, Id: itemId },
    userId,
    mediaSourceId,
    maxStreamingBitrate: request?.quality?.bitrate,
    audioStreamIndex: streamIndex(
      media.mediaSource,
      "Audio",
      media.userData?.audioStreamIndex,
    ),
    subtitleStreamIndex: streamIndex(
      media.mediaSource,
      "Subtitle",
      media.userData?.subtitleStreamIndex,
    ),
    audioMode,
  });
  if (!answer?.url || !answer.mediaSource) {
    throw new Error("The server gave no address to download from");
  }
  return { url: answer.url, mediaSource: answer.mediaSource };
}

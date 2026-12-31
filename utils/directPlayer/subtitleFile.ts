import type { Api } from "@jellyfin/sdk";
import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import {
  SUBTITLE_FILE_ANSWER_MS,
  SUBTITLE_FILE_REQUEST_MS,
} from "@/constants/Playback";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { fetchProbe } from "@/utils/serverUrl/probes/fetchProbe";

/**
 * Whether the server sends the whole file of an external subtitle, soon enough
 * for ExoPlayer to ask for it in turn. ExoPlayer stops loading the film while
 * the file of the subtitle it shows is on its way, its first bytes received or
 * not, and freezes once its buffer is played.
 *
 * One long request rather than several short ones: Jellyfin goes on extracting
 * when a request is dropped, and runs a failed extraction again for each new
 * one. Another is sent after an error, or after a slow answer: ExoPlayer's own
 * request may well be as slow.
 *
 * @param signal - aborted once the subtitle is no longer wanted.
 */
export const receivesSubtitleFile = async ({
  sub,
  url,
  api,
  signal,
}: {
  sub: MediaStream;
  url: string;
  api: Api;
  signal: AbortSignal;
}): Promise<boolean> => {
  const headers = {
    ...getJellyfinHeadersForUrl(url, api.basePath),
    // No Jellyfin credentials on a URL the server does not host.
    ...(!sub.IsExternalUrl && { Authorization: api.authorizationHeader }),
  };
  const answerBy = Date.now() + SUBTITLE_FILE_ANSWER_MS;
  let errors = 0;
  let slowAnswers = 0;
  while (errors < 2 && slowAnswers < 2 && !signal.aborted) {
    const transfer = new AbortController();
    const abort = () => transfer.abort();
    signal.addEventListener("abort", abort);
    const askedAt = Date.now();
    let timer = setTimeout(
      abort,
      Math.max(answerBy - askedAt, SUBTITLE_FILE_REQUEST_MS),
    );
    try {
      const response = await fetchProbe(url, transfer.signal, headers);
      if (response.ok && response.body) {
        clearTimeout(timer);
        timer = setTimeout(abort, SUBTITLE_FILE_REQUEST_MS);
        // Not text(): on Android it never settles once the request is aborted.
        const reader = response.body.getReader();
        while (!(await reader.read()).done);
        if (transfer.signal.aborted) return false;
        if (Date.now() - askedAt <= SUBTITLE_FILE_REQUEST_MS) return true;
        slowAnswers++;
      } else errors++;
    } catch {
      // Out of time or no longer wanted: no second request.
      if (transfer.signal.aborted) return false;
      errors++;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      abort();
    }
  }
  return false;
};

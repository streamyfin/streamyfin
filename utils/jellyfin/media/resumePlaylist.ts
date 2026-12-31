import type { Api } from "@jellyfin/sdk";
import { AUTHORIZATION_HEADER } from "@jellyfin/sdk/lib/constants";
import { Directory, File, Paths } from "expo-file-system";
import {
  COPIED_SEGMENT_SECONDS,
  JELLYFIN_TICKS_PER_SECOND,
  STREAM_AUTHORIZATION,
  TRANSCODE_SEGMENT_SECONDS,
} from "@/constants/Jellyfin";
import {
  MPV_USER_AGENT,
  RESUME_PLAYLIST_CACHE_DIR,
  RESUME_PLAYLIST_MIN_LEFT_SECONDS,
  RESUME_PLAYLIST_STALL_MS,
  RESUME_SEGMENT_TIMEOUT_MS,
} from "@/constants/Playback";
import { isUrlForBaseUrl } from "@/utils/customHeaders/urlMatching";

const SEGMENT_LENGTH_TAG = "#EXTINF:";
const COMPLETE_PLAYLIST_TAG = "#EXT-X-PLAYLIST-TYPE:VOD";

/**
 * mpv used to make these requests: a status it would have been refused with stays
 * the stream's. As a failed request of the app, a 401 would sign the user out.
 */
const ANY_STATUS = { validateStatus: () => true };

const isAddress = (line: string) => line !== "" && !line.startsWith("#");

/**
 * What a playlist's address answers, or a throw once nothing more comes: mpv then
 * asks for it itself. A long film's playlist weighs megabytes, so a slow link gets
 * all the time it needs as long as it moves. `left` ends it at once.
 */
const download = async (
  api: Api,
  url: string,
  left?: AbortSignal,
): Promise<string> => {
  if (left?.aborted) throw new Error("Left before the playlist was asked for");
  const givenUp = new AbortController();
  const giveUp = () => givenUp.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitForMore = () => {
    clearTimeout(timer);
    timer = setTimeout(giveUp, RESUME_PLAYLIST_STALL_MS);
  };
  waitForMore();
  left?.addEventListener("abort", giveUp);
  try {
    const { data, status } = await api.axiosInstance.get<string>(url, {
      ...ANY_STATUS,
      responseType: "text",
      signal: givenUp.signal,
      onDownloadProgress: waitForMore,
    });
    if (status !== 200) throw new Error(`Playlist answered ${status}`);
    return data;
  } finally {
    clearTimeout(timer);
    left?.removeEventListener("abort", giveUp);
  }
};

/** The lines of a server playlist, every address in it made absolute. */
const readPlaylist = async (
  api: Api,
  url: string,
  left?: AbortSignal,
): Promise<string[]> => {
  const data = await download(api, url, left);
  return data.split(/\r?\n/).map((line) =>
    isAddress(line)
      ? new URL(line, url).href
      : line.replace(/URI="([^"]+)"/, (_, uri) => {
          return `URI="${new URL(uri, url).href}"`;
        }),
  );
};

const segmentLengths = (media: string[]): number[] =>
  media
    .filter((line) => line.startsWith(SEGMENT_LENGTH_TAG))
    .map((line) => Number.parseFloat(line.slice(SEGMENT_LENGTH_TAG.length)));

/**
 * How long each segment of a converted video is, or null for a copied one. A
 * conversion is cut in equal parts, whatever is left going to the last. A copied
 * video is cut on its own keyframes, not at the times listed.
 */
const convertedSegmentSeconds = (lengths: number[]): number | null => {
  const [seconds] = lengths;
  const isConverted =
    seconds >= TRANSCODE_SEGMENT_SECONDS &&
    seconds < COPIED_SEGMENT_SECONDS &&
    lengths.slice(0, -1).every((length) => length === seconds);
  return isConverted ? seconds : null;
};

/**
 * Ends the conversion of one playback, whatever else the device plays. Jellyfin
 * 10.11 and 12 have this route, the SDK does not. Best effort: the server also
 * ends by itself, after a while, a conversion nobody reads.
 */
export const stopConversion = (api: Api, playSessionId: string) => {
  api.axiosInstance
    .delete(`${api.basePath}/Videos/ActiveEncodings`, {
      ...ANY_STATUS,
      params: { deviceId: api.deviceInfo.id, playSessionId },
      headers: { [AUTHORIZATION_HEADER]: api.authorizationHeader },
    })
    .catch(() => {});
};

/**
 * A local copy of a transcode's playlist that mpv opens at the resume point, or
 * null to play the server's own.
 *
 * FFmpeg opens a complete playlist by its first segment and seeks afterwards, so
 * Jellyfin converted the film's beginning, then started again at the resume
 * point. It reads EXT-X-START only while a playlist can still grow: this copy is
 * left open, and the renderer closes it once the file is loaded.
 *
 * `signal` says that nobody waits for the film any more.
 */
export const localResumePlaylist = async (
  api: Api,
  masterUrl: string,
  sessionId: string,
  startSeconds: number,
  signal?: AbortSignal,
): Promise<string | null> => {
  try {
    // The app asks for these addresses itself: only the server's own are followed.
    const isServers = (url: string) => isUrlForBaseUrl(url, api.basePath);
    const master = await readPlaylist(api, masterUrl, signal);
    const [mediaUrl, ...others] = new Set(master.filter(isAddress));
    if (!mediaUrl || others.length > 0 || !isServers(mediaUrl)) return null;
    const media = await readPlaylist(api, mediaUrl, signal);
    const lengths = segmentLengths(media);
    const segmentSeconds = convertedSegmentSeconds(lengths);
    if (!segmentSeconds || !media.includes("#EXT-X-ENDLIST")) return null;
    // The resume point is written in its place.
    if (!media.includes(COMPLETE_PLAYLIST_TAG)) return null;
    const filmSeconds = lengths.reduce((total, length) => total + length, 0);
    if (filmSeconds - startSeconds < RESUME_PLAYLIST_MIN_LEFT_SECONDS) {
      return null;
    }
    // In whole ticks: 129.129 / 3.003 gives 42.99999999999999.
    const [startTicks, segmentTicks] = [startSeconds, segmentSeconds].map(
      (seconds) => Math.round(seconds * JELLYFIN_TICKS_PER_SECOND),
    );
    // Where a segment starts, mpv can open the one before: asked for after the
    // later one, it would make the server convert twice.
    const index = Math.max(Math.ceil(startTicks / segmentTicks) - 1, 0);
    const segment = media.filter(isAddress)[index];
    if (!segment || !isServers(segment)) return null;
    // Left while the playlists were read: no file is written, no segment asked for.
    if (signal?.aborted) return null;

    const folder = new Directory(
      Paths.cache,
      RESUME_PLAYLIST_CACHE_DIR,
      sessionId,
    );
    folder.create({ intermediates: true });
    const file = new File(folder, "master.m3u8");
    try {
      // `write` only gives a promise: the player would open files not there yet.
      new File(folder, "main.m3u8").writeSync(
        media
          .filter((line) => line !== "#EXT-X-ENDLIST")
          .join("\n")
          .replace(
            COMPLETE_PLAYLIST_TAG,
            `#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-START:TIME-OFFSET=${startSeconds}`,
          ),
      );
      file.writeSync(
        master
          .map((line) => (line === mediaUrl ? "main.m3u8" : line))
          .join("\n"),
      );
    } catch (error) {
      // A full disk can take one file and refuse the other.
      folder.delete();
      throw error;
    }

    // MP4 segments share a header, and asking for it starts a conversion at 0
    // unless one already wrote it. TS segments have none: asking for one ahead
    // of the player would only make the server start over.
    if (media.some((line) => line.startsWith("#EXT-X-MAP"))) {
      const stop = () => stopConversion(api, sessionId);
      signal?.addEventListener("abort", stop);
      await api.axiosInstance
        .get(segment, {
          ...ANY_STATUS,
          headers: {
            [AUTHORIZATION_HEADER]: STREAM_AUTHORIZATION,
            Range: "bytes=0-0",
            "User-Agent": MPV_USER_AGENT,
          },
          timeout: RESUME_SEGMENT_TIMEOUT_MS,
        })
        .catch(() => {});
      signal?.removeEventListener("abort", stop);
      // Not cancelled above: Jellyfin 10.11 and 12.4 convert all the same, and
      // the conversion can start after the first stop. Its answer says it did.
      if (signal?.aborted) stop();
    }
    return file.uri;
  } catch {
    return null;
  }
};

/** The address a stream's requests go to: the server's for a local playlist. */
export const streamRequestUrl = (url: string, serverUrl?: string) =>
  url.startsWith("file:") ? serverUrl : url;

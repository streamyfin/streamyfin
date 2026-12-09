import type { Api } from "@jellyfin/sdk";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import { AUDIO_REPORT_TIMEOUT_MS } from "@/constants/Audio";
import type { PlaybackReport } from "@/utils/audio/reportQueue";
import {
  toJellyfinRepeatMode,
  toPlaybackOrder,
} from "@/utils/jellyfin/playbackModes";

/**
 * Sends one playback report, with the same calls the music and book players
 * make. The time limit sits on the request itself (a native timeout), never on
 * a JS timer: the report queue waits for this answer before the next report.
 * Rejects when the server does, so the queue drops the report.
 */
export const sendPlaybackReport = async (
  api: Api,
  report: PlaybackReport,
): Promise<void> => {
  const sessionApi = getSessionApi(api);
  const options = { timeout: AUDIO_REPORT_TIMEOUT_MS };
  const common = {
    ItemId: report.itemId,
    PlaySessionId: report.playSessionId ?? undefined,
    MediaSourceId: report.mediaSourceId ?? undefined,
    PositionTicks: report.positionTicks,
  };
  if (report.kind === "stop") {
    await sessionApi.reportPlaybackStopped(
      { playbackStopInfo: common },
      options,
    );
    return;
  }
  const playing = {
    ...common,
    CanSeek: true,
    IsPaused: report.isPaused,
    IsMuted: false,
    VolumeLevel: 100,
    PlayMethod: report.playMethod,
    ...(report.repeat
      ? { RepeatMode: toJellyfinRepeatMode(report.repeat) }
      : {}),
    ...(report.shuffled !== undefined
      ? { PlaybackOrder: toPlaybackOrder(report.shuffled) }
      : {}),
  };
  if (report.kind === "start") {
    await sessionApi.reportPlaybackStart(
      { playbackStartInfo: playing },
      options,
    );
  } else {
    await sessionApi.reportPlaybackProgress(
      { playbackProgressInfo: playing },
      options,
    );
  }
};

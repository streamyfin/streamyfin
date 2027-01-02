import type { TFunction } from "i18next";
import { Platform } from "react-native";
import MpvPlayerModule from "@/modules/mpv-player/src/MpvPlayerModule";

/** Replaced by the number in `PlaybackLabels.kt`, which knows how far each player skips. */
const SECONDS = "%SECONDS%";

export const buildPlaybackLabels = (t: TFunction): Record<string, string> => ({
  play: t("syncplay.play"),
  pause: t("syncplay.pause"),
  skipBack: t("audiobooks.settings.skip_back"),
  skipForward: t("audiobooks.settings.skip_forward"),
  previousTrack: t("music.previous_track"),
  nextTrack: t("music.next_track"),
  skipBackSeconds: t("audiobooks.skip_back_seconds", { seconds: SECONDS }),
  skipForwardSeconds: t("audiobooks.skip_forward_seconds", {
    seconds: SECONDS,
  }),
  video: t("common.video"),
});

/**
 * Hands Android the texts of its playback notification, its media session and its picture in
 * picture window, which every player shares. iOS draws those by itself.
 */
export const sendPlaybackLabels = (t: TFunction): void => {
  if (Platform.OS !== "android") return;
  MpvPlayerModule.setPlaybackLabels?.(buildPlaybackLabels(t));
};

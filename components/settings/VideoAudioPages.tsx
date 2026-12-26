/**
 * The pages of the "Video and audio" section, and the video player's: each one
 * drawn from the settings layout, handed the choices and the pieces only its
 * screen can build.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAutoBitrateMeasure } from "@/hooks/useAutoBitrateMeasure";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { lastMeasureLabel } from "@/utils/autoBitrateLabels";
import { CastReceiverSettings } from "./CastReceiverSettings";
import { useIsOwnScreen } from "./foundRows";
import { RemotePlaybackQualitySettings } from "./RemotePlaybackQualitySettings";
import { ActionRow } from "./rows/ActionRow";
import { InfoRow } from "./rows/InfoRow";
import { SettingsPage } from "./SettingsPage";
import { SubtitlePreview } from "./SubtitlePreview";
import {
  bitrateChoices,
  musicCacheSizeChoices,
  playbackSpeedChoices,
  subtitleColorChoices,
  subtitleFontChoices,
} from "./sources";

const useSpeeds = () => {
  const { t, i18n } = useTranslation();
  return useMemo(
    () => ({ playbackSpeeds: playbackSpeedChoices(t, i18n.language) }),
    [t, i18n.language],
  );
};

export const PlaybackSettingsPage = () => (
  <SettingsPage page='playback' sources={useSpeeds()} />
);

export const GesturesSettingsPage = () => (
  <SettingsPage page='gestures' sources={useSpeeds()} />
);

/** With the measure Auto streams at now, and a way to run one. */
export const QualitySettingsPage = () => {
  const { t, i18n } = useTranslation();
  const { last, measuring, measure } = useAutoBitrateMeasure();
  const sources = useMemo(() => ({ bitrates: bitrateChoices(t) }), [t]);
  return (
    <SettingsPage
      page='quality'
      sources={sources}
      pieces={{
        "last-measure": (
          <InfoRow
            id='last-measure'
            title={t("home.settings.quality.last_measure")}
            value={lastMeasureLabel(t, last, i18n.language)}
          />
        ),
        "measure-now": (
          <ActionRow
            id='measure-now'
            title={t(
              measuring
                ? "home.settings.quality.measuring"
                : "home.settings.quality.measure_now",
            )}
            disabled={measuring}
            onPress={measure}
          />
        ),
        remotePlaybackQuality: <RemotePlaybackQualitySettings />,
        castReceiver: <CastReceiverSettings />,
      }}
    />
  );
};

export const AudioSubtitlesSettingsPage = () => {
  // The OpenSubtitles key is typed here: leaving the page puts the keyboard away.
  useDismissKeyboardOnLeave(useIsOwnScreen());
  const { t } = useTranslation();
  const sources = useMemo(
    () => ({
      subtitleFonts: subtitleFontChoices(t),
      subtitleColors: subtitleColorChoices(t),
    }),
    [t],
  );
  return (
    <SettingsPage
      page='audio-subtitles'
      sources={sources}
      pieces={{ "subtitle-preview": <SubtitlePreview /> }}
    />
  );
};

export const MusicSettingsPage = () => {
  const { t, i18n } = useTranslation();
  const sources = useMemo(
    () => ({ musicCacheSizes: musicCacheSizeChoices(t, i18n.language) }),
    [t, i18n.language],
  );
  return <SettingsPage page='music' sources={sources} />;
};

export const VideoPlayerSettingsPage = () => (
  <SettingsPage page='video-player' />
);

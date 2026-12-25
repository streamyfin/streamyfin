/** The TV's pages of the "Video and audio" section: what each hands its page. */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  subtitleColorChoices,
  subtitleFontChoices,
} from "@/components/settings/sources";
import { TVSettingsPage } from "./TVSettingsPage";

export const AudioSubtitlesTVPage = () => {
  const { t } = useTranslation();
  const sources = useMemo(
    () => ({
      subtitleFonts: subtitleFontChoices(t),
      subtitleColors: subtitleColorChoices(t),
    }),
    [t],
  );
  return <TVSettingsPage page='audio-subtitles' sources={sources} />;
};

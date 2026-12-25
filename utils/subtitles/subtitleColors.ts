import type { TFunction } from "i18next";

/** The colors to pick from for subtitles. The value is saved in the settings. */
export const subtitleColorChoices = (t: TFunction) => [
  { label: t("home.settings.subtitles.colors.white"), value: "#FFFFFF" },
  { label: t("home.settings.subtitles.colors.yellow"), value: "#FFFF00" },
  { label: t("home.settings.subtitles.colors.cyan"), value: "#00FFFF" },
  { label: t("home.settings.subtitles.colors.green"), value: "#00FF00" },
  { label: t("home.settings.subtitles.colors.magenta"), value: "#FF00FF" },
  { label: t("home.settings.subtitles.colors.red"), value: "#FF0000" },
];

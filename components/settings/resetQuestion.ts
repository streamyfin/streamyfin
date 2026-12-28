import type { SettingKey } from "@/utils/settings/types";

/** What the question of a page says of each address and key it takes away. */
const ERASES: Partial<Record<SettingKey, string>> = {
  seerrServerUrl: "home.settings.reset.erases_seerr_address",
  seerrApiKey: "home.settings.reset.erases_seerr_key",
  streamyStatsServerUrl: "home.settings.reset.erases_streamystats_address",
  marlinServerUrl: "home.settings.reset.erases_marlin_address",
  openSubtitlesApiKey: "home.settings.reset.erases_opensubtitles_key",
};

/** The question of a page's reset, one key per sentence. */
export const eraseSentences = (erased: readonly SettingKey[]): string[] => {
  const sentences = erased.flatMap((key) => ERASES[key] ?? []);
  if (erased.includes("seerrServerUrl") || erased.includes("seerrApiKey")) {
    sentences.push("home.settings.reset.seerr_sign_in_again");
  }
  return sentences;
};

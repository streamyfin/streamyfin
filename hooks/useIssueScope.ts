import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SeerrIssueSeason } from "@/utils/seerr/issues";

/** What Seerr files for "All seasons" and "All episodes". */
const ALL = 0;

export interface IssueScopeChoice {
  value: number;
  label: string;
  selected: boolean;
  select: () => void;
}

/**
 * The season and episode a series report is about, for the phone's form and
 * the TV's: Seerr's own choice (CreateIssueModal), starting on what the page
 * shows. Fewer than two choices leave nothing to choose: the label says it.
 */
export const useIssueScope = ({
  seasons,
  seasonNumber,
  episodeNumber,
}: {
  seasons: SeerrIssueSeason[];
  seasonNumber?: number;
  episodeNumber?: number;
}) => {
  const { t } = useTranslation();
  const initialSeason =
    seasonNumber ?? (seasons.length === 1 ? seasons[0].seasonNumber : ALL);
  // An episode only means something with the season it belongs to.
  const initialEpisode =
    seasonNumber === undefined ? ALL : (episodeNumber ?? ALL);
  const [season, setSeason] = useState(initialSeason);
  const [episode, setEpisode] = useState(initialEpisode);

  const reset = useCallback(() => {
    setSeason(initialSeason);
    setEpisode(initialEpisode);
  }, [initialSeason, initialEpisode]);
  // The page can learn its season after the form mounted.
  useEffect(reset, [reset]);

  // A special, or a season Seerr does not list, cannot be chosen back once
  // left: it is told as it is.
  const isFixed =
    seasonNumber !== undefined &&
    !seasons.some((entry) => entry.seasonNumber === seasonNumber);

  const seasonChoices = useMemo<IssueScopeChoice[]>(() => {
    if (isFixed) return [];
    const choice = (value: number, label: string) => ({
      value,
      label,
      selected: season === value,
      select: () => {
        setSeason(value);
        setEpisode(ALL);
      },
    });
    return [
      ...(seasons.length === 1 ? [] : [choice(ALL, t("seerr.all_seasons"))]),
      ...seasons.map((entry) =>
        choice(
          entry.seasonNumber,
          t("seerr.season_number", { season_number: entry.seasonNumber }),
        ),
      ),
    ];
  }, [isFixed, season, seasons, t]);

  const episodeChoices = useMemo<IssueScopeChoice[]>(() => {
    if (isFixed || season === ALL) return [];
    const listed =
      seasons.find((entry) => entry.seasonNumber === season)?.episodeCount ?? 0;
    // The page's own episode stays a choice past TMDB's count.
    const count =
      season === initialSeason ? Math.max(listed, initialEpisode) : listed;
    return Array.from({ length: count + 1 }, (_, value) => ({
      value,
      label:
        value === ALL
          ? t("seerr.all_episodes")
          : t("item_card.episode_number", { episode_number: value }),
      selected: episode === value,
      select: () => setEpisode(value),
    }));
  }, [isFixed, season, episode, seasons, initialSeason, initialEpisode, t]);

  const seasonLabel =
    season !== ALL
      ? t("seerr.season_number", { season_number: season })
      : isFixed
        ? t("seerr.specials")
        : t("seerr.all_seasons");
  const episodeLabel =
    episode !== ALL
      ? t("item_card.episode_number", { episode_number: episode })
      : season !== ALL
        ? t("seerr.all_episodes")
        : undefined;

  return {
    season,
    episode,
    seasonLabel,
    episodeLabel,
    seasonChoices,
    episodeChoices,
    reset,
  };
};

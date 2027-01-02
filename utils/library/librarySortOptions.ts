import type { CollectionType } from "@jellyfin/sdk/lib/generated-client/models";
import {
  SortByOption,
  type SortOption,
  sortOptions,
} from "@/utils/atoms/filters";

const S = SortByOption;

const options = (
  keys: SortByOption[],
  labelKeys: Partial<Record<SortByOption, string>> = {},
): SortOption[] =>
  keys.map((key) => ({
    key,
    labelKey:
      labelKeys[key] ?? sortOptions.find((o) => o.key === key)?.labelKey ?? key,
  }));

const VIDEOS = options([
  S.Default,
  S.SortName,
  S.Random,
  S.CommunityRating,
  S.DateCreated,
  S.DatePlayed,
  S.OfficialRating,
  S.PlayCount,
  S.ProductionYear,
  S.PremiereDate,
  S.Runtime,
]);

// The server keeps DateLastContentAdded on containers only: the last time an
// item went into a playlist, the newest episode of a series. Each reading has
// its own label.
const MIXED = options(
  [
    S.Default,
    S.SortName,
    S.Random,
    S.CommunityRating,
    S.CriticRating,
    S.DateCreated,
    S.DateLastContentAdded,
    S.DatePlayed,
    S.OfficialRating,
    S.PlayCount,
    S.ProductionYear,
    S.PremiereDate,
    S.Runtime,
  ],
  { [S.DateLastContentAdded]: "library.sort_options.date_episode_added" },
);

// The lists follow jellyfin-web's SortButton.tsx, plus the premiere date:
// jellyfin-web has one "release date" that sends both keys, and here the year
// alone would leave the titles of a same year in name order. The collections
// screen also opens on the premiere date, so every list needs it.
const BY_TYPE: Partial<Record<CollectionType, SortOption[]>> = {
  movies: options([
    S.Default,
    S.SortName,
    S.Random,
    S.CommunityRating,
    S.CriticRating,
    S.DateCreated,
    S.DatePlayed,
    S.OfficialRating,
    S.PlayCount,
    S.ProductionYear,
    S.PremiereDate,
    S.Runtime,
  ]),
  tvshows: options(
    [
      S.Default,
      S.SortName,
      S.Random,
      S.CommunityRating,
      S.DateCreated,
      S.DateLastContentAdded,
      S.DatePlayed,
      S.OfficialRating,
      S.ProductionYear,
      S.PremiereDate,
    ],
    {
      // Right above the episode date, the series' own date says whose it is.
      [S.DateCreated]: "library.sort_options.date_show_added",
      [S.DateLastContentAdded]: "library.sort_options.date_episode_added",
    },
  ),
  boxsets: options([
    S.Default,
    S.SortName,
    S.Random,
    S.CommunityRating,
    S.DateCreated,
    S.OfficialRating,
    S.ProductionYear,
    S.PremiereDate,
  ]),
  playlists: options(
    [
      S.Default,
      S.SortName,
      S.Random,
      S.DateCreated,
      S.DateLastContentAdded,
      S.ProductionYear,
      S.PremiereDate,
      S.Runtime,
    ],
    { [S.DateLastContentAdded]: "library.sort_options.date_playlist_updated" },
  ),
  homevideos: VIDEOS,
  musicvideos: VIDEOS,
};

/**
 * The sort options a library of this type offers. No type means a mixed
 * library, or an opened box set or playlist, which lists the items in it. The
 * types without a list of their own (music, books, photos) keep every option.
 *
 * Every list is built once, so the result is safe to use as a hook dependency.
 */
export const sortOptionsFor = (
  collectionType: CollectionType | null | undefined,
): SortOption[] =>
  collectionType ? (BY_TYPE[collectionType] ?? sortOptions) : MIXED;

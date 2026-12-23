import { useAtom, useSetAtom } from "jotai";
import { useCallback } from "react";
import {
  audioLanguageFilterAtom,
  audioLanguagePreferenceAtom,
  FilterByPreferenceAtom,
  filterByAtom,
  genreFilterAtom,
  genrePreferenceAtom,
  matchAllAtom,
  matchAllPreferenceAtom,
  officialRatingFilterAtom,
  officialRatingPreferenceAtom,
  SortByOption,
  type SortOption,
  SortOrderOption,
  sortByAtom,
  sortByPreferenceAtom,
  sortOrderAtom,
  sortOrderPreferenceAtom,
  subtitleLanguageFilterAtom,
  subtitleLanguagePreferenceAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import { resolveSort } from "@/utils/library/sortOption";

/**
 * Single source of truth for the library filter bar's reset action and its
 * visibility. The mobile ResetFiltersButton and the TV filter header both use
 * this so they can't drift: sort and order used to be reset on neither path, so
 * the reset (X) never reflected a changed sort.
 *
 * A reset clears the active filters AND the library's saved preferences (sort,
 * order, filterBy, genres, official ratings, years, tags, their "match all",
 * audio and subtitle languages);
 * otherwise the stored preference resurfaces when the screen's focus effect
 * re-applies it the next time the screen gains focus.
 */
export const useFilterReset = (
  libraryId: string,
  sortOptions: readonly SortOption[],
) => {
  const [selectedGenres, setSelectedGenres] = useAtom(genreFilterAtom);
  const [selectedOfficialRatings, setSelectedOfficialRatings] = useAtom(
    officialRatingFilterAtom,
  );
  const [selectedYears, setSelectedYears] = useAtom(yearFilterAtom);
  const [selectedTags, setSelectedTags] = useAtom(tagsFilterAtom);
  const setMatchAll = useSetAtom(matchAllAtom);
  const [selectedAudioLanguages, setSelectedAudioLanguages] = useAtom(
    audioLanguageFilterAtom,
  );
  const [selectedSubtitleLanguages, setSelectedSubtitleLanguages] = useAtom(
    subtitleLanguageFilterAtom,
  );
  const [filterBy, setFilterBy] = useAtom(filterByAtom);
  const [sortBy, setSortBy] = useAtom(sortByAtom);
  const [sortOrder, setSortOrder] = useAtom(sortOrderAtom);
  // useAtom for the stored ones, though only the setters are used: such an
  // atom reads what is stored once it is mounted, and an updater on one that
  // is not writes over what every other library saved.
  const [, setSortByPreference] = useAtom(sortByPreferenceAtom);
  const [, setSortOrderPreference] = useAtom(sortOrderPreferenceAtom);
  const [, setFilterByPreference] = useAtom(FilterByPreferenceAtom);
  const [, setGenrePreference] = useAtom(genrePreferenceAtom);
  const [, setOfficialRatingPreference] = useAtom(officialRatingPreferenceAtom);
  const [, setYearPreference] = useAtom(yearPreferenceAtom);
  const [, setTagPreference] = useAtom(tagPreferenceAtom);
  const [, setMatchAllPreference] = useAtom(matchAllPreferenceAtom);
  const [, setAudioLanguagePreference] = useAtom(audioLanguagePreferenceAtom);
  const [, setSubtitleLanguagePreference] = useAtom(
    subtitleLanguagePreferenceAtom,
  );

  // SortName / Ascending is the baseline a library opens with (the mount-effect
  // fallback), so any other value counts as an active, resettable sort. One
  // the screen does not offer is drawn as Name, so it does not count.
  // "Match all" on its own changes nothing on screen, so it does not count.
  const shownSort = resolveSort({ sortBy, sortOrder }, sortOptions);
  const hasActiveFilters =
    selectedGenres.length > 0 ||
    selectedOfficialRatings.length > 0 ||
    selectedYears.length > 0 ||
    selectedTags.length > 0 ||
    selectedAudioLanguages.length > 0 ||
    selectedSubtitleLanguages.length > 0 ||
    filterBy.length > 0 ||
    shownSort.sortBy[0] !== SortByOption.SortName ||
    shownSort.sortOrder[0] !== SortOrderOption.Ascending;

  const resetAllFilters = useCallback(() => {
    setSelectedGenres([]);
    setSelectedOfficialRatings([]);
    setSelectedYears([]);
    setSelectedTags([]);
    setMatchAll([]);
    setSelectedAudioLanguages([]);
    setSelectedSubtitleLanguages([]);
    setFilterBy([]);
    setSortBy([SortByOption.SortName]);
    setSortOrder([SortOrderOption.Ascending]);

    const forget = <T extends Record<string, unknown>>(prev: T): T => {
      const next = { ...prev };
      delete next[libraryId];
      return next;
    };

    setSortByPreference(forget);
    setSortOrderPreference(forget);
    setFilterByPreference(forget);
    setGenrePreference(forget);
    setOfficialRatingPreference(forget);
    setYearPreference(forget);
    setTagPreference(forget);
    setMatchAllPreference(forget);
    setAudioLanguagePreference(forget);
    setSubtitleLanguagePreference(forget);
  }, [
    libraryId,
    setSelectedGenres,
    setSelectedOfficialRatings,
    setSelectedYears,
    setSelectedTags,
    setMatchAll,
    setSelectedAudioLanguages,
    setSelectedSubtitleLanguages,
    setFilterBy,
    setSortBy,
    setSortOrder,
    setSortByPreference,
    setSortOrderPreference,
    setFilterByPreference,
    setGenrePreference,
    setOfficialRatingPreference,
    setYearPreference,
    setTagPreference,
    setMatchAllPreference,
    setAudioLanguagePreference,
    setSubtitleLanguagePreference,
  ]);

  return { hasActiveFilters, resetAllFilters };
};

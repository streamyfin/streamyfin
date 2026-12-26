/** Jellyfin's non-ISO sentinel for server-side original-track selection. */
export const ORIGINAL_LANGUAGE = "OriginalLanguage";

const isServerMajorAtLeast = (
  version: string | null | undefined,
  min: number,
) => {
  const major = version?.split(".", 1)[0];
  return /^\d+$/.test(major ?? "") && Number(major) >= min;
};

/** Landed in Jellyfin 12, see jellyfin/jellyfin#12579. */
export const supportsOriginalAudioLanguage = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

/**
 * `GET /Items/{itemId}/Collections` landed in Jellyfin 12, see
 * jellyfin/jellyfin#15516. Older servers answer it with a 404.
 */
export const supportsItemCollections = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

/**
 * An administrator can approve a Quick Connect code for another user since
 * Jellyfin 10.9, where the authorize endpoint gained its `userId`. 10.8 has
 * no such parameter and approves for the caller whatever is sent. The web
 * client only grew a picker for it in 12.1 (jellyfin/jellyfin-web#8470), but
 * the server side is what decides.
 */
export const supportsQuickConnectForOtherUsers = (version?: string | null) => {
  const [major, minor] = (version ?? "").split(".", 2);
  if (!/^\d+$/.test(major ?? "") || !/^\d+$/.test(minor ?? "")) return false;
  return Number(major) > 10 || (Number(major) === 10 && Number(minor) >= 9);
};

/**
 * Jellyfin 12 scopes a BoxSet or Playlist query to the library given as its
 * parent (jellyfin/jellyfin#16882, #16893). Older servers drop the parent of a
 * BoxSet query, so every library would list every collection, and never hold a
 * playlist under a library.
 */
export const supportsLibraryCollectionsAndPlaylists = (
  version?: string | null,
) => isServerMajorAtLeast(version, 12);

/**
 * Filtering a library by audio or subtitle language landed in Jellyfin 12, see
 * jellyfin/jellyfin#9787. An older server ignores the query parameters and
 * answers Filters2 without the language lists.
 */
export const supportsLanguageFilters = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

/**
 * Whether `/Persons` applies `excludePersonTypes`. Jellyfin 10.11 reads the
 * parameter and then filters on the include list instead, so the exclusion
 * silently does nothing there; 12 fixed it.
 */
export const honoursExcludedPersonTypes = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

/**
 * Whether `nameStartsWithOrGreater` and `nameLessThan` cut a list at a sort
 * name, which is what a jump to a letter needs. Jellyfin 10.11.0 to 10.11.2
 * compared the first character only, and against the display name as well
 * (jellyfin/jellyfin#15282), so a jump to M listed "The 100" and skipped the
 * M titles. Every release before and after compares the whole sort name. An
 * unknown version is not jumped on.
 */
export const supportsNameBounds = (version?: string | null) => {
  const [major, minor, patch] = (version ?? "").split(".", 3);
  if (!/^\d+$/.test(major ?? "") || !/^\d+$/.test(minor ?? "")) return false;
  if (Number(major) !== 10 || Number(minor) !== 11) return true;
  return Number.parseInt(patch ?? "", 10) >= 3;
};

/**
 * Whether the server sorts by `SeriesDatePlayed` quickly. Jellyfin 10.11.3 to
 * 10.11.11 run it as one subquery per series row (jellyfin/jellyfin#15587
 * measured 67 s for a page with about 19k played items) until 12.0
 * pre-aggregates it (jellyfin/jellyfin#16062), and 10.11.0 to 10.11.2 do not
 * map it at all. 10.10 and earlier compute it in SQL. An unknown version gets
 * the plain key.
 */
export const sortsSeriesDatePlayedQuickly = (version?: string | null) => {
  const [major, minor] = (version ?? "").split(".", 2);
  if (!/^\d+$/.test(major ?? "") || !/^\d+$/.test(minor ?? "")) return false;
  return Number(major) >= 12 || (Number(major) === 10 && Number(minor) <= 10);
};

/**
 * Each version of a multi-version item keeps its own UserData from Jellyfin
 * 12 on (jellyfin/jellyfin#16828); before that the primary item carries it.
 */
export const supportsPerVersionUserData = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

/**
 * Jellyfin 12 compares genres and tags without their punctuation (its
 * `GetCleanValue`): "Sci-Fi" and "Sci Fi" are one genre there and two on
 * 10.11, which only sets case and diacritics aside.
 */
export const ignoresNamePunctuation = (version?: string | null) =>
  isServerMajorAtLeast(version, 12);

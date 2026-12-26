import {
  honoursExcludedPersonTypes,
  ignoresNamePunctuation,
  sortsSeriesDatePlayedQuickly,
  supportsItemCollections,
  supportsLanguageFilters,
  supportsLibraryCollectionsAndPlaylists,
  supportsNameBounds,
  supportsOriginalAudioLanguage,
  supportsPerVersionUserData,
  supportsQuickConnectForOtherUsers,
} from "./serverVersion";

test("requires Jellyfin 12 or newer for original audio", () => {
  expect(supportsOriginalAudioLanguage("10.11.11")).toBe(false);
  expect(supportsOriginalAudioLanguage("11.0.0")).toBe(false);
  expect(supportsOriginalAudioLanguage("12.0.0-rc5")).toBe(true);
  expect(supportsOriginalAudioLanguage("12.0.0")).toBe(true);
  expect(supportsOriginalAudioLanguage("13.0.0")).toBe(true);
});

test("treats an unknown version as unsupported", () => {
  expect(supportsOriginalAudioLanguage()).toBe(false);
  expect(supportsOriginalAudioLanguage(null)).toBe(false);
  expect(supportsOriginalAudioLanguage("")).toBe(false);
  expect(supportsOriginalAudioLanguage("12invalid")).toBe(false);
});

test("requires Jellyfin 12 or newer for an item's collections", () => {
  expect(supportsItemCollections("10.11.11")).toBe(false);
  expect(supportsItemCollections("11.0.0")).toBe(false);
  expect(supportsItemCollections("12.0.0-rc5")).toBe(true);
  expect(supportsItemCollections("12.0.0")).toBe(true);
  expect(supportsItemCollections("13.0.0")).toBe(true);
});

test("does not ask a server of unknown version for an item's collections", () => {
  expect(supportsItemCollections()).toBe(false);
  expect(supportsItemCollections(null)).toBe(false);
  expect(supportsItemCollections("")).toBe(false);
  expect(supportsItemCollections("12invalid")).toBe(false);
});

test("requires Jellyfin 10.9 or newer to approve Quick Connect for another user", () => {
  expect(supportsQuickConnectForOtherUsers("9.12.0")).toBe(false);
  expect(supportsQuickConnectForOtherUsers("10.8.13")).toBe(false);
  expect(supportsQuickConnectForOtherUsers("10.9.0-rc1")).toBe(true);
  expect(supportsQuickConnectForOtherUsers("10.9.0")).toBe(true);
  expect(supportsQuickConnectForOtherUsers("10.10.7")).toBe(true);
  expect(supportsQuickConnectForOtherUsers("10.11.11")).toBe(true);
  expect(supportsQuickConnectForOtherUsers("12.0.0")).toBe(true);
  expect(supportsQuickConnectForOtherUsers("12.1.0")).toBe(true);
});

test("does not offer Quick Connect for another user on an unknown version", () => {
  expect(supportsQuickConnectForOtherUsers()).toBe(false);
  expect(supportsQuickConnectForOtherUsers(null)).toBe(false);
  expect(supportsQuickConnectForOtherUsers("")).toBe(false);
  expect(supportsQuickConnectForOtherUsers("10")).toBe(false);
  expect(supportsQuickConnectForOtherUsers("10.x")).toBe(false);
  expect(supportsQuickConnectForOtherUsers("10invalid.9")).toBe(false);
});

test("requires Jellyfin 12 or newer for collections and playlists under a library", () => {
  expect(supportsLibraryCollectionsAndPlaylists("10.11.11")).toBe(false);
  expect(supportsLibraryCollectionsAndPlaylists("12.0.0-rc5")).toBe(true);
  expect(supportsLibraryCollectionsAndPlaylists("12.1.0")).toBe(true);
  expect(supportsLibraryCollectionsAndPlaylists()).toBe(false);
  expect(supportsLibraryCollectionsAndPlaylists(null)).toBe(false);
});

test("requires Jellyfin 12 or newer for the language filters", () => {
  expect(supportsLanguageFilters("10.11.11")).toBe(false);
  expect(supportsLanguageFilters("11.0.0")).toBe(false);
  expect(supportsLanguageFilters("12.0.0-rc5")).toBe(true);
  expect(supportsLanguageFilters("12.0.0")).toBe(true);
  expect(supportsLanguageFilters("13.0.0")).toBe(true);
});

test("hides the language filters while the server version is unknown", () => {
  expect(supportsLanguageFilters()).toBe(false);
  expect(supportsLanguageFilters(null)).toBe(false);
  expect(supportsLanguageFilters("")).toBe(false);
  expect(supportsLanguageFilters("12invalid")).toBe(false);
});

// Jellyfin 10.11 filters on the wrong list, so the exclusion does nothing.
test("trusts the person type exclusion from Jellyfin 12 on", () => {
  expect(honoursExcludedPersonTypes("10.11.11")).toBe(false);
  expect(honoursExcludedPersonTypes("12.0.0")).toBe(true);
  expect(honoursExcludedPersonTypes("12.1.0")).toBe(true);
  expect(honoursExcludedPersonTypes()).toBe(false);
});

// jellyfin/jellyfin#15282: three releases compared a first character, and
// the display name with it.
test("jumps to a letter everywhere but on Jellyfin 10.11.0 to 10.11.2", () => {
  expect(supportsNameBounds("10.10.7")).toBe(true);
  expect(supportsNameBounds("10.11.0")).toBe(false);
  expect(supportsNameBounds("10.11.2")).toBe(false);
  expect(supportsNameBounds("10.11.3")).toBe(true);
  expect(supportsNameBounds("10.11.11")).toBe(true);
  expect(supportsNameBounds("12.0.0")).toBe(true);
});

test("does not jump to a letter on a server of unknown version", () => {
  expect(supportsNameBounds(undefined)).toBe(false);
  expect(supportsNameBounds("")).toBe(false);
  expect(supportsNameBounds("10.11")).toBe(false);
});

test("per-version UserData follows the Jellyfin 12 cut", () => {
  expect(supportsPerVersionUserData("10.11.11")).toBe(false);
  expect(supportsPerVersionUserData("12.0.0")).toBe(true);
  expect(supportsPerVersionUserData(undefined)).toBe(false);
});

test("sorts by the series date played only where the server does it quickly", () => {
  expect(sortsSeriesDatePlayedQuickly("10.8.13")).toBe(true);
  expect(sortsSeriesDatePlayedQuickly("10.10.7")).toBe(true);
  expect(sortsSeriesDatePlayedQuickly("10.11.0")).toBe(false);
  expect(sortsSeriesDatePlayedQuickly("10.11.3")).toBe(false);
  expect(sortsSeriesDatePlayedQuickly("10.11.11")).toBe(false);
  expect(sortsSeriesDatePlayedQuickly("12.0.0-rc1")).toBe(true);
  expect(sortsSeriesDatePlayedQuickly("12.2.0")).toBe(true);
  expect(sortsSeriesDatePlayedQuickly(undefined)).toBe(false);
  expect(sortsSeriesDatePlayedQuickly("")).toBe(false);
});

test("compares names without punctuation from Jellyfin 12 on", () => {
  expect(ignoresNamePunctuation("10.11.11")).toBe(false);
  expect(ignoresNamePunctuation("12.0")).toBe(true);
  expect(ignoresNamePunctuation("12.4.0")).toBe(true);
  expect(ignoresNamePunctuation()).toBe(false);
});

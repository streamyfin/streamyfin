import { CollectionType } from "@jellyfin/sdk/lib/generated-client/models";
import { englishText } from "@/test-utils/englishCatalogue";
import { SortByOption, sortOptions } from "@/utils/atoms/filters";
import { sortOptionsFor } from "./librarySortOptions";

type LibraryType = Parameters<typeof sortOptionsFor>[0];

const keysOf = (type: LibraryType) => sortOptionsFor(type).map((o) => o.key);
const labelOf = (type: LibraryType, key: SortByOption) =>
  englishText(sortOptionsFor(type).find((o) => o.key === key)?.labelKey ?? "");

const EVERY_TYPE: LibraryType[] = [...Object.values(CollectionType), undefined];

test.each(EVERY_TYPE)("a %s library has a full, stable list", (type) => {
  const options = sortOptionsFor(type);

  expect(options[0].key).toBe(SortByOption.Default);
  // The collections screen opens on it, and a list without it shows Name.
  expect(keysOf(type)).toContain(SortByOption.PremiereDate);
  expect(new Set(keysOf(type)).size).toBe(options.length);
  for (const { labelKey } of options) {
    expect(englishText(labelKey)).toBeDefined();
  }
  // A hook dependency: a new array each time would redraw the filter bar.
  expect(sortOptionsFor(type)).toBe(options);
});

test("a Movies library drops what a movie does not have", () => {
  expect(keysOf("movies")).toEqual([
    "Default",
    "SortName",
    "Random",
    "CommunityRating",
    "CriticRating",
    "DateCreated",
    "DatePlayed",
    "OfficialRating",
    "PlayCount",
    "ProductionYear",
    "PremiereDate",
    "Runtime",
  ]);
});

test("a Shows library tells the show's date from its newest episode's", () => {
  expect(keysOf("tvshows")).toEqual([
    "Default",
    "SortName",
    "Random",
    "CommunityRating",
    "DateCreated",
    "DateLastContentAdded",
    "DatePlayed",
    "OfficialRating",
    "ProductionYear",
    "PremiereDate",
  ]);
  expect(labelOf("tvshows", SortByOption.DateCreated)).toBe("Date show added");
  expect(labelOf("tvshows", SortByOption.DateLastContentAdded)).toBe(
    "Date episode added",
  );
  expect(labelOf("movies", SortByOption.DateCreated)).toBe("Date added");
});

test("a list of playlists is sorted by when each one changed", () => {
  expect(labelOf("playlists", SortByOption.DateLastContentAdded)).toBe(
    "Date playlist updated",
  );
});

test.each(["movies", "boxsets", "homevideos", "musicvideos"] as const)(
  "a %s library has no container date",
  (type) => {
    expect(keysOf(type)).not.toContain(SortByOption.DateLastContentAdded);
  },
);

// Their own lists come with the music sort of #1767.
test.each(["music", "books", "photos"] as const)(
  "a %s library keeps every option",
  (type) => {
    expect(sortOptionsFor(type)).toBe(sortOptions);
  },
);

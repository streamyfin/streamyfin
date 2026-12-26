import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { PLAY_QUEUE_MAX_ITEMS } from "@/constants/Playback";
import { makeApi } from "@/test-utils/jellyfinApi";
import {
  buildLibraryItemsQuery,
  buildLibraryQueueQuery,
  getLibraryItemTypes,
  isQueueableLibrary,
  keepsPlaylistOrder,
  type LibraryItemsFilter,
  matchAllLists,
  serverSortBy,
} from "./libraryItemsQuery";

const horrorMovies: LibraryItemsFilter = {
  userId: "user-1",
  libraryId: "library-1",
  collectionType: "movies",
  sortBy: "CommunityRating",
  sortOrder: "Descending",
  filterBy: ["IsUnplayed"],
  genres: ["Horror"],
  officialRatings: ["R", "NC-17"],
  years: ["1999"],
  tags: ["4K"],
};

describe("a playlist's own order", () => {
  // The server keeps a playlist's entries in the order the user arranged
  // only for a request that is not recursive and names no sort key, so that
  // is the one the "Default" sort sends. Any key, a name tie-breaker too,
  // gives name order.
  const playlist: LibraryItemsFilter = {
    ...horrorMovies,
    collectionType: undefined,
    isPlaylist: true,
    sortBy: "Default",
    sortOrder: "Ascending",
    filterBy: [],
    genres: [],
    officialRatings: [],
    years: [],
    tags: [],
  };

  test("the Default sort asks for no sort key and no recursion", () => {
    const query = buildLibraryItemsQuery(playlist);
    expect(query.recursive).toBe(false);
    expect(query.sortBy).toBeUndefined();
    expect(query.sortOrder).toBeUndefined();
  });

  test("Play All keeps the playlist's order", () => {
    const query = buildLibraryQueueQuery(playlist, { shuffle: false });
    expect(query.recursive).toBe(false);
    expect(query.sortBy).toBeUndefined();
    expect(query.parentId).toBe("library-1");
    expect(query.limit).toBe(PLAY_QUEUE_MAX_ITEMS);
  });

  test("Shuffle still draws a random order", () => {
    expect(buildLibraryQueueQuery(playlist, { shuffle: true }).sortBy).toEqual([
      "Random",
    ]);
  });

  test("a sort the user picked on a playlist is sent as chosen", () => {
    const query = buildLibraryItemsQuery({ ...playlist, sortBy: "SortName" });
    expect(query.recursive).toBe(true);
    expect(query.sortBy).toEqual(["SortName", "SortName", "ProductionYear"]);
  });

  test("the Default sort of a library that is not a playlist is unchanged", () => {
    const query = buildLibraryItemsQuery({
      ...playlist,
      isPlaylist: false,
    });
    expect(query.recursive).toBe(true);
    expect(query.sortBy).toEqual(["Default", "SortName", "ProductionYear"]);
    // Grouping movies into collections stays the server's choice there.
    expect(query.collapseBoxSetItems).toBeUndefined();
  });
});

describe("library items query", () => {
  // The grid and the rating choices ask for the same kind of item.
  test.each([
    ["movies", ["Movie"]],
    ["tvshows", ["Series"]],
    ["boxsets", ["BoxSet"]],
    [undefined, undefined],
  ] as const)("a %s library lists %s", (collectionType, expected) => {
    expect(getLibraryItemTypes(collectionType)).toEqual(expected);
    expect(
      buildLibraryItemsQuery({ ...horrorMovies, collectionType })
        .includeItemTypes,
    ).toEqual(expected);
  });

  test("lists only the kind of item the library is for, with the filters applied", () => {
    expect(buildLibraryItemsQuery(horrorMovies)).toEqual({
      userId: "user-1",
      parentId: "library-1",
      sortBy: ["CommunityRating", "SortName", "ProductionYear"],
      sortOrder: ["Descending"],
      filters: ["IsUnplayed"],
      recursive: true,
      genres: ["Horror"],
      officialRatings: ["R", "NC-17"],
      tags: ["4K"],
      years: [1999],
      includeItemTypes: ["Movie"],
    });
  });

  test("Play All queues the list on screen, minus what cannot be played, up to the cap", () => {
    const queue = buildLibraryQueueQuery(horrorMovies, { shuffle: false });

    expect(queue).toMatchObject({
      ...buildLibraryItemsQuery(horrorMovies),
      filters: ["IsUnplayed", "IsNotFolder"],
      mediaTypes: ["Video"],
      collapseBoxSetItems: false,
      excludeLocationTypes: ["Virtual"],
      limit: PLAY_QUEUE_MAX_ITEMS,
    });
  });

  // Play All must not queue a title the ratings filter hides on screen.
  test("Play All keeps the official ratings of the list on screen", () => {
    const queue = buildLibraryQueueQuery(horrorMovies, { shuffle: false });

    expect(queue.officialRatings).toEqual(["R", "NC-17"]);
  });

  // The screen passes an empty list when nothing is picked: the request that
  // leaves the SDK must not carry the parameter at all.
  test("leaves the ratings out of the request when none are selected", async () => {
    const api = makeApi({ Items: [] });

    await getLibraryApi(api).getItems(
      buildLibraryItemsQuery({ ...horrorMovies, officialRatings: [] }),
    );

    const url = new URL(api.mock.history.get[0].url ?? "");
    expect(url.searchParams.has("officialRatings")).toBe(false);
    expect(url.searchParams.getAll("genres")).toEqual(["Horror"]);
  });

  test("Play All matches the picks the way the list on screen does", () => {
    const heist: LibraryItemsFilter = {
      ...horrorMovies,
      genres: ["Horror", "Comedy"],
      matchAll: ["genres"],
    };

    expect(buildLibraryItemsQuery(heist).matchAll).toEqual(["genres"]);
    expect(buildLibraryQueueQuery(heist, { shuffle: false }).matchAll).toEqual([
      "genres",
    ]);
  });

  // The order a user set the two modes in must not name a second list.
  test.each([
    [["tags", "genres"], 2, 2, ["genres", "tags"]],
    [["genres", "tags"], 2, 1, ["genres"]],
    [["genres", "tags"], 0, 3, ["tags"]],
    [["genres"], 1, 3, []],
    [[], 3, 3, []],
  ] as const)(
    "%j with %i genres and %i tags must match all of %j",
    (matchAll, genres, tags, expected) => {
      const picks = (count: number) =>
        Array.from({ length: count }, (_, index) => `pick ${index}`);
      expect(
        matchAllLists(matchAll, { genres: picks(genres), tags: picks(tags) }),
      ).toEqual(expected);
    },
  );

  test("Shuffle asks the server for a random order of the same filtered list", () => {
    const queue = buildLibraryQueueQuery(horrorMovies, { shuffle: true });

    expect(queue.sortBy).toEqual(["Random"]);
    expect(queue.sortOrder).toBeUndefined();
    expect(queue).toMatchObject({
      parentId: "library-1",
      filters: ["IsUnplayed", "IsNotFolder"],
      genres: ["Horror"],
      officialRatings: ["R", "NC-17"],
      years: [1999],
      tags: ["4K"],
      includeItemTypes: ["Movie"],
      limit: PLAY_QUEUE_MAX_ITEMS,
    });
  });

  // The filters of a series library select series, not episodes, so there is
  // no list of videos to hand to the player.
  test.each([
    ["movies", true],
    ["homevideos", true],
    ["musicvideos", true],
    [undefined, true],
    ["tvshows", false],
    ["boxsets", false],
    ["playlists", false],
    ["music", false],
  ] as const)("a %s library can be queued: %s", (collectionType, expected) => {
    expect(isQueueableLibrary(collectionType)).toBe(expected);
  });

  // Playback writes played state on the episodes, so a show's own DatePlayed
  // never changes; the series-level key reads the episodes' dates.
  test("sorts a Shows library by the series date played", () => {
    expect(
      buildLibraryItemsQuery({
        ...horrorMovies,
        collectionType: "tvshows",
        sortBy: "DatePlayed",
        serverVersion: "12.2.0",
      }).sortBy,
    ).toEqual(["SeriesDatePlayed", "SortName", "ProductionYear"]);
  });

  // The library page and the collections screen both send their sort through
  // serverSortBy: only Date Played in a Shows library or view changes, and
  // only on a server that sorts by the series key quickly (not 10.11).
  test.each([
    ["tvshows", "DatePlayed", "12.2.0", "SeriesDatePlayed"],
    ["tvshows", "DatePlayed", "10.10.7", "SeriesDatePlayed"],
    ["tvshows", "DatePlayed", "10.11.6", "DatePlayed"],
    ["tvshows", "DatePlayed", undefined, "DatePlayed"],
    ["tvshows", "DateLastContentAdded", "12.2.0", "DateLastContentAdded"],
    ["movies", "DatePlayed", "12.2.0", "DatePlayed"],
    ["boxsets", "DatePlayed", "12.2.0", "DatePlayed"],
    [undefined, "DatePlayed", "12.2.0", "DatePlayed"],
  ] as const)(
    "a %s view asks a %s sort of a %s server as %s",
    (collectionType, sortBy, serverVersion, expected) => {
      expect(serverSortBy(sortBy, collectionType, serverVersion)).toBe(
        expected,
      );
    },
  );
});

describe("keepsPlaylistOrder", () => {
  test("is the playlist's Default sort and nothing else", () => {
    expect(keepsPlaylistOrder(true, "Default")).toBe(true);
    expect(keepsPlaylistOrder(true, "SortName")).toBe(false);
    expect(keepsPlaylistOrder(false, "Default")).toBe(false);
    expect(keepsPlaylistOrder(undefined, "Default")).toBe(false);
  });
});

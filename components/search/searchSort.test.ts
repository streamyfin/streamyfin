import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  SeerrSearchSort,
  seerrSortHasOrder,
  sortLibraryResults,
  sortSeerrResults,
} from "@/components/search/searchSort";

const item = (
  name: string,
  fields: Partial<BaseItemDto> = {},
): BaseItemDto => ({
  Name: name,
  ...fields,
});
const names = (items?: BaseItemDto[]) => items?.map((i) => i.Name);

describe("sortLibraryResults", () => {
  const items = [
    item("Big Buck Bunny", {
      CommunityRating: 6.5,
      ProductionYear: 2008,
      DateCreated: "2026-10-06T10:00:00Z",
    }),
    item("sintel", {
      CommunityRating: 7.2,
      ProductionYear: 2010,
      DateCreated: "2026-10-01T10:00:00Z",
    }),
    item("Elephants Dream", { ProductionYear: 2006 }),
  ];

  // Relevance is the order the server answered with.
  test("keeps the server's order for relevance", () => {
    expect(names(sortLibraryResults(items, "Relevance", "asc", "en"))).toEqual([
      "Big Buck Bunny",
      "sintel",
      "Elephants Dream",
    ]);
  });

  test("sorts by name, whatever the case", () => {
    expect(names(sortLibraryResults(items, "Name", "asc", "en"))).toEqual([
      "Big Buck Bunny",
      "Elephants Dream",
      "sintel",
    ]);
    expect(names(sortLibraryResults(items, "Name", "desc", "en"))).toEqual([
      "sintel",
      "Elephants Dream",
      "Big Buck Bunny",
    ]);
  });

  test("sorts names in the app's language", () => {
    const titles = [
      item("白蛇"),
      item("Avatar"),
      item("阿凡达"),
      item("霸王别姬"),
    ];
    expect(names(sortLibraryResults(titles, "Name", "asc", "zh-CN"))).toEqual([
      "阿凡达",
      "霸王别姬",
      "白蛇",
      "Avatar",
    ]);
  });

  // The server's SortName for a song starts with its disc and track numbers,
  // an episode's with its season and episode numbers.
  test("sorts a song by its name, not by its track number", () => {
    const songs = [
      item("Zebra", { SortName: "0001 - 0001 - Zebra" }),
      item("Apple", { SortName: "0001 - 0002 - Apple" }),
    ];
    expect(names(sortLibraryResults(songs, "Name", "asc", "en"))).toEqual([
      "Apple",
      "Zebra",
    ]);
  });

  test("sorts by year", () => {
    expect(
      names(sortLibraryResults(items, "ProductionYear", "desc", "en")),
    ).toEqual(["sintel", "Big Buck Bunny", "Elephants Dream"]);
  });

  test("sorts by date added", () => {
    expect(
      names(sortLibraryResults(items, "DateCreated", "desc", "en")),
    ).toEqual(["Big Buck Bunny", "sintel", "Elephants Dream"]);
  });

  // A title without a rating says nothing about where it ranks: it goes
  // after the rated ones in either order.
  test("puts what has no value last, in both orders", () => {
    expect(
      names(sortLibraryResults(items, "CommunityRating", "asc", "en")),
    ).toEqual(["Big Buck Bunny", "sintel", "Elephants Dream"]);
    expect(
      names(sortLibraryResults(items, "CommunityRating", "desc", "en")),
    ).toEqual(["sintel", "Big Buck Bunny", "Elephants Dream"]);
  });

  // What ties on the sort keeps the relevance order the server answered
  // with: two items on one date stay in the order they arrived.
  test("keeps the server's order between items that tie", () => {
    const tied = [
      item("zeta", { DateCreated: "2026-10-06T10:00:00Z" }),
      item("alpha", { DateCreated: "2026-10-06T10:00:00Z" }),
      item("omega"),
    ];
    expect(
      names(sortLibraryResults(tied, "DateCreated", "desc", "en")),
    ).toEqual(["zeta", "alpha", "omega"]);
    expect(
      names(sortLibraryResults(tied, "ProductionYear", "asc", "en")),
    ).toEqual(["zeta", "alpha", "omega"]);
  });

  test("leaves the results it was given alone", () => {
    const before = names(items);
    sortLibraryResults(items, "Name", "desc", "en");
    expect(names(items)).toEqual(before);
  });
});

describe("sortSeerrResults", () => {
  const results = [
    { title: "Barbie Mysteries", voteCount: 10, voteAverage: 7, popularity: 5 },
    { title: "Barbie", voteCount: 900, voteAverage: 6, popularity: 80 },
    { title: "Barbie 2", voteCount: 900, voteAverage: 8, popularity: 20 },
  ];
  const titles = (sorted?: { title: string }[]) => sorted?.map((r) => r.title);
  const title = (r: { title: string }) => r.title;

  const people = [
    { title: "Barbie Ferreira", popularity: 12 },
    { title: "Barbie", popularity: 3 },
  ];

  // The default has no direction: ascending used to put the exact title last.
  test("puts the exact title first by default, in both orders", () => {
    for (const order of ["asc", "desc"] as const) {
      expect(
        titles(sortSeerrResults(results, "DEFAULT", order, title, "barbie")),
      ).toEqual(["Barbie", "Barbie Mysteries", "Barbie 2"]);
    }
  });

  // The menu leaves the order out for a sort that has none, as for Relevance.
  test("has an order for every sort but the default", () => {
    expect(seerrSortHasOrder("DEFAULT")).toBe(false);
    expect(seerrSortHasOrder("VOTE_COUNT_AND_AVERAGE")).toBe(true);
    expect(seerrSortHasOrder("POPULARITY")).toBe(true);
  });

  // lodash sorts every field it gets no order for ascending, so the average
  // broke ties the wrong way round.
  test("sorts by vote count, then average, both in the order picked", () => {
    const sorted = (order: "asc" | "desc") =>
      titles(
        sortSeerrResults(
          results,
          SeerrSearchSort[
            SeerrSearchSort.VOTE_COUNT_AND_AVERAGE
          ] as unknown as SeerrSearchSort,
          order,
          title,
          "barbie",
        ),
      );
    expect(sorted("desc")).toEqual(["Barbie 2", "Barbie", "Barbie Mysteries"]);
    expect(sorted("asc")).toEqual(["Barbie Mysteries", "Barbie", "Barbie 2"]);
  });

  // The vote count says how many rated a title, not how popular it is now:
  // an old film with many votes stood above what everyone watches (#2249).
  test("sorts by popularity alone, whatever the vote count", () => {
    const films = [
      { title: "Old film", voteCount: 9000, popularity: 4 },
      { title: "New film", voteCount: 12, popularity: 310 },
      { title: "Known film", voteCount: 2500, popularity: 45 },
    ];
    expect(
      titles(sortSeerrResults(films, "POPULARITY", "desc", title, "film")),
    ).toEqual(["New film", "Known film", "Old film"]);
    expect(
      titles(sortSeerrResults(films, "POPULARITY", "asc", title, "film")),
    ).toEqual(["Old film", "Known film", "New film"]);
  });

  // Seerr's people have a popularity but no votes.
  test("sorts people by popularity", () => {
    expect(
      titles(sortSeerrResults(people, "POPULARITY", "desc", title, "barbie")),
    ).toEqual(["Barbie Ferreira", "Barbie"]);
  });
});

import { playlistSortParams } from "./playlistSort";

describe("playlistSortParams", () => {
  // Most playlists have never been played, and would come back in no order.
  test("lists the ones never played by name, whichever way the dates run", () => {
    expect(
      playlistSortParams({ by: "DatePlayed", order: "Descending" }),
    ).toEqual({
      sortBy: ["DatePlayed", "SortName"],
      sortOrder: ["Descending", "Ascending"],
    });
    expect(
      playlistSortParams({ by: "DatePlayed", order: "Ascending" }),
    ).toEqual({
      sortBy: ["DatePlayed", "SortName"],
      sortOrder: ["Ascending", "Ascending"],
    });
  });

  test("the name needs nothing to break a tie", () => {
    expect(playlistSortParams({ by: "SortName", order: "Descending" })).toEqual(
      { sortBy: ["SortName"], sortOrder: ["Descending"] },
    );
  });
});

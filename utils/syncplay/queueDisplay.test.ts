import { makeApi } from "@/test-utils/jellyfinApi";
import { syncPlayQueuePosterUrl, syncPlayQueueSubtitle } from "./queueDisplay";

const api = makeApi();

describe("syncPlayQueuePosterUrl", () => {
  test("shows an episode's series poster", () => {
    const url = syncPlayQueuePosterUrl(api, {
      Id: "episode-1",
      Type: "Episode",
      SeriesId: "series-1",
      SeriesPrimaryImageTag: "series-tag",
      ImageTags: { Primary: "still-tag" },
    });

    expect(url).toContain("/Items/series-1/Images/Primary?");
    expect(url).toContain("tag=series-tag");
  });

  test("shows a film's own poster", () => {
    const url = syncPlayQueuePosterUrl(api, {
      Id: "movie-1",
      Type: "Movie",
      ImageTags: { Primary: "poster-tag" },
    });

    expect(url).toContain("/Items/movie-1/Images/Primary?");
    expect(url).toContain("tag=poster-tag");
  });
});

describe("syncPlayQueueSubtitle", () => {
  test.each([
    ["both numbers", 1, 2, "Example Show · S1:E2"],
    ["a special", 0, 2, "Example Show · S0:E2"],
    ["no season", undefined, 1100, "Example Show · E1100"],
    ["a null season", null, 1100, "Example Show · E1100"],
    ["no episode", 1, undefined, "Example Show"],
    ["neither", undefined, undefined, "Example Show"],
  ])(
    "for an episode with %s",
    (_name, ParentIndexNumber, IndexNumber, expected) => {
      expect(
        syncPlayQueueSubtitle({
          Type: "Episode",
          SeriesName: "Example Show",
          ParentIndexNumber,
          IndexNumber,
        }),
      ).toBe(expected);
    },
  );
});

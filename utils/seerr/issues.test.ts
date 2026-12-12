import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { seerrIssueContext, seerrIssueSeasons } from "@/utils/seerr/issues";
import { MediaStatus, MediaType, type TvDetails } from "@/utils/seerr/types";

describe("Seerr issue targets", () => {
  test("identifies a Jellyfin movie by its TMDB id", () => {
    expect(
      seerrIssueContext({
        Type: "Movie",
        Name: "Arrival",
        ProviderIds: { Tmdb: "329865" },
      }),
    ).toEqual({
      mediaType: MediaType.MOVIE,
      tmdbId: 329865,
      title: "Arrival",
    });
  });

  test("reports an episode against its parent series with episode context", () => {
    const episode: BaseItemDto = {
      Type: "Episode",
      Name: "Cartman Gets an Anal Probe",
      SeriesName: "South Park",
      SeriesId: "series-1",
      ParentIndexNumber: 1,
      IndexNumber: 1,
      // An episode's TMDB id is not the series id Seerr's details route needs.
      ProviderIds: { Tmdb: "123456" },
    };
    const series: BaseItemDto = {
      Type: "Series",
      ProviderIds: { Tmdb: "2190" },
    };

    expect(seerrIssueContext(episode, series)).toEqual({
      mediaType: MediaType.TV,
      tmdbId: 2190,
      title: "South Park",
      seasonNumber: 1,
      episodeNumber: 1,
    });
  });

  test.each([undefined, "", "0", "12x"])(
    "has no target for invalid TMDB id %p",
    (tmdbId) => {
      expect(
        seerrIssueContext({
          Type: "Movie",
          ProviderIds: { Tmdb: tmdbId ?? null },
        }),
      ).toBeUndefined();
    },
  );

  test("lists only available regular seasons with their real episode counts", () => {
    const details = {
      seasons: [
        { seasonNumber: 3, episodeCount: 8 },
        { seasonNumber: 0, episodeCount: 4 },
        { seasonNumber: 1, episodeCount: 10 },
        { seasonNumber: 2, episodeCount: 9 },
      ],
      mediaInfo: {
        seasons: [
          { seasonNumber: 1, status: MediaStatus.AVAILABLE },
          { seasonNumber: 2, status: MediaStatus.PARTIALLY_AVAILABLE },
          { seasonNumber: 3, status: MediaStatus.PENDING },
        ],
      },
    } as unknown as TvDetails;

    expect(seerrIssueSeasons(details)).toEqual([
      { seasonNumber: 1, episodeCount: 10 },
      { seasonNumber: 2, episodeCount: 9 },
    ]);
  });
});

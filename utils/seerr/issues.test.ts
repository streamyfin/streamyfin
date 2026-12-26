import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import {
  canReportIssue,
  seerrIssueContext,
  seerrIssueSeasons,
} from "@/utils/seerr/issues";
import { Permission } from "@/utils/seerr/permissions";
import {
  MediaStatus,
  MediaType,
  type MovieDetails,
  type TvDetails,
} from "@/utils/seerr/types";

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

  // Seerr's own form offers none either: a season it does not hold has nothing
  // to report on.
  test("lists no season while none is available", () => {
    const details = {
      seasons: [{ seasonNumber: 1, episodeCount: 10 }],
      mediaInfo: {
        seasons: [{ seasonNumber: 1, status: MediaStatus.PENDING }],
      },
    } as unknown as TvDetails;

    expect(seerrIssueSeasons(details)).toEqual([]);
  });

  test("lists a season held in 4K only to those who may ask for 4K", () => {
    const details = {
      name: "South Park",
      seasons: [{ seasonNumber: 1, episodeCount: 10 }],
      mediaInfo: {
        seasons: [
          {
            seasonNumber: 1,
            status: MediaStatus.UNKNOWN,
            status4k: MediaStatus.AVAILABLE,
          },
        ],
      },
    } as unknown as TvDetails;
    const season = [{ seasonNumber: 1, episodeCount: 10 }];
    const settings = { series4kEnabled: true };

    expect(
      seerrIssueSeasons(details, Permission.REQUEST_4K_TV, settings),
    ).toEqual(season);
    expect(seerrIssueSeasons(details, Permission.REQUEST, settings)).toEqual(
      [],
    );
    expect(seerrIssueSeasons(details, Permission.REQUEST_4K_TV, {})).toEqual(
      [],
    );
  });
});

describe("canReportIssue", () => {
  const movie = (status: MediaStatus, status4k = MediaStatus.UNKNOWN) =>
    ({
      title: "Arrival",
      mediaInfo: { id: 44, status, status4k },
    }) as unknown as MovieDetails;
  const series = (status: MediaStatus, status4k = MediaStatus.UNKNOWN) =>
    ({
      name: "South Park",
      mediaInfo: { id: 55, status, status4k },
    }) as unknown as TvDetails;
  const REPORTER = Permission.REQUEST | Permission.CREATE_ISSUES;

  test.each([
    ["Create Issues", Permission.CREATE_ISSUES, true],
    ["Manage Issues", Permission.MANAGE_ISSUES, true],
    ["an administrator", Permission.ADMIN, true],
    ["View Issues alone", Permission.VIEW_ISSUES, false],
    ["a requester", Permission.REQUEST, false],
    // Seerr not signed in, or its user not read yet.
    ["nobody", Permission.NONE, false],
  ])("answers for %s", (_who, permissions, allowed) => {
    expect(canReportIssue(movie(MediaStatus.AVAILABLE), permissions)).toBe(
      allowed,
    );
  });

  test.each([
    ["an available film", movie(MediaStatus.AVAILABLE), true],
    ["a pending film", movie(MediaStatus.PENDING), false],
    ["a film being fetched", movie(MediaStatus.PROCESSING), false],
    ["a deleted film", movie(MediaStatus.DELETED), false],
    ["an available series", series(MediaStatus.AVAILABLE), true],
    ["a series held in part", series(MediaStatus.PARTIALLY_AVAILABLE), true],
    ["a pending series", series(MediaStatus.PENDING), false],
    ["a title Seerr never saw", { title: "Arrival" } as MovieDetails, false],
    ["no title", undefined, false],
  ])("answers for %s", (_what, details, allowed) => {
    expect(canReportIssue(details, REPORTER)).toBe(allowed);
  });

  test("counts the 4K copy when the server and the user have 4K", () => {
    const film = movie(MediaStatus.UNKNOWN, MediaStatus.AVAILABLE);
    const show = series(MediaStatus.UNKNOWN, MediaStatus.PARTIALLY_AVAILABLE);

    expect(
      canReportIssue(film, REPORTER | Permission.REQUEST_4K_MOVIE, {
        movie4kEnabled: true,
      }),
    ).toBe(true);
    expect(
      canReportIssue(show, REPORTER | Permission.REQUEST_4K, {
        series4kEnabled: true,
      }),
    ).toBe(true);
    // The server's 4K films say nothing of its series, nor the user's right.
    expect(
      canReportIssue(show, REPORTER | Permission.REQUEST_4K_MOVIE, {
        movie4kEnabled: true,
        series4kEnabled: true,
      }),
    ).toBe(false);
    expect(canReportIssue(film, REPORTER, { movie4kEnabled: true })).toBe(
      false,
    );
    expect(canReportIssue(film, REPORTER | Permission.REQUEST_4K_MOVIE)).toBe(
      false,
    );
  });
});

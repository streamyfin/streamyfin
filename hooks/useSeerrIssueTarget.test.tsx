import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { renderHook, waitFor } from "@testing-library/react-native";
import { useSeerrIssueTarget } from "@/hooks/useSeerrIssueTarget";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { MediaStatus, type TvDetails } from "@/utils/seerr/types";

const mockGetItem = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getLibraryApi: () => ({ getItem: mockGetItem }),
}));
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);

const mockSeerrApi = {
  axios: { defaults: { baseURL: "https://seerr.example" } },
  movieDetails: jest.fn(),
  tvDetails: jest.fn(),
};
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({
    seerrApi: mockSeerrApi,
    seerrUser: { id: 7 },
  }),
}));

const MOVIE: BaseItemDto = {
  Type: "Movie",
  Name: "Arrival",
  ProviderIds: { Tmdb: "329865" },
};

beforeEach(() => {
  mockGetItem.mockReset();
  mockSeerrApi.movieDetails.mockReset();
  mockSeerrApi.tvDetails.mockReset();
});

describe("useSeerrIssueTarget", () => {
  test("resolves Seerr's internal media id for a Jellyfin movie", async () => {
    mockSeerrApi.movieDetails.mockResolvedValue({ mediaInfo: { id: 44 } });

    const { result } = await renderHook(() => useSeerrIssueTarget(MOVIE), {
      wrapper: QueryWrapper,
    });

    await waitFor(() => expect(result.current.target?.mediaId).toBe(44));
    expect(mockSeerrApi.movieDetails).toHaveBeenCalledWith(329865);
    expect(mockGetItem).not.toHaveBeenCalled();
  });

  test("loads an episode's parent before resolving the Seerr series", async () => {
    const episode: BaseItemDto = {
      Type: "Episode",
      SeriesId: "series-1",
      SeriesName: "South Park",
      ParentIndexNumber: 2,
      IndexNumber: 3,
    };
    mockGetItem.mockResolvedValue({
      data: { Type: "Series", ProviderIds: { Tmdb: "2190" } },
    });
    mockSeerrApi.tvDetails.mockResolvedValue({
      mediaInfo: {
        id: 55,
        seasons: [{ seasonNumber: 2, status: MediaStatus.PARTIALLY_AVAILABLE }],
      },
      seasons: [{ seasonNumber: 2, episodeCount: 10 }],
    } as unknown as TvDetails);

    const { result } = await renderHook(() => useSeerrIssueTarget(episode), {
      wrapper: QueryWrapper,
    });

    await waitFor(() => expect(result.current.target?.mediaId).toBe(55));
    expect(mockGetItem).toHaveBeenCalledWith({
      itemId: "series-1",
      userId: "user-1",
    });
    expect(mockSeerrApi.tvDetails).toHaveBeenCalledWith(2190);
    expect(result.current.target).toMatchObject({
      seasonNumber: 2,
      episodeNumber: 3,
      seasons: [{ seasonNumber: 2, episodeCount: 10 }],
    });
  });

  test("does not ask Seerr when Jellyfin has no TMDB match", async () => {
    const { result } = await renderHook(
      () => useSeerrIssueTarget({ Type: "Movie", ProviderIds: {} }),
      { wrapper: QueryWrapper },
    );

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.target).toBeUndefined();
    expect(mockSeerrApi.movieDetails).not.toHaveBeenCalled();
    expect(mockSeerrApi.tvDetails).not.toHaveBeenCalled();
  });

  // Regression: a plugin-locked settings change swaps the Seerr client for a
  // different server. Without the server in the query key, the cache kept the
  // previous server's mediaInfo.id and could point a report at the wrong title.
  test("asks the new server again after the Seerr client's base URL changes", async () => {
    mockSeerrApi.movieDetails.mockResolvedValue({ mediaInfo: { id: 44 } });
    const { result, rerender } = await renderHook(
      () => useSeerrIssueTarget(MOVIE),
      { wrapper: QueryWrapper },
    );
    await waitFor(() => expect(result.current.target?.mediaId).toBe(44));

    mockSeerrApi.axios.defaults.baseURL = "https://other-seerr.example";
    mockSeerrApi.movieDetails.mockResolvedValue({ mediaInfo: { id: 99 } });
    await rerender({});

    await waitFor(() => expect(result.current.target?.mediaId).toBe(99));
    expect(mockSeerrApi.movieDetails).toHaveBeenCalledTimes(2);
  });
});

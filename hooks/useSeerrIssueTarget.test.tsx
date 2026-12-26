import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { renderHook, waitFor } from "@testing-library/react-native";
import { useSeerrIssueTarget } from "@/hooks/useSeerrIssueTarget";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { Permission } from "@/utils/seerr/permissions";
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
let mockSeerrUser: { id: number; permissions: number } | undefined;
let mockPublicSettings: Record<string, unknown>;
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: mockSeerrApi, seerrUser: mockSeerrUser }),
  seerrPublicSettingsQuery: () => ({
    queryKey: ["seerr", "settings", "public"],
    queryFn: async () => mockPublicSettings,
  }),
}));

const MOVIE: BaseItemDto = {
  Type: "Movie",
  Name: "Arrival",
  ProviderIds: { Tmdb: "329865" },
};

const AVAILABLE = { status: MediaStatus.AVAILABLE };

beforeEach(() => {
  mockSeerrUser = { id: 7, permissions: Permission.CREATE_ISSUES };
  mockPublicSettings = {};
  mockGetItem.mockReset();
  mockSeerrApi.movieDetails.mockReset();
  mockSeerrApi.tvDetails.mockReset();
});

describe("useSeerrIssueTarget", () => {
  test("resolves Seerr's internal media id for a Jellyfin movie", async () => {
    mockSeerrApi.movieDetails.mockResolvedValue({
      title: "Arrival",
      mediaInfo: { id: 44, ...AVAILABLE },
    });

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
      name: "South Park",
      mediaInfo: {
        id: 55,
        ...AVAILABLE,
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
    mockSeerrApi.movieDetails.mockResolvedValue({
      title: "Arrival",
      mediaInfo: { id: 44, ...AVAILABLE },
    });
    const { result, rerender } = await renderHook(
      () => useSeerrIssueTarget(MOVIE),
      { wrapper: QueryWrapper },
    );
    await waitFor(() => expect(result.current.target?.mediaId).toBe(44));

    mockSeerrApi.axios.defaults.baseURL = "https://other-seerr.example";
    mockSeerrApi.movieDetails.mockResolvedValue({
      title: "Arrival",
      mediaInfo: { id: 99, ...AVAILABLE },
    });
    await rerender({});

    await waitFor(() => expect(result.current.target?.mediaId).toBe(99));
    expect(mockSeerrApi.movieDetails).toHaveBeenCalledTimes(2);
  });

  // Seerr answers 403 to a report from someone without the right: the page
  // neither offers it nor asks Seerr about the title.
  test.each([
    ["without the right to report", { id: 7, permissions: Permission.REQUEST }],
    ["before Seerr's user is known", undefined],
  ])("has no target and asks nothing %s", async (_when, seerrUser) => {
    mockSeerrUser = seerrUser;
    const episode: BaseItemDto = { Type: "Episode", SeriesId: "series-1" };

    const { result, rerender } = await renderHook(
      ({ item }: { item: BaseItemDto }) => useSeerrIssueTarget(item),
      { wrapper: QueryWrapper, initialProps: { item: MOVIE } },
    );
    await rerender({ item: episode });

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.target).toBeUndefined();
    expect(mockSeerrApi.movieDetails).not.toHaveBeenCalled();
    expect(mockGetItem).not.toHaveBeenCalled();
  });

  test("has no target for a title Seerr does not hold yet", async () => {
    mockSeerrApi.movieDetails.mockResolvedValue({
      title: "Arrival",
      mediaInfo: { id: 44, status: MediaStatus.PENDING },
    });

    const { result } = await renderHook(() => useSeerrIssueTarget(MOVIE), {
      wrapper: QueryWrapper,
    });

    await waitFor(() =>
      expect(mockSeerrApi.movieDetails).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.target).toBeUndefined();
  });
});

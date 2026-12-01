import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { TVDiscover } from "@/components/seerr/discover/TVDiscover";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  makeSeerrApi,
  makeUseSeerr,
  SEERR_USER,
  type SeerrReply,
} from "@/test-utils/seerr";
import type {
  DiscoverSlider,
  MediaRequest,
  MovieResult,
  TvResult,
} from "@/utils/seerr/types";
import {
  DiscoverSliderType,
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from "@/utils/seerr/types";

// The Seerr client is the real `SeerrApi` on an adapter that answers from
// `reply` below; the hook that hands it out is the only thing replaced.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
// The request cards' season pills pan needs a native root; the double's
// gesture never fires.
jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);

const movieResults = (prefix: string, count: number): MovieResult[] =>
  Array.from({ length: count }, (_, index) => ({
    id: 10_000 + index,
    mediaType: MediaType.MOVIE,
    title: `${prefix} Movie ${index}`,
    originalTitle: `${prefix} Movie ${index}`,
    overview: `A film about ${index}.`,
    posterPath: `/${prefix}-movie-${index}.jpg`,
    backdropPath: `/${prefix}-movie-${index}-backdrop.jpg`,
    releaseDate: `2023-0${(index % 9) + 1}-15`,
    genreIds: [28],
    voteAverage: 7.2,
    voteCount: 500,
    popularity: 60,
    adult: false,
    originalLanguage: "en",
    video: false,
  }));

const tvResults = (prefix: string, count: number): TvResult[] =>
  Array.from({ length: count }, (_, index) => ({
    id: 20_000 + index,
    mediaType: MediaType.TV,
    name: `${prefix} Series ${index}`,
    originalName: `${prefix} Series ${index}`,
    overview: `A series about ${index}.`,
    posterPath: `/${prefix}-tv-${index}.jpg`,
    backdropPath: `/${prefix}-tv-${index}-backdrop.jpg`,
    firstAirDate: `2022-0${(index % 9) + 1}-01`,
    genreIds: [18],
    voteAverage: 7.8,
    voteCount: 900,
    popularity: 70,
    originCountry: ["US"],
    originalLanguage: "en",
  }));

const requests: MediaRequest[] = Array.from({ length: 6 }, (_, index) => ({
  id: 500 + index,
  type: index % 2 === 0 ? MediaType.MOVIE : MediaType.TV,
  status: MediaRequestStatus.PENDING,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  is4k: false,
  seasons:
    index % 2 === 0
      ? []
      : [1, 2].map((seasonNumber) => ({
          id: seasonNumber,
          seasonNumber,
          status: MediaRequestStatus.PENDING,
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
        })),
  media: {
    id: 900 + index,
    tmdbId: 31_000 + index,
    mediaType: index % 2 === 0 ? MediaType.MOVIE : MediaType.TV,
    status: MediaStatus.PENDING,
    status4k: MediaStatus.UNKNOWN,
    downloadStatus: [],
    downloadStatus4k: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  },
  requestedBy: SEERR_USER,
}));

const resultsPage = (results: unknown[]) => ({
  page: 1,
  totalPages: 1,
  totalResults: results.length,
  results,
});

const reply: SeerrReply = ({ url }) => {
  if (url === "/api/v1/request") {
    return { data: { pageInfo: { page: 1 }, results: requests } };
  }
  if (url === "/api/v1/media") {
    return {
      data: {
        pageInfo: { page: 1 },
        results: Array.from({ length: 8 }, (_, index) => ({
          id: 700 + index,
          tmdbId: 40_000 + index,
          mediaType: index % 2 === 0 ? MediaType.MOVIE : MediaType.TV,
          status: MediaStatus.AVAILABLE,
          jellyfinMediaId: `jellyfin-${index}`,
          downloadStatus: [],
          downloadStatus4k: [],
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: "2024-01-01T00:00:00.000Z",
        })),
      },
    };
  }
  // The recently added row looks each title up again.
  if (url?.startsWith("/api/v1/movie/")) {
    return { data: movieResults("added", 1)[0] };
  }
  if (url?.startsWith("/api/v1/tv/")) {
    return { data: tvResults("added", 1)[0] };
  }
  if (url === "/api/v1/discover/trending") {
    return { data: resultsPage(movieResults("trending", 12)) };
  }
  if (url === "/api/v1/discover/movies") {
    return { data: resultsPage(movieResults("popular", 12)) };
  }
  if (url === "/api/v1/discover/tv") {
    return { data: resultsPage(tvResults("popular", 12)) };
  }
  if (url?.startsWith("/api/v1/discover/genreslider/")) {
    return {
      data: Array.from({ length: 8 }, (_, index) => ({
        id: index + 1,
        name: `Genre ${index}`,
        backdrops: [`/genre-${index}.jpg`],
      })),
    };
  }
  return { data: {}, status: 200 };
};

const sliders: DiscoverSlider[] = [
  DiscoverSliderType.RECENT_REQUESTS,
  DiscoverSliderType.RECENTLY_ADDED,
  DiscoverSliderType.TRENDING,
  DiscoverSliderType.POPULAR_MOVIES,
  DiscoverSliderType.UPCOMING_MOVIES,
  DiscoverSliderType.POPULAR_TV,
  DiscoverSliderType.UPCOMING_TV,
  DiscoverSliderType.MOVIE_GENRES,
  DiscoverSliderType.TV_GENRES,
  DiscoverSliderType.STUDIOS,
  DiscoverSliderType.NETWORKS,
].map((type, index) => ({
  id: index + 1,
  type,
  order: index,
  enabled: true,
  isBuiltIn: true,
})) as DiscoverSlider[];

const seerrApi = makeSeerrApi(reply);
const mockUseSeerr = makeUseSeerr(seerrApi);

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

const focusables = () =>
  screen.container.queryAll((node) => typeof node.props.onFocus === "function");

describe("TVDiscover Performance", () => {
  test("mounts the enabled sliders and moves focus across their cards", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<TVDiscover sliders={sliders} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("trending Movie 0");
        await flushQueries();

        // Move across the rows' cards as the remote would.
        const nodes = focusables();
        for (let index = 0; index < Math.min(nodes.length, 12); index++) {
          if (index > 0) await fireEvent(nodes[index - 1], "blur");
          await fireEvent(nodes[index], "focus");
          await act(async () => {
            jest.advanceTimersByTime(50);
          });
        }
      },
    });
  });
});

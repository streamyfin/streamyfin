import SeerrPoster from "@/components/posters/SeerrPoster";
import { TVSeerrPosterCard } from "@/components/tv/TVSeerrPosterCard";
import { measureParentRerenders } from "@/test-utils/rerender";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";
import type { MovieResult, TvResult } from "@/utils/seerr/types";
import { MediaType } from "@/utils/seerr/types";

// No card here asks the server: the client only builds image URLs for it.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);

const seerrApi = makeSeerrApi(() => ({ data: {}, status: 200 }));
const mockUseSeerr = makeUseSeerr(seerrApi);

const movie: MovieResult = {
  id: 10_001,
  mediaType: MediaType.MOVIE,
  title: "The Movie",
  originalTitle: "The Movie",
  overview: "A film.",
  posterPath: "/movie.jpg",
  backdropPath: "/movie-backdrop.jpg",
  releaseDate: "2023-05-15",
  genreIds: [28],
  voteAverage: 7.2,
  voteCount: 500,
  popularity: 60,
  adult: false,
  originalLanguage: "en",
  video: false,
};

const series: TvResult = {
  id: 20_001,
  mediaType: MediaType.TV,
  name: "The Series",
  originalName: "The Series",
  overview: "A series.",
  posterPath: "/series.jpg",
  backdropPath: "/series-backdrop.jpg",
  firstAirDate: "2022-04-01",
  genreIds: [18],
  voteAverage: 7.8,
  voteCount: 900,
  popularity: 70,
  originCountry: ["US"],
  originalLanguage: "en",
};

const noop = () => {};

describe("Seerr posters", () => {
  test("a SeerrPoster re-renders when its parent updates", async () => {
    await measureParentRerenders(() => <SeerrPoster item={movie} />);
  });

  test("a horizontal SeerrPoster re-renders when its parent updates", async () => {
    await measureParentRerenders(() => (
      <SeerrPoster item={series} horizontal />
    ));
  });

  test("a TVSeerrPosterCard re-renders when its parent updates", async () => {
    await measureParentRerenders(() => (
      <TVSeerrPosterCard item={movie} onPress={noop} />
    ));
  });
});

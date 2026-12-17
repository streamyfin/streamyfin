import { renderHook, waitFor } from "@testing-library/react-native";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSeerrApi, makeUseSeerr, SEERR_USER } from "@/test-utils/seerr";
import { DiscoverSliderType, MediaType } from "@/utils/seerr/types";
import {
  useSeerrDiscoverTitles,
  useSeerrTitleDetails,
} from "./useSeerrDiscoverData";

jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));

const movie = { id: 42, mediaType: MediaType.MOVIE, title: "Arrival" };
let mockUseSeerr: ReturnType<typeof makeUseSeerr>;

test.each([
  ["genre", DiscoverSliderType.MOVIE_GENRES, "movies"],
  ["genre", DiscoverSliderType.TV_GENRES, "tv"],
  ["company", DiscoverSliderType.STUDIOS, "movies/studio/7"],
  ["company", DiscoverSliderType.NETWORKS, "tv/network/7"],
] as const)(
  "shares the client and user with the %s grid (%s)",
  async (kind, type, path) => {
    const api = makeSeerrApi(({ url, params }) => {
      if (url !== `/api/v1/discover/${path}` || params?.page !== 1) return;
      if (kind === "genre" && params.genre !== "7") return;
      return { data: { page: 1, totalPages: 1, results: [movie, movie] } };
    });
    mockUseSeerr = makeUseSeerr(api);
    const { result } = await renderHook(
      () => useSeerrDiscoverTitles({ kind, type, id: "7" }),
      { wrapper: QueryWrapper },
    );
    await waitFor(() => expect(result.current.titles).toEqual([movie]));
    expect(result.current.seerrApi).toBe(api);
    expect(result.current.seerrUser).toBe(SEERR_USER);
  },
);

test("loads title details through the caller's client", async () => {
  mockUseSeerr = makeUseSeerr(makeSeerrApi(() => undefined));
  const client = makeSeerrApi(({ url }) =>
    url === "/api/v1/movie/42" ? { data: movie } : undefined,
  );
  const { result } = await renderHook(
    () => useSeerrTitleDetails(client, MediaType.MOVIE, movie.id),
    { wrapper: QueryWrapper },
  );
  await waitFor(() => expect(result.current.data).toEqual(movie));
});

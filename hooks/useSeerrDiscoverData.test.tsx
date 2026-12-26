import { renderHook, waitFor } from "@testing-library/react-native";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";
import { MediaType } from "@/utils/seerr/types";
import { useSeerrTitleDetails } from "./useSeerrDiscoverData";

jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));

const movie = { id: 42, mediaType: MediaType.MOVIE, title: "Arrival" };
let mockUseSeerr: ReturnType<typeof makeUseSeerr>;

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

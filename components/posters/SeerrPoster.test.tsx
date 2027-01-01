import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { POSTER_ASPECT_RATIO } from "@/constants/Values";
import { MediaType, type MovieResult } from "@/utils/seerr/types";
import SeerrPoster from "./SeerrPoster";

jest.mock("expo-router", () => ({
  useSegments: () => ["(auth)", "(tabs)", "(search)"],
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/hooks/useSeerrCanRequest", () => ({
  useSeerrCanRequest: () => [false],
}));
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => {
    const { titleOf, yearOf } = jest.requireActual("@/utils/seerr/media");
    return {
      seerrApi: { imageProxy: (path: string) => `proxy:${path}` },
      getTitle: titleOf,
      getYear: yearOf,
      getMediaType: () => "movie",
    };
  },
}));

const item: MovieResult = {
  id: 438631,
  mediaType: MediaType.MOVIE,
  title: "Dune",
  releaseDate: "2021-09-15",
  posterPath: "/dune.jpg",
};

it.each([
  ["a poster", false, "w-28", POSTER_ASPECT_RATIO],
  ["a backdrop", true, "h-28", 1 / POSTER_ASPECT_RATIO],
] as const)(
  "gives its own box the shape of %s",
  async (_, horizontal, size, ratio) => {
    await render(<SeerrPoster item={item} horizontal={horizontal} />);

    const { className, style } = screen.getByTestId("seerr-poster-box").props;
    expect(className.split(" ")).toContain(size);
    expect(StyleSheet.flatten(style)?.aspectRatio).toBe(ratio);
  },
);

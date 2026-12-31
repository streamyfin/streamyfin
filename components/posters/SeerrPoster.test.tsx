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

// #2253: NativeWind keeps a class empty for good when it is rendered before a module that
// declares it has loaded. The poster built its aspect class at run time, and emptied it for
// every view that loaded later.
it("leaves the aspect class working for a view that loads after it", async () => {
  await render(<SeerrPoster item={item} />);

  const { GridSkeleton } =
    require("@/components/seerr/GridSkeleton") as typeof import("@/components/seerr/GridSkeleton");
  await render(<GridSkeleton index={0} />);

  const ratios = screen.container
    .queryAll((node) => node.type === "View")
    .map((node) => StyleSheet.flatten(node.props.style)?.aspectRatio)
    .filter((ratio) => ratio !== undefined);
  expect(ratios).toEqual([POSTER_ASPECT_RATIO]);
});

it("gives its own box the shape of a poster", async () => {
  await render(<SeerrPoster item={item} />);

  const box = StyleSheet.flatten(
    screen.getByTestId("seerr-poster-box").props.style,
  );
  expect(box.width).toBe(112);
  expect(box.aspectRatio).toBeCloseTo(POSTER_ASPECT_RATIO);
});

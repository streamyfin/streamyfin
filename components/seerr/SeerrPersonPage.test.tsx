import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import PersonPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/seerr/person/[personId]";
import { registerCSS } from "@/test-utils/registerCSS";

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ personId: "6384" }),
}));
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrRegion: "US", seerrLocale: "en" }),
}));
jest.mock("@/hooks/useSeerrPerson", () => ({
  useSeerrPerson: () => ({
    details: { id: 6384, name: "Keanu Reeves", biography: "A Canadian actor." },
    roles: [],
  }),
}));
jest.mock("@/components/seerr/tv/TVSeerrPersonPage", () => ({
  TVSeerrPersonPage: () => null,
}));
jest.mock("@/components/posters/SeerrPoster", () => () => null);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

/** The top margins drawn from the text up to the root. */
const topMarginsAbove = (text: string) => {
  const margins: number[] = [];
  let node = screen.getByText(text).parent;
  while (node) {
    const margin = StyleSheet.flatten(node.props.style)?.marginTop;
    if (typeof margin === "number") margins.push(margin);
    node = node.parent;
  }
  return margins;
};

// The slide show already spaces its parts with a gap, and a gap adds to a
// margin: with both, all that follows the birth line stood 16 pt too low.
test("leaves the space above the biography to the slide show's gap", async () => {
  registerCSS(".mt-4 { margin-top: 16px }");
  await render(<PersonPage />);

  expect(topMarginsAbove("A Canadian actor.")).toEqual([]);
});

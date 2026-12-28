import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { Colors } from "@/constants/Colors";
import { TVPosterCard } from "./TVPosterCard";
import { TVSeriesSeasonCard } from "./TVSeriesSeasonCard";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const imageUrl = "https://jellyfin.example.com/Items/m1/Images/Primary";

const cards = {
  TVPosterCard: (
    <TVPosterCard
      item={{ Id: "m1", Name: "Arrival", Type: "Movie" }}
      imageUrlGetter={() => imageUrl}
      width={200}
      onPress={() => {}}
    />
  ),
  "TVPosterCard without artwork": (
    <TVPosterCard
      item={{ Id: "m1", Name: "Arrival", Type: "Movie" }}
      imageUrlGetter={() => undefined}
      width={200}
      onPress={() => {}}
    />
  ),
  TVSeriesSeasonCard: (
    <TVSeriesSeasonCard
      title='Arrival'
      imageUrl={imageUrl}
      onPress={() => {}}
    />
  ),
};

const borders = () =>
  screen.container
    .queryAll((node) => {
      const { borderWidth } = StyleSheet.flatten(node.props.style) ?? {};
      return typeof borderWidth === "number" && borderWidth > 0;
    })
    .map((node) => StyleSheet.flatten(node.props.style));

// A transparent border kept its width without focus, and the card's dark
// background showed through it as a black edge around the artwork.
describe.each(Object.entries(cards))("%s", (_, card) => {
  test("has no border without focus, so the artwork reaches the edge", async () => {
    await render(card);
    expect(borders()).toEqual([]);
  });

  test("draws the white focus border over the artwork, and drops it on blur", async () => {
    await render(card);
    const title = screen.getByText("Arrival");
    const pressable = screen.container.queryAll(
      (node) => typeof node.props.onFocus === "function",
    )[0];

    await fireEvent(pressable, "focus");
    expect(borders()).toEqual([
      expect.objectContaining({
        position: "absolute",
        borderColor: Colors.white,
      }),
    ]);

    await fireEvent(pressable, "blur");
    expect(borders()).toEqual([]);
    expect(title).toBeOnTheScreen();
  });
});

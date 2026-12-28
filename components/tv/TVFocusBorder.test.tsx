import { fireEvent, render, screen } from "@testing-library/react-native";
import { PixelRatio, Platform, StyleSheet } from "react-native";
import { scaleSize } from "@/utils/scaleSize";
import { TVPosterCard } from "./TVPosterCard";
import { TVSeriesSeasonCard } from "./TVSeriesSeasonCard";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const imageUrl = "https://jellyfin.example.com/Items/m1/Images/Primary";

const posterCard = (url?: string) => (
  <TVPosterCard
    item={{ Id: "m1", Name: "Arrival", Type: "Movie" }}
    imageUrlGetter={() => url}
    width={200}
    onPress={() => {}}
  />
);

const cards = {
  TVPosterCard: posterCard(imageUrl),
  "TVPosterCard without artwork": posterCard(),
  TVSeriesSeasonCard: (
    <TVSeriesSeasonCard
      title='Arrival'
      imageUrl={imageUrl}
      onPress={() => {}}
    />
  ),
};

const cardPressable = () =>
  screen.container.queryAll(
    (node) => typeof node.props.onFocus === "function",
  )[0];

const borders = () =>
  screen.container.queryAll(
    (node) => StyleSheet.flatten(node.props.style)?.borderWidth > 0,
  );

const borderPosition = {
  position: "absolute",
  top: -scaleSize(1),
  right: -scaleSize(1),
  bottom: -scaleSize(1),
  left: -scaleSize(1),
} as const;

// A transparent border kept its width without focus, and the card's dark
// background showed through it as a black edge around the artwork.
test.each(Object.entries(cards))(
  "%s draws a white border over the artwork only while focused",
  async (_, card) => {
    await render(card);
    expect(borders()).toEqual([]);
    const title = screen.getByText("Arrival");
    const pressable = cardPressable();

    await fireEvent(pressable, "focus");
    const focusedBorders = borders();
    expect(focusedBorders).toHaveLength(1);
    expect(focusedBorders[0]).toHaveStyle({
      ...borderPosition,
      borderRadius: scaleSize(25),
      overflow: "hidden",
      borderWidth: scaleSize(2),
      borderColor: "#FFFFFF",
    });

    await fireEvent(pressable, "blur");
    expect(borders()).toEqual([]);
    expect(title).toBeOnTheScreen();
  },
);

test("draws the Android focus outline across the artwork's edge without clipping it", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "android");
  try {
    await render(cards.TVPosterCard);
    await fireEvent(cardPressable(), "focus");
    const outline = screen.container.queryAll(
      (node) => !!StyleSheet.flatten(node.props.style)?.outlineWidth,
    )[0];
    const gap = 0.8 / PixelRatio.get();
    expect(outline).toHaveStyle({
      ...borderPosition,
      borderRadius: scaleSize(25) - gap,
      outlineColor: "#FFFFFF",
      outlineWidth: scaleSize(2),
      outlineOffset: gap - scaleSize(2),
    });
    expect(
      StyleSheet.flatten(outline.parent?.props.style)?.overflow,
    ).toBeUndefined();
    expect(borders()).toEqual([]);
  } finally {
    platform.restore();
  }
});

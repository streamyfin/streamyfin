import { fireEvent, render, screen } from "@testing-library/react-native";
import { PixelRatio, Platform, StyleSheet } from "react-native";
import { scaleSize } from "@/utils/scaleSize";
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
        top: -scaleSize(1),
        borderColor: "#FFFFFF",
      }),
    ]);

    await fireEvent(pressable, "blur");
    expect(borders()).toEqual([]);
    expect(title).toBeOnTheScreen();
  });
});

test("draws the Android focus outline across the artwork's edge without clipping it", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "android");
  try {
    await render(cards.TVPosterCard);
    const pressable = screen.container.queryAll(
      (node) => typeof node.props.onFocus === "function",
    )[0];
    await fireEvent(pressable, "focus");
    const outline = screen.container.queryAll(
      (node) => !!StyleSheet.flatten(node.props.style)?.outlineWidth,
    )[0];
    expect(StyleSheet.flatten(outline.props.style)).toMatchObject({
      position: "absolute",
      top: -scaleSize(1),
      right: -scaleSize(1),
      bottom: -scaleSize(1),
      left: -scaleSize(1),
      borderRadius: scaleSize(25) - 0.8 / PixelRatio.get(),
      outlineColor: "#FFFFFF",
      outlineWidth: scaleSize(2),
      outlineOffset: 0.8 / PixelRatio.get() - scaleSize(2),
    });
    expect(
      StyleSheet.flatten(outline.parent?.props.style)?.overflow,
    ).toBeUndefined();
    expect(borders()).toEqual([]);
  } finally {
    platform.restore();
  }
});

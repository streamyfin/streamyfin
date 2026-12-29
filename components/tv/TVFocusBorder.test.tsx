import { fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { PixelRatio, Platform, StyleSheet } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { scaleSize } from "@/utils/scaleSize";
import { TVActorCard } from "./TVActorCard";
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

const cards = [
  { name: "TVPosterCard", card: posterCard(imageUrl), radius: 24 },
  { name: "TVPosterCard without artwork", card: posterCard(), radius: 24 },
  {
    name: "TVSeriesSeasonCard",
    card: (
      <TVSeriesSeasonCard
        title='Arrival'
        imageUrl={imageUrl}
        onPress={() => {}}
      />
    ),
    radius: 24,
  },
  {
    name: "TVActorCard",
    card: (
      <TVActorCard
        person={{ Id: "p1", Name: "Arrival", PrimaryImageTag: "portrait" }}
        onPress={() => {}}
      />
    ),
    radius: 70,
  },
];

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
test.each(cards)(
  "$name draws a white border over the artwork only while focused",
  async ({ card, radius }) => {
    const store = createStore();
    store.set(apiAtom, makeApi());
    await render(<Provider store={store}>{card}</Provider>);
    expect(borders()).toEqual([]);
    const title = screen.getByText("Arrival");
    const pressable = cardPressable();

    await fireEvent(pressable, "focus");
    const focusedBorders = borders();
    expect(focusedBorders).toHaveLength(1);
    expect(focusedBorders[0]).toHaveStyle({
      ...borderPosition,
      borderRadius: scaleSize(radius + 1),
      overflow: "hidden",
      borderWidth: scaleSize(2),
      borderColor: "#FFFFFF",
    });

    let ancestor = focusedBorders[0].parent;
    while (ancestor && ancestor !== pressable) {
      expect(StyleSheet.flatten(ancestor.props.style)?.overflow).not.toBe(
        "hidden",
      );
      ancestor = ancestor.parent;
    }
    expect(ancestor).toBe(pressable);

    await fireEvent(pressable, "blur");
    expect(borders()).toEqual([]);
    expect(title).toBeOnTheScreen();
  },
);

test("draws the Android focus outline across the artwork's edge without clipping it", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "android");
  try {
    await render(posterCard(imageUrl));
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

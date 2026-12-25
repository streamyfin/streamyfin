import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Button } from "react-native";
import { measureRenders } from "reassure";
import { TV_BACKDROP_DEBOUNCE_MS } from "@/constants/TVSizes";
import { makeItems } from "@/test-utils/baseItems";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";

stubReactNative({ isTV: true });

const { TVHeroCarousel } = require("./TVHeroCarousel");

const items = makeItems(10, "Movie");

const Driver = ({ initialItems }: { initialItems: BaseItemDto[] }) => {
  const [heroItems, setHeroItems] = useState(initialItems);
  return (
    <>
      <Button
        testID='refresh-hero-items'
        title='Refresh hero items'
        onPress={() =>
          setHeroItems((prev) => prev.map((item) => ({ ...item })))
        }
      />
      <TVHeroCarousel items={heroItems} />
    </>
  );
};

describe("TVHeroCarousel Performance", () => {
  test("focus moving across hero items updates active item and crossfades layers", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<TVHeroCarousel items={items} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // Wait for first item to mount
        await screen.findByText("Movie 0");

        // Find all focusable card pressables in the hero carousel
        const pressables = screen.container.queryAll(
          (node) =>
            node.props.accessible === true &&
            typeof node.props.onFocus === "function",
        );

        // Move focus across all items as the remote would, blurring the card it
        // leaves, then advance past the 300ms debounce + 50ms crossfade
        for (let i = 0; i < pressables.length; i++) {
          if (i > 0) await fireEvent(pressables[i - 1], "blur");
          await fireEvent(pressables[i], "focus");
          await act(async () => {
            jest.advanceTimersByTime(400);
          });
        }
      },
    });
  });

  test("keeps hero cards stable across repeated item refetches while focused", async () => {
    const { Wrapper } = createPerfWrapper();
    const initialItems = items.slice(0, 8);

    await measureRenders(<Driver initialItems={initialItems} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("Movie 0");

        const pressables = screen.container.queryAll(
          (node) =>
            node.props.accessible === true &&
            typeof node.props.onFocus === "function",
        );

        await fireEvent(pressables[1], "focus");
        await act(async () => {
          jest.advanceTimersByTime(TV_BACKDROP_DEBOUNCE_MS + 100);
        });

        for (let i = 0; i < 5; i++) {
          await act(async () => {
            await fireEvent.press(screen.getByTestId("refresh-hero-items"));
          });
          await act(async () => {
            jest.advanceTimersByTime(50);
          });
        }
      },
    });
  });
});

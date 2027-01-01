import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { getDefaultStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { Animated, StyleSheet } from "react-native";
import * as SafeAreaContext from "react-native-safe-area-context";
import { prefetchServerImage } from "@/components/common/ServerImage";
import {
  TV_BACKDROP_CROSSFADE_MS,
  TV_BACKDROP_DEBOUNCE_MS,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  defaultValues,
  settingsAtom,
  TVTypographyScale,
} from "@/utils/atoms/settings";
import * as scaleSizeModule from "@/utils/scaleSize";
import { getTVHeroLayout, TV_HERO_TEXT_FADE_DISTANCE } from "./tvHeroLayout";

stubReactNative({ isTV: true });

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/hooks/useAppRouter", () => () => ({ push: () => {} }));
// Navigation is not under test; the real module pulls in the downloads.
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "/items/page",
}));

const { TVHeroCarousel, TVHeroCarouselSkeleton } =
  require("./TVHeroCarousel") as typeof import("./TVHeroCarousel");

// The card draws the Thumb, so a Backdrop on screen is the hero's.
const WITH_BACKDROP: BaseItemDto = {
  Id: "with-backdrop",
  Name: "With Backdrop",
  Type: "Movie",
  ImageTags: { Thumb: "thumb" },
  BackdropImageTags: ["backdrop"],
  ImageBlurHashes: { Backdrop: { backdrop: "backdrop-blurhash" } },
};
const movie = (id: string): BaseItemDto => ({
  ...WITH_BACKDROP,
  Id: id,
  Name: id,
});

const WITHOUT_IMAGE: BaseItemDto = {
  Id: "without-image",
  Name: "Without Image",
  Type: "Movie",
};

const Wrapper = ({ children }: { children: ReactNode }) => (
  <JotaiProvider>
    <UnderNativeTabs>{children}</UnderNativeTabs>
  </JotaiProvider>
);

const heroBackdrops = () => screen.queryAllByTestId(/\/Images\/Backdrop/);

const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

const focusCard = async (index: number) => {
  const cards = screen.container.queryAll(
    (node) =>
      node.props.accessible === true &&
      typeof node.props.onFocus === "function",
  );
  await fireEvent(cards[index], "focus");
  await advance(TV_BACKDROP_DEBOUNCE_MS);
  return cards[index];
};

describe("TVHeroCarousel", () => {
  let parallelStops: jest.Mock[];

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    parallelStops = [];
    jest.spyOn(Animated, "timing").mockReturnValue({
      start: () => {},
      stop: () => {},
      reset: () => {},
    });
    // The native driver runs the fade off the JS thread, and in Jest it would
    // end at once. End it after its duration instead, as on a device.
    jest.spyOn(Animated, "parallel").mockImplementation(() => {
      let timer: ReturnType<typeof setTimeout>;
      let onEnd: ((result: { finished: boolean }) => void) | undefined;
      const end = (finished: boolean) => {
        const callback = onEnd;
        onEnd = undefined;
        callback?.({ finished });
      };
      // As in React Native, stopping reports an unfinished end at once.
      const stop = jest.fn(() => {
        clearTimeout(timer);
        end(false);
      });
      parallelStops.push(stop);
      return {
        start: (done) => {
          onEnd = done;
          timer = setTimeout(() => end(true), TV_BACKDROP_CROSSFADE_MS);
        },
        stop,
        reset: () => {},
      } as Animated.CompositeAnimation;
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("shows the first backdrop at full opacity without prefetching", async () => {
    await render(<TVHeroCarousel items={[WITH_BACKDROP]} />, {
      wrapper: Wrapper,
    });

    const backdrop = screen.getByTestId(/\/Images\/Backdrop/);
    expect(backdrop.parent?.parent?.children[0]).toBe(backdrop.parent);
    expect(backdrop.parent).toHaveStyle({ opacity: 1 });
    expect(backdrop.props).toMatchObject({
      priority: "high",
      cachePolicy: "disk",
      placeholder: { blurhash: "backdrop-blurhash" },
    });
    expect(prefetchServerImage).not.toHaveBeenCalled();
  });

  it("puts a backdrop that arrives mid-fade on the opposite layer", async () => {
    await render(
      <TVHeroCarousel items={[WITH_BACKDROP, movie("a"), movie("b")]} />,
      { wrapper: Wrapper },
    );

    await advance(60);
    await advance(TV_BACKDROP_CROSSFADE_MS);
    await focusCard(1);
    await advance(50);
    const aLayer = heroBackdrops().findIndex((image) =>
      image.props.testID.includes("/Items/a/"),
    );
    expect(aLayer).toBeGreaterThanOrEqual(0);

    await focusCard(2);
    await advance(50);
    const images = heroBackdrops();
    expect(images[aLayer]).toHaveProp(
      "testID",
      expect.stringContaining("/Items/a/"),
    );
    expect(images[1 - aLayer]).toHaveProp(
      "testID",
      expect.stringContaining("/Items/b/"),
    );
  });

  it("keeps the selected item by ID on refetch and falls back when removed", async () => {
    const selected = movie("selected");
    const { rerender } = await render(
      <TVHeroCarousel items={[WITH_BACKDROP, selected]} />,
      { wrapper: Wrapper },
    );

    await focusCard(1);
    expect(screen.getByText("selected")).toBeOnTheScreen();

    await rerender(
      <TVHeroCarousel
        items={[
          { ...WITH_BACKDROP },
          { ...selected, Name: "Updated Selection" },
        ]}
      />,
    );
    expect(screen.getByText("Updated Selection")).toBeOnTheScreen();

    await rerender(<TVHeroCarousel items={[WITH_BACKDROP]} />);
    expect(screen.getByText("With Backdrop")).toBeOnTheScreen();
  });

  it("reserves the full hero height without asking for TV focus", async () => {
    const { result } = await renderHook(() => ({
      sizes: useScaledTVSizes(),
      typography: useScaledTVTypography(),
    }));
    const { sizes, typography } = result.current;
    const { height: heroBoxHeight } = getTVHeroLayout({
      scale: defaultValues.tvTypographyScale,
      os: "ios",
      topInset: 0,
      typography,
      episode: sizes.posters.episode,
      smallGap: sizes.gaps.small,
    });
    await render(<TVHeroCarouselSkeleton />, { wrapper: UnderNativeTabs });

    const skeleton = screen.getByTestId("tv-hero-carousel-skeleton");
    expect(skeleton).toHaveStyle({ height: heroBoxHeight, width: "100%" });
    expect(skeleton).toHaveProp("focusable", false);
    expect(skeleton.props.hasTVPreferredFocus).toBeUndefined();
    expect(skeleton.children).toHaveLength(0);
  });

  it("keeps hero height and backdrop URL unchanged when tvOS top inset settles from 60 to 157", async () => {
    // tvOS runs at 1920x1080 where scaleSize is identity; Jest defaults to a
    // smaller window that would otherwise shrink the 157pt floor.
    jest.spyOn(scaleSizeModule, "scaleSize").mockImplementation((size) => size);
    const insetsSpy = jest
      .spyOn(SafeAreaContext, "useSafeAreaInsets")
      .mockReturnValue({ top: 60, right: 0, bottom: 0, left: 0 });

    const rootHeight = () => {
      const root = screen.toJSON();
      return root && !Array.isArray(root) ? root.props.style.height : undefined;
    };

    const { rerender } = await render(
      <TVHeroCarousel items={[WITH_BACKDROP]} />,
      { wrapper: Wrapper },
    );

    const heightBefore = rootHeight();
    expect(heightBefore).not.toBeUndefined();
    const backdropUrlBefore =
      screen.getByTestId(/\/Images\/Backdrop/).props.testID;

    insetsSpy.mockReturnValue({ top: 157, right: 0, bottom: 0, left: 0 });
    await rerender(<TVHeroCarousel items={[WITH_BACKDROP]} />);

    const heightAfter = rootHeight();
    expect(heightAfter).toBe(heightBefore);
    expect(screen.getByTestId(/\/Images\/Backdrop/).props.testID).toBe(
      backdropUrlBefore,
    );
    expect(prefetchServerImage).not.toHaveBeenCalled();
  });

  describe("when the page scrolls down to the rows", () => {
    const store = getDefaultStore();
    const before = store.get(settingsAtom);
    afterEach(() => act(async () => store.set(settingsAtom, before as never)));

    const openWith = async (scale: TVTypographyScale) => {
      jest
        .spyOn(scaleSizeModule, "scaleSize")
        .mockImplementation((size) => size);
      store.set(settingsAtom, { ...defaultValues, tvTypographyScale: scale });
      const scrollY = new Animated.Value(0);
      await render(
        <TVHeroCarousel items={[WITH_BACKDROP]} scrollY={scrollY} />,
        { wrapper: UnderNativeTabs },
      );
      return scrollY;
    };
    const heroText = () => screen.getByTestId("tv-hero-text");

    it.each([TVTypographyScale.Large, TVTypographyScale.ExtraLarge])(
      "takes its text from under the tab bar in %s, and back at the top",
      async (scale) => {
        const scrollY = await openWith(scale);
        expect(heroText()).toHaveStyle({ opacity: 1 });

        await act(async () => scrollY.setValue(TV_HERO_TEXT_FADE_DISTANCE));
        expect(heroText()).toHaveStyle({ opacity: 0 });

        await act(async () => scrollY.setValue(0));
        expect(heroText()).toHaveStyle({ opacity: 1 });
      },
    );

    it.each([TVTypographyScale.Small, TVTypographyScale.Default])(
      "leaves its text as it was in %s",
      async (scale) => {
        const scrollY = await openWith(scale);

        await act(async () => scrollY.setValue(400));

        expect(heroText()).toHaveStyle({ opacity: 1 });
      },
    );
  });

  // getItemImageUrl answers null for an item with no image, where the old
  // helper built an untagged URL; the crossfade returned early on that null
  // and the previous item's backdrop stayed behind the new item's title.
  it("takes the backdrop away when the focused item has no image", async () => {
    await render(<TVHeroCarousel items={[WITH_BACKDROP, WITHOUT_IMAGE]} />, {
      wrapper: Wrapper,
    });
    await advance(60 + TV_BACKDROP_CROSSFADE_MS);
    expect(heroBackdrops()).toHaveLength(1);

    await focusCard(1);
    await advance(TV_BACKDROP_CROSSFADE_MS);

    expect(heroBackdrops()).toHaveLength(0);
  });

  it("clears a finished fade-out while the next backdrop is still prefetching", async () => {
    await render(
      <TVHeroCarousel items={[WITH_BACKDROP, WITHOUT_IMAGE, movie("b")]} />,
      { wrapper: Wrapper },
    );
    expect(heroBackdrops()).toHaveLength(1);

    await focusCard(1);
    let resolvePrefetchB!: (value: boolean) => void;
    jest.mocked(prefetchServerImage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrefetchB = resolve;
        }),
    );
    await focusCard(2);
    await advance(TV_BACKDROP_CROSSFADE_MS);

    expect(heroBackdrops()).toHaveLength(0);

    await act(async () => {
      resolvePrefetchB(true);
    });
    await advance(50);

    const backdrops = heroBackdrops();
    expect(backdrops).toHaveLength(1);
    expect(backdrops[0]).toHaveProp(
      "testID",
      expect.stringContaining("/Items/b/"),
    );
  });

  it("does not brighten a fading backdrop when the next one interrupts", async () => {
    await render(
      <TVHeroCarousel
        items={[WITH_BACKDROP, WITHOUT_IMAGE, movie("b"), movie("c")]}
      />,
      { wrapper: Wrapper },
    );

    const setValue = jest.spyOn(Animated.Value.prototype, "setValue");
    await focusCard(1);
    await focusCard(2);
    await advance(50);

    // The first image is still there to fade out, from the opacity it had.
    expect(heroBackdrops()).toHaveLength(2);
    expect(setValue).not.toHaveBeenCalledWith(1);

    // An image replacing an image settles the one on screen again.
    await focusCard(3);
    await advance(50);

    expect(setValue).toHaveBeenCalledWith(1);
  });

  it("lets an in-flight fade run during the next prefetch and hides the incoming layer before swapping URLs", async () => {
    await render(
      <TVHeroCarousel items={[WITH_BACKDROP, movie("b"), movie("c")]} />,
      { wrapper: Wrapper },
    );

    // A (WITH_BACKDROP) starts on layer 0 at opacity 1; focus B to start A->B fade.
    await focusCard(1);
    await advance(50);
    const abStop = parallelStops[parallelStops.length - 1];
    expect(abStop).toBeDefined();
    expect(abStop).not.toHaveBeenCalled();

    // Focus C while A->B is mid-fade and hold C's prefetch open.
    let resolvePrefetchC!: (value: boolean) => void;
    jest.mocked(prefetchServerImage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrefetchC = resolve;
        }),
    );

    await advance(TV_BACKDROP_CROSSFADE_MS / 4);
    await focusCard(2);

    // A->B must continue running while C prefetches.
    expect(abStop).not.toHaveBeenCalled();

    const setValueSpy = jest.spyOn(Animated.Value.prototype, "setValue");

    // Once C finishes prefetching, stop A->B and reset incoming layer opacity to 0
    // before replacing A's URL on the opposite layer from B.
    await act(async () => {
      resolvePrefetchC(true);
    });

    expect(abStop).toHaveBeenCalledTimes(1);
    // The retained outgoing layer settles fully visible while the incoming
    // layer hides before the new fade starts.
    expect(setValueSpy).toHaveBeenCalledWith(1);
    expect(setValueSpy).toHaveBeenCalledWith(0);

    const images = heroBackdrops();
    expect(images[0]).toHaveProp(
      "testID",
      expect.stringContaining("/Items/c/"),
    );
    expect(images[0].parent).toHaveStyle({ opacity: 0 });
    expect(images[1]).toHaveProp(
      "testID",
      expect.stringContaining("/Items/b/"),
    );
  });

  it("stops an in-flight crossfade animation on unmount", async () => {
    const { unmount } = await render(
      <TVHeroCarousel items={[WITH_BACKDROP, movie("b")]} />,
      { wrapper: Wrapper },
    );

    await focusCard(1);
    await advance(50);
    const activeStop = parallelStops[parallelStops.length - 1];
    expect(activeStop).toBeDefined();
    expect(activeStop).not.toHaveBeenCalled();

    await unmount();

    expect(activeStop).toHaveBeenCalledTimes(1);
  });

  // The card's own border inset the thumb, and showed as a black edge around it
  // while the card had no focus.
  it("borders only the focused card, over its thumb", async () => {
    await render(<TVHeroCarousel items={[movie("first"), movie("second")]} />, {
      wrapper: Wrapper,
    });
    const borders = () =>
      screen.container.queryAll((node) => {
        const style = StyleSheet.flatten(node.props.style);
        return !!(style?.borderWidth && style.borderRadius);
      });

    expect(borders()).toEqual([]);

    const focusedCard = await focusCard(1);

    const focusedBorders = borders();
    expect(focusedBorders).toHaveLength(1);
    expect(focusedCard).toContainElement(focusedBorders[0]);
    expect(focusedBorders[0]).toHaveStyle({
      position: "absolute",
      borderColor: "#FFFFFF",
    });
  });

  // An episode of a "Season Unknown" read "Sundefined E1100 · The Episode".
  it.each([
    ["both numbers", 1, 2, "S1 E2 · The Episode"],
    ["a special", 0, 2, "S0 E2 · The Episode"],
    ["no season", undefined, 1100, "E1100 · The Episode"],
    ["a null season", null, 1100, "E1100 · The Episode"],
    ["no episode", 1, undefined, "The Episode"],
    ["neither", undefined, undefined, "The Episode"],
  ])(
    "names an episode with %s",
    async (_name, ParentIndexNumber, IndexNumber, expected) => {
      await render(
        <TVHeroCarousel
          items={[
            {
              ...WITH_BACKDROP,
              Type: "Episode",
              Name: "The Episode",
              SeriesName: "Example Show",
              ParentIndexNumber,
              IndexNumber,
            },
          ]}
        />,
        { wrapper: Wrapper },
      );

      expect(screen.getByText(expected)).toBeOnTheScreen();
    },
  );
});

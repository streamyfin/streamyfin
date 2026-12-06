import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { Animated, Dimensions } from "react-native";
import * as SafeAreaContext from "react-native-safe-area-context";
import { prefetchServerImage } from "@/components/common/ServerImage";
import {
  TV_BACKDROP_CROSSFADE_MS,
  TV_BACKDROP_DEBOUNCE_MS,
  TVOS_TAB_BAR_TOP_INSET,
  useScaledTVSizes,
} from "@/constants/TVSizes";
import { stubReactNative } from "@/test-utils/reactNative";
import * as scaleSizeModule from "@/utils/scaleSize";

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
  <JotaiProvider>{children}</JotaiProvider>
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
};

describe("TVHeroCarousel", () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    jest.spyOn(Animated, "timing").mockReturnValue({
      start: () => {},
      stop: () => {},
      reset: () => {},
    });
    // The native driver runs the fade off the JS thread, and in Jest it would
    // end at once. End it after its duration instead, as on a device.
    jest.spyOn(Animated, "parallel").mockImplementation(() => {
      let timer: ReturnType<typeof setTimeout>;
      return {
        start: (done) => {
          timer = setTimeout(
            () => done?.({ finished: true }),
            TV_BACKDROP_CROSSFADE_MS,
          );
        },
        stop: () => clearTimeout(timer),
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
    const { result } = await renderHook(useScaledTVSizes);
    const heroBoxHeight =
      Dimensions.get("window").height * result.current.padding.heroHeight +
      scaleSizeModule.scaleSize(TVOS_TAB_BAR_TOP_INSET) +
      scaleSizeModule.scaleSize(145);
    await render(<TVHeroCarouselSkeleton />);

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

    const { rerender } = await render(
      <TVHeroCarousel items={[WITH_BACKDROP]} />,
      { wrapper: Wrapper },
    );

    const rootBefore = screen.toJSON();
    expect(rootBefore && !Array.isArray(rootBefore)).toBe(true);
    const heightBefore =
      rootBefore && !Array.isArray(rootBefore)
        ? rootBefore.props.style.height
        : undefined;
    const backdropUrlBefore =
      screen.getByTestId(/\/Images\/Backdrop/).props.testID;

    insetsSpy.mockReturnValue({ top: 157, right: 0, bottom: 0, left: 0 });
    await rerender(<TVHeroCarousel items={[WITH_BACKDROP]} />);

    const rootAfter = screen.toJSON();
    expect(rootAfter && !Array.isArray(rootAfter)).toBe(true);
    const heightAfter =
      rootAfter && !Array.isArray(rootAfter)
        ? rootAfter.props.style.height
        : undefined;
    expect(heightAfter).toBe(heightBefore);
    expect(screen.getByTestId(/\/Images\/Backdrop/).props.testID).toBe(
      backdropUrlBefore,
    );
    expect(prefetchServerImage).not.toHaveBeenCalled();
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
});

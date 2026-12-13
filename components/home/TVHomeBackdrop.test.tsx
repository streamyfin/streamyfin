import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, screen } from "@testing-library/react-native";
import { createRef } from "react";
import { Animated } from "react-native";
import { prefetchServerImage } from "@/components/common/ServerImage";
import {
  TV_BACKDROP_CROSSFADE_MS,
  TV_BACKDROP_DEBOUNCE_MS,
} from "@/constants/TVSizes";
import { TVHomeBackdrop, type TVHomeBackdropRef } from "./TVHomeBackdrop";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
// TVSizes reads the typography scale from the settings, which pull in the
// whole settings UI; the backdrop only needs its timings.

/** An item with a backdrop, or with no image at all when its id says so. */
const item = (id: string): BaseItemDto => ({
  Id: id,
  Type: "Movie",
  BackdropImageTags: id.startsWith("bare") ? [] : [`tag-${id}`],
});

/** Which item's backdrop each layer holds, in drawing order. */
const layers = () => {
  const root = screen.toJSON() as { children?: { children?: unknown[] }[] };
  return (root.children ?? []).slice(0, 2).map((layer) => {
    const image = layer.children?.[0] as { props?: { testID?: string } };
    return image?.props?.testID?.match(/\/Items\/([^/]+)\//)?.[1] ?? null;
  });
};

describe("TVHomeBackdrop", () => {
  let parallelStops: jest.Mock[];

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    parallelStops = [];
    // A spec that slows the prefetch down must not slow the next one.
    jest.mocked(prefetchServerImage).mockImplementation(async () => true);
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
        start: (done?: (result: { finished: boolean }) => void) => {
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

  const focus = async (
    ref: React.RefObject<TVHomeBackdropRef | null>,
    id: string,
  ) => {
    await act(async () => {
      ref.current?.handleItemFocus(item(id));
    });
    // Past the debounce, then the prefetch and the short wait before the fade.
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_DEBOUNCE_MS);
    });
    await act(async () => {
      jest.advanceTimersByTime(60);
    });
  };

  it("loads both backdrop layers at high priority with disk caching", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);

    await focus(ref, "a");
    await focus(ref, "b");

    const backdrops = screen.getAllByTestId(/\/Images\/Backdrop/);
    expect(backdrops).toHaveLength(2);
    for (const backdrop of backdrops) {
      expect(backdrop).toHaveProp("cachePolicy", "disk");
      expect(backdrop).toHaveProp("priority", "high");
    }
  });

  // An image that arrived while the previous one was still fading in used to
  // be put on that same layer: the half-faded image was cut away at once.
  it("fades a backdrop that arrives mid-fade over the other layer", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);

    await focus(ref, "a");
    expect(layers()).toEqual([null, "a"]);

    // Focus moves on before a's fade has finished.
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS / 4);
    });
    await focus(ref, "b");

    expect(layers()).toEqual(["b", "a"]);
  });

  // The layer used to flip when the image was given to it, 50 ms before the
  // fade. With a slow prefetch, an image arriving in between went onto the
  // layer on screen and replaced it at once.
  it("puts a backdrop that arrives before the fade starts on the hidden layer", async () => {
    const PREFETCH_MS = 300;
    jest
      .mocked(prefetchServerImage)
      .mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(true), PREFETCH_MS),
          ),
      );
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);
    const advance = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
    };

    // x is on screen, on layer 1.
    await act(async () => {
      ref.current?.handleItemFocus(item("x"));
    });
    await advance(TV_BACKDROP_DEBOUNCE_MS);
    await advance(PREFETCH_MS);
    await advance(60 + TV_BACKDROP_CROSSFADE_MS);
    expect(layers()).toEqual([null, "x"]);

    // a starts loading; b arrives once a is loaded but before its fade.
    await act(async () => {
      ref.current?.handleItemFocus(item("a"));
    });
    await advance(TV_BACKDROP_DEBOUNCE_MS + 10);
    await act(async () => {
      ref.current?.handleItemFocus(item("b"));
    });
    await advance(TV_BACKDROP_DEBOUNCE_MS);
    await advance(PREFETCH_MS + 60);

    expect(layers()).toEqual(["b", "x"]);
  });

  // getItemImageUrl answers null for an item with no image, where the old
  // helper built an untagged URL; the crossfade returned early on that null
  // and the previous item's backdrop stayed behind the new one.
  it("fades the backdrop out when the focused item has no image", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);
    await focus(ref, "a");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });
    expect(layers()).toEqual([null, "a"]);

    await focus(ref, "bare");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });

    expect(layers()).toEqual([null, null]);
  });

  it("clears a finished fade-out while the next backdrop is still prefetching", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);
    await focus(ref, "a");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });
    expect(layers()).toEqual([null, "a"]);

    await focus(ref, "bare");
    let resolvePrefetchB!: (value: boolean) => void;
    jest.mocked(prefetchServerImage).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrefetchB = resolve;
        }),
    );
    await act(async () => {
      ref.current?.handleItemFocus(item("b"));
    });
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_DEBOUNCE_MS);
    });
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });

    expect(layers()).toEqual([null, null]);

    await act(async () => {
      resolvePrefetchB(true);
    });
    await act(async () => {
      jest.advanceTimersByTime(60);
    });
    expect(layers()).toEqual(["b", null]);
  });

  it("does not brighten a fading backdrop when the next one interrupts", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);
    await focus(ref, "a");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });

    const setValue = jest.spyOn(Animated.Value.prototype, "setValue");
    await focus(ref, "bare");
    await focus(ref, "b");

    // "a" is still there to fade out, from the opacity it had reached.
    expect(layers()).toEqual(["b", "a"]);
    expect(setValue).not.toHaveBeenCalledWith(1);

    // An image replacing an image settles the one on screen again.
    await focus(ref, "c");

    expect(setValue).toHaveBeenCalledWith(1);
  });

  it("fades the next backdrop in after an item with no image", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);
    await focus(ref, "a");
    await focus(ref, "bare");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });

    await focus(ref, "b");

    expect(layers()).toContain("b");
  });

  it("lets an in-flight fade run during the next prefetch and hides the incoming layer before swapping URLs", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    await render(<TVHomeBackdrop ref={ref} />);

    // Put A on layer 1 and finish its fade.
    await focus(ref, "a");
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS);
    });
    expect(layers()).toEqual([null, "a"]);

    // Focus B to start A->B crossfade (B on layer 0, A fading out on layer 1).
    await focus(ref, "b");
    expect(layers()).toEqual(["b", "a"]);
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

    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_CROSSFADE_MS / 4);
    });
    await act(async () => {
      ref.current?.handleItemFocus(item("c"));
    });
    await act(async () => {
      jest.advanceTimersByTime(TV_BACKDROP_DEBOUNCE_MS);
    });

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
    expect(layers()).toEqual(["b", "c"]);
  });

  it("stops an in-flight crossfade animation on unmount", async () => {
    const ref = createRef<TVHomeBackdropRef>();
    const { unmount } = await render(<TVHomeBackdrop ref={ref} />);

    await focus(ref, "a");
    const activeStop = parallelStops[parallelStops.length - 1];
    expect(activeStop).toBeDefined();
    expect(activeStop).not.toHaveBeenCalled();

    await unmount();

    expect(activeStop).toHaveBeenCalledTimes(1);
  });
});

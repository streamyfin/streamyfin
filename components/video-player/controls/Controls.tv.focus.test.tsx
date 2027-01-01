import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ComponentProps, useState } from "react";
import { Platform, StyleSheet, type ViewStyle } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Controls } from "@/components/video-player/controls/Controls.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import type {
  DownloadedItem,
  MediaTimeSegment,
} from "@/providers/Downloads/types";
import { JotaiQueryWrapper } from "@/test-utils/queryWrapper";
import { makeSharedValue } from "@/test-utils/reanimated";
import { androidHold, remote } from "@/test-utils/tvRemote";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => !mockSheetOpen,
}));
jest.mock(
  "@/hooks/useTVEventHandler",
  () => jest.requireActual("@/test-utils/tvRemote").tvEventHandlerModule,
);
// The segments come from the download, through the real lookup.
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => true,
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));
jest.mock("@/components/video-player/controls/contexts/VideoContext", () => ({
  useVideoContext: () => ({ subtitleTracks: [], audioTracks: [] }),
}));

type Host = ReturnType<typeof screen.getByText>;

type TV = "Android TV" | "Apple TV";

let mockSheetOpen = false;

const RUNTIME_SECONDS = 1440;
const episode = (Id: string): BaseItemDto => ({
  Id,
  Name: Id,
  Type: "Episode",
  SeriesId: "series-1",
  RunTimeTicks: RUNTIME_SECONDS * JELLYFIN_TICKS_PER_SECOND,
});
const source: MediaSourceInfo = {
  Id: "source-1",
  RunTimeTicks: RUNTIME_SECONDS * JELLYFIN_TICKS_PER_SECOND,
  MediaStreams: [],
};
const range = (startTime: number, endTime: number): MediaTimeSegment[] => [
  { startTime, endTime, text: "" },
];
const downloadOf = (segments: Partial<DownloadedItem>) =>
  [{ item: episode("ep1"), ...segments }] as DownloadedItem[];

const seek = jest.fn();
const togglePlay = jest.fn();
const goToNextItem = jest.fn();

const Player = (props: Partial<ComponentProps<typeof Controls>>) => {
  const [showControls, setShowControls] = useState(true);
  return (
    <Controls
      item={ep1}
      mediaSource={source}
      isPlaying
      isBuffering={false}
      showControls={showControls}
      setShowControls={setShowControls}
      togglePlay={togglePlay}
      play={noop}
      pause={noop}
      seek={seek}
      progress={progress}
      isSeeking={isSeeking}
      cacheProgress={cacheProgress}
      goToNextItem={goToNextItem}
      {...props}
    />
  );
};
const noop = () => {};
const ep0 = episode("ep0");
const ep1 = episode("ep1");
const ep2 = episode("ep2");
let progress: SharedValue<number>;
let isSeeking: SharedValue<boolean>;
let cacheProgress: SharedValue<number>;

const hosts = (node: Host): Host[] => [
  node,
  ...node.children.flatMap((child) =>
    typeof child === "string" ? [] : hosts(child as Host),
  ),
];
const canFocus = (host: Host) => host.props.focusable === true;
const wantsFocus = (host: Host) => host.props.hasTVPreferredFocus === true;

/**
 * Which view the TV gives the focus to, and so the OK key. A view that starts
 * asking for it gets it, mounted or not (hasTVPreferredFocus turning true calls
 * requestFocus, ReactViewManager.kt). Failing that, while nothing holds it, the
 * first view that turns focusable does (ViewRootImpl.focusableViewAvailable), on
 * Android TV only: Apple TV left a card that came back without it.
 *
 * A view that goes is recycled with the prop still on, on both platforms: the
 * next one to mount with it changes nothing, and gets the focus only through
 * requestTVFocus. No blur reaches a view that is gone.
 */
const tvFocus = (tv: TV) => {
  let known = new Map<Host, { can: boolean; wants: boolean }>();
  let focused: Host | null = null;
  let recycled = 0;
  // The page under the player keeps the focus until the transition ends.
  let pageBelow = true;
  const mounted = () => hosts(screen.root as Host);
  const moveTo = async (host: Host | null) => {
    if (host === focused) return;
    const left = focused;
    focused = host;
    if (left && mounted().includes(left)) await fireEvent(left, "blur");
    if (host) await fireEvent(host, "focus");
  };
  let asked: Host | null = null;
  jest.mocked(requestTVFocus).mockImplementation((view) => {
    // The ref and the host share the press handler of their Pressable.
    const onClick = (view as Host | null | undefined)?.props.onClick;
    asked = mounted().find((host) => host.props.onClick === onClick) ?? asked;
  });
  const settle = async () => {
    const now = mounted();
    let next =
      focused && now.includes(focused) && canFocus(focused) ? focused : null;
    for (const [host, before] of known) {
      if (before.wants && !now.includes(host)) recycled += 1;
    }
    for (const host of now) {
      const before = known.get(host);
      const reused = !before && wantsFocus(host) && recycled > 0;
      if (reused) recycled -= 1;
      if (wantsFocus(host) && !before?.wants && !reused) {
        next = host;
        pageBelow = false;
      } else if (
        tv === "Android TV" &&
        canFocus(host) &&
        !before?.can &&
        !next &&
        !pageBelow
      ) {
        next = host;
      }
    }
    if (asked && now.includes(asked) && canFocus(asked)) next = asked;
    asked = null;
    known = new Map(
      now.map((host) => [
        host,
        { can: canFocus(host), wants: wantsFocus(host) },
      ]),
    );
    await moveTo(next);
  };
  return {
    settle,
    pageBelowLeaves: () => {
      pageBelow = false;
    },
    /** An arrow that takes the viewer to the card. */
    upToCard: async (label: string) => {
      let host: Host | null = screen.getByText(label);
      while (host && !canFocus(host)) host = host.parent;
      await remote("up");
      await moveTo(host);
    },
    /** An arrow that takes the viewer to the first of the buttons in use. */
    downToButtons: async () => {
      const buttons = hosts(screen.getByTestId("tv-controls-buttons"));
      await remote("down");
      await moveTo(buttons.find(canFocus) ?? null);
    },
    pressOK: async () => {
      if (focused) await fireEvent.press(focused);
      await remote("select");
      await settle();
    },
  };
};

/** The player as it opens on ep1, `atSeconds` in, before ep2 is known. */
const open = async (
  atSeconds: number,
  segments?: Partial<DownloadedItem>,
  tv: TV = "Android TV",
) => {
  progress = makeSharedValue(
    atSeconds * 1000,
  ) as unknown as SharedValue<number>;
  isSeeking = makeSharedValue(false) as unknown as SharedValue<boolean>;
  cacheProgress = makeSharedValue(0) as unknown as SharedValue<number>;
  const route = {
    item: {
      ...ep1,
      UserData: {
        Key: "ep1",
        PlaybackPositionTicks: atSeconds * JELLYFIN_TICKS_PER_SECOND,
      },
    } as BaseItemDto,
    downloadedFiles: segments && downloadOf(segments),
  };
  const { rerender } = await render(<Player {...route} />, {
    wrapper: JotaiQueryWrapper,
  });
  const focus = tvFocus(tv);
  await focus.settle();
  const settled = async (props = {}) => {
    await rerender(<Player {...route} {...props} />);
    await act(async () => jest.advanceTimersByTime(100));
    await focus.settle();
  };
  return { focus, settled };
};

describe("OK as the TV player opens", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // The controls are up for the first seconds and nothing in them asked for the
  // focus. Android gave it to the button that turned focusable once the next
  // episode was known: its own.
  test("skips the intro on screen, and leaves the next episode alone", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(5, 90),
    });
    await settled();
    expect(screen.getByText("player.skip_intro")).toBeTruthy();
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });

    await focus.pressOK();

    expect(goToNextItem).not.toHaveBeenCalled();
    expect(seek).toHaveBeenCalledWith(90_000);
  });

  // From the second episode on, "previous episode" turns focusable first.
  test("pauses when no card is up, whichever episodes are around", async () => {
    const goToPreviousItem = jest.fn();
    const { focus, settled } = await open(200);
    focus.pageBelowLeaves();
    await settled({ previousItem: ep0, nextItem: ep2, goToPreviousItem });

    await focus.pressOK();

    expect(togglePlay).toHaveBeenCalledTimes(1);
    expect(goToPreviousItem).not.toHaveBeenCalled();
    expect(goToNextItem).not.toHaveBeenCalled();
  });

  test("skips the credits when the episode opens inside them", async () => {
    const { focus, settled } = await open(1300, {
      creditSegments: range(1290, 1380),
    });
    await settled();
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    expect(screen.getByText("player.skip_credits")).toBeTruthy();

    await focus.pressOK();

    expect(goToNextItem).not.toHaveBeenCalled();
    expect(seek).toHaveBeenCalledWith(1_380_000);
  });

  test("plays the next episode when its card is up", async () => {
    const { focus, settled } = await open(RUNTIME_SECONDS - 5);
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    expect(screen.getByText("player.next_episode")).toBeTruthy();

    await focus.pressOK();

    expect(goToNextItem).toHaveBeenCalledTimes(1);
    expect(togglePlay).not.toHaveBeenCalled();
  });

  // Someone on their way to the subtitles must not skip the intro instead.
  test("stays with the viewer when the card comes after a first key", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(30, 90),
    });
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    await remote("right");

    await act(async () => progress.set(40_000));
    await settled({ nextItem: ep2 });
    expect(screen.getByText("player.skip_intro")).toBeTruthy();
    await focus.pressOK();

    expect(seek).not.toHaveBeenCalled();
    expect(togglePlay).toHaveBeenCalledTimes(1);
  });

  // Holding an arrow seeks without the event a plain key sends.
  test("stays with the viewer when a held arrow brings the card", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(30, 90),
    });
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    await androidHold("longRight");

    await act(async () => progress.set(40_000));
    await settled({ nextItem: ep2 });
    expect(screen.getByText("player.skip_intro")).toBeTruthy();
    await focus.pressOK();

    expect(seek).not.toHaveBeenCalledWith(90_000);
    expect(togglePlay).toHaveBeenCalledTimes(1);
  });

  // The viewer may be on the progress bar by the time the intro ends.
  test.each(["android", "ios"] as const)(
    "does not call the viewer back to play when the card goes, %s",
    async (platform) => {
      const os = jest.replaceProperty(Platform, "OS", platform);
      const { focus, settled } = await open(20, {
        introSegments: range(5, 90),
      });
      focus.pageBelowLeaves();
      await settled({ nextItem: ep2 });
      await focus.downToButtons();
      jest.mocked(requestTVFocus).mockClear();

      await act(async () => progress.set(95_000));
      await settled({ nextItem: ep2 });
      await act(async () => jest.advanceTimersByTime(500));
      os.restore();

      expect(screen.queryByText("player.skip_intro")).toBeNull();
      expect(requestTVFocus).not.toHaveBeenCalled();
    },
  );

  test("hands the focus to play when the card goes by itself", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(5, 90),
    });
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    jest.mocked(requestTVFocus).mockClear();

    await act(async () => progress.set(95_000));
    await settled({ nextItem: ep2 });
    // The prop alone is not enough everywhere: play is also asked for by hand.
    expect(requestTVFocus).toHaveBeenCalled();
    await focus.pressOK();

    expect(togglePlay).toHaveBeenCalledTimes(1);
    expect(goToNextItem).not.toHaveBeenCalled();
  });

  // Two views that ask at once: Apple TV gives it back to play on a new layout.
  test("lets the card alone ask for the focus", async () => {
    const { settled } = await open(20, { introSegments: range(5, 90) });
    await settled({ nextItem: ep2 });
    expect(screen.getByText("player.skip_intro")).toBeTruthy();

    expect(hosts(screen.root as Host).filter(wantsFocus)).toHaveLength(1);
  });

  test("still skips the intro once the controls have gone", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(5, 90),
    });
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    await act(async () => jest.advanceTimersByTime(6000));
    await focus.settle();

    await focus.pressOK();

    expect(seek).toHaveBeenCalledWith(90_000);
    expect(togglePlay).not.toHaveBeenCalled();
  });
});

// Playback goes back out of the card's range, then into it again: a seek back.
describe.each<TV>(["Android TV", "Apple TV"])(
  "a card that comes back, %s",
  (tv) => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      mockSheetOpen = false;
      jest.useRealTimers();
    });

    const cards = [
      ["skip intro", 20, { introSegments: range(5, 90) }, "player.skip_intro"],
      ["next episode", RUNTIME_SECONDS - 5, undefined, "player.next_episode"],
    ] as const;

    const openOnCard = async (
      atSeconds: number,
      segments?: Partial<DownloadedItem>,
    ) => {
      const { focus, settled } = await open(atSeconds, segments, tv);
      focus.pageBelowLeaves();
      await settled({ nextItem: ep2 });
      const goTo = async (seconds: number) => {
        await act(async () => progress.set(seconds * 1000));
        await settled({ nextItem: ep2 });
      };
      const leaves = () => goTo(200);
      const comesBack = () => goTo(atSeconds);
      return { focus, settled, leaves, comesBack };
    };
    const expectCardPlayed = (label: string) => {
      if (label === "player.skip_intro") {
        expect(seek).toHaveBeenCalledWith(90_000);
      } else {
        expect(goToNextItem).toHaveBeenCalledTimes(1);
      }
      expect(togglePlay).not.toHaveBeenCalled();
    };
    const isDrawnFocused = (label: string) =>
      stylesAbove(label).some(
        (style) =>
          style.shadowOpacity === 0.6 ||
          style.borderColor === "rgba(255,255,255,0.8)",
      );

    test.each(cards)(
      "%s has OK again, the controls hidden",
      async (_name, atSeconds, segments, label) => {
        const { focus, settled, leaves, comesBack } = await openOnCard(
          atSeconds,
          segments,
        );
        await act(async () => jest.advanceTimersByTime(6000));
        await settled({ nextItem: ep2 });
        await leaves();
        expect(screen.queryByText(label)).toBeNull();
        await comesBack();

        expect(isDrawnFocused(label)).toBe(true);
        await focus.pressOK();
        expectCardPlayed(label);
      },
    );

    test.each(cards)(
      "%s has OK again, the controls of the opening still up",
      async (_name, atSeconds, segments, label) => {
        const { focus, leaves, comesBack } = await openOnCard(
          atSeconds,
          segments,
        );
        await leaves();
        await comesBack();

        await focus.pressOK();
        expectCardPlayed(label);
      },
    );

    test.each(cards)(
      "%s has OK again for a viewer who was on it",
      async (_name, atSeconds, segments, label) => {
        const { focus, leaves, comesBack } = await openOnCard(
          atSeconds,
          segments,
        );
        await focus.upToCard(label);
        await leaves();
        await comesBack();

        await focus.pressOK();
        expectCardPlayed(label);
      },
    );

    test("gives OK to play in between, for a viewer who was on it", async () => {
      const { focus, leaves } = await openOnCard(20, {
        introSegments: range(5, 90),
      });
      await focus.upToCard("player.skip_intro");
      await leaves();

      await focus.pressOK();
      expect(togglePlay).toHaveBeenCalledTimes(1);
    });

    test.each(cards)(
      "%s leaves the viewer on the button they chose",
      async (_name, atSeconds, segments, label) => {
        const { focus, leaves, comesBack } = await openOnCard(
          atSeconds,
          segments,
        );
        await leaves();
        await remote("left");
        await comesBack();

        expect(isDrawnFocused(label)).toBe(false);
        await focus.pressOK();
        expect(togglePlay).toHaveBeenCalledTimes(1);
        expect(goToNextItem).not.toHaveBeenCalled();
        expect(seek).not.toHaveBeenCalled();
      },
    );

    // The controls also time out under a sheet the viewer is reading.
    test("does not pull the focus out of an open sheet", async () => {
      const { settled, leaves, comesBack } = await openOnCard(20, {
        introSegments: range(5, 90),
      });
      await act(async () => jest.advanceTimersByTime(6000));
      await leaves();
      mockSheetOpen = true;
      await settled({ nextItem: ep2 });
      jest.mocked(requestTVFocus).mockClear();
      await comesBack();

      expect(screen.getByText("player.skip_intro")).toBeTruthy();
      expect(requestTVFocus).not.toHaveBeenCalled();
    });
  },
);

/** The styles from a card's label up to the player, nearest first. */
const stylesAbove = (label: string): ViewStyle[] => {
  const styles: ViewStyle[] = [];
  let host: Host | null = screen.getByText(label);
  while (host) {
    styles.push(StyleSheet.flatten(host.props.style) ?? {});
    host = host.parent;
  }
  return styles;
};
const placeOf = (label: string) =>
  stylesAbove(label).find((style) => style.position === "absolute");

/** The native side measures the bar: its height, and where its buttons start. */
const layOutBar = async (barHeight: number, buttonsTop: number) => {
  const layout = async (testID: string, y: number, height: number) => {
    const host = screen.queryByTestId(testID);
    if (host) {
      await fireEvent(host, "layout", {
        nativeEvent: { layout: { x: 0, y, width: 960, height } },
      });
    }
  };
  await layout("tv-controls-bar", 0, barHeight);
  await layout("tv-controls-buttons", buttonsTop, 48);
};

// The bar's height follows the text size, the title and the TV's safe area. The
// cards sat at a fixed height, over the buttons.
describe("the cards beside the controls", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const cards = [
    ["skip intro", 20, { introSegments: range(5, 90) }, "player.skip_intro"],
    [
      "skip credits",
      1300,
      { creditSegments: range(1290, 1380) },
      "player.skip_credits",
    ],
    ["next episode", RUNTIME_SECONDS - 5, undefined, "player.next_episode"],
  ] as const;

  test.each(cards)(
    "%s sits just above the buttons, whatever the bar's height",
    async (_name, atSeconds, segments, label) => {
      const { settled } = await open(atSeconds, segments);
      await layOutBar(210, 60);
      await settled({ nextItem: ep2 });
      const above = Number(placeOf(label)?.bottom) - 150;
      expect(above).toBeGreaterThan(0);
      expect(above).toBeLessThanOrEqual(16);

      await layOutBar(320, 90);
      await settled({ nextItem: ep2 });
      expect(Number(placeOf(label)?.bottom) - 230).toBe(above);
    },
  );

  // The buttons end 48 from the edge, or at the safe area when it is wider. The
  // card grows when it takes the focus: from that corner, so it stays in line.
  test.each(cards)(
    "%s ends where the last button does, focused or not",
    async (_name, atSeconds, segments, label) => {
      const { settled } = await open(atSeconds, segments);
      await layOutBar(210, 60);
      await settled({ nextItem: ep2 });

      expect(placeOf(label)?.right).toBe(48);
      const scaled = stylesAbove(label).find((style) => style.transform);
      expect(scaled?.transformOrigin).toBe("right bottom");
    },
  );

  test.each(cards)(
    "%s comes down once the controls have gone",
    async (_name, atSeconds, segments, label) => {
      const { settled } = await open(atSeconds, segments);
      await layOutBar(320, 90);
      await settled({ nextItem: ep2 });
      await act(async () => jest.advanceTimersByTime(6000));
      await settled({ nextItem: ep2 });
      // The hidden bar is still laid out, for the next episode's title.
      await layOutBar(360, 130);

      expect(placeOf(label)).toMatchObject({
        bottom: scaleSize(120),
        right: 48,
      });
    },
  );
});

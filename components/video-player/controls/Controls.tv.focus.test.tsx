import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ComponentProps, useState } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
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
  useIsFocused: () => true,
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
 * Which view Android TV gives the focus to, and so the OK key. A view that
 * starts asking for it gets it, mounted or not (hasTVPreferredFocus turning
 * true calls requestFocus, ReactViewManager.kt). Failing that, while
 * nothing holds it, the first view that turns focusable does
 * (ViewRootImpl.focusableViewAvailable).
 */
const androidFocus = () => {
  let known = new Map<Host, { can: boolean; wants: boolean }>();
  let focused: Host | null = null;
  // The page under the player keeps the focus until the transition ends.
  let pageBelow = true;
  const settle = () => {
    const now = hosts(screen.root as Host);
    if (focused && !(now.includes(focused) && canFocus(focused))) {
      focused = null;
    }
    for (const host of now) {
      const before = known.get(host);
      if (wantsFocus(host) && !before?.wants) {
        focused = host;
        pageBelow = false;
      } else if (canFocus(host) && !before?.can && !focused && !pageBelow) {
        focused = host;
      }
    }
    known = new Map(
      now.map((host) => [
        host,
        { can: canFocus(host), wants: wantsFocus(host) },
      ]),
    );
  };
  settle();
  return {
    settle,
    pageBelowLeaves: () => {
      pageBelow = false;
    },
    pressOK: async () => {
      if (focused) await fireEvent.press(focused);
      await remote("select");
      settle();
    },
  };
};

/** The player as it opens on ep1, `atSeconds` in, before ep2 is known. */
const open = async (atSeconds: number, segments?: Partial<DownloadedItem>) => {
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
  const focus = androidFocus();
  const settled = async (props = {}) => {
    await rerender(<Player {...route} {...props} />);
    await act(async () => jest.advanceTimersByTime(100));
    focus.settle();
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
  test("does not call the viewer back to play when the card goes", async () => {
    const { focus, settled } = await open(20, {
      introSegments: range(5, 90),
    });
    focus.pageBelowLeaves();
    await settled({ nextItem: ep2 });
    await remote("down");
    jest.mocked(requestTVFocus).mockClear();

    await act(async () => progress.set(95_000));
    await settled({ nextItem: ep2 });
    await act(async () => jest.advanceTimersByTime(500));

    expect(screen.queryByText("player.skip_intro")).toBeNull();
    expect(requestTVFocus).not.toHaveBeenCalled();
  });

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
    focus.settle();

    await focus.pressOK();

    expect(seek).toHaveBeenCalledWith(90_000);
    expect(togglePlay).not.toHaveBeenCalled();
  });
});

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

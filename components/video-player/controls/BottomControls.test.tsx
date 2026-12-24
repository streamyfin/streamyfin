import type { ChapterInfo } from "@jellyfin/sdk/lib/generated-client";
import { render, screen } from "@testing-library/react-native";
import type { ComponentProps } from "react";
import type { SharedValue } from "react-native-reanimated";
import { BottomControls } from "@/components/video-player/controls/BottomControls";
import { makeSharedValue } from "@/test-utils/reanimated";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const shared = <T,>(value: T) =>
  makeSharedValue(value) as unknown as SharedValue<T>;

const controls = (showControls: boolean) => (
  <BottomControls
    {...({
      item: { Id: "film", Type: "Movie", Name: "Elephants Dream" },
      chapters: [] as ChapterInfo[],
      durationMs: 60_000,
      showControls,
      isSliding: false,
      showRemoteBubble: false,
      progress: shared(0),
      isSeeking: shared(false),
      min: shared(0),
      max: shared(60_000),
      effectiveProgress: shared(0),
      cacheProgress: shared(0),
      handleControlsInteraction: jest.fn(),
      handleSliderStart: jest.fn(),
      handleSliderComplete: jest.fn(),
      handleSliderChange: jest.fn(),
      handleTouchStart: jest.fn(),
      handleTouchEnd: jest.fn(),
      seekTo: jest.fn(),
      trickPlayUrl: null,
      trickplayInfo: null,
      time: { hours: 0, minutes: 0, seconds: 0 },
    } as ComponentProps<typeof BottomControls>)}
  />
);

type Node = ReturnType<typeof screen.toJSON> | string;

/** Touches and `collapsable` of the views that let touches through. */
const wrappers = (node: Node | Node[]): unknown[] => {
  if (!node || typeof node === "string") return [];
  if (Array.isArray(node)) return node.flatMap(wrappers);
  const { pointerEvents, collapsable } = node.props;
  const own = ["none", "box-none"].includes(pointerEvents)
    ? [{ pointerEvents, collapsable }]
    : [];
  return [...own, ...wrappers((node.children ?? []) as Node[])];
};

// Same crash as in HeaderControls.test.tsx: the title and the seek bar must be
// native views before the controls hide, not become ones while the screen goes.
test("keeps the title and the seek bar native views when the controls hide", async () => {
  const shown = { pointerEvents: "box-none", collapsable: false };
  const hidden = { pointerEvents: "none", collapsable: false };

  await render(controls(true));
  expect(wrappers(screen.toJSON())).toEqual([shown, shown]);

  await screen.rerender(controls(false));
  expect(wrappers(screen.toJSON())).toEqual([hidden, hidden]);
});

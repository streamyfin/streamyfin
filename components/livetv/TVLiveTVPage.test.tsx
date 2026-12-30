import { fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import type { TestInstance } from "test-renderer";
import { TVLiveTVPage } from "./TVLiveTVPage";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/jellyfinProvider").makeJellyfinAtomsModule(),
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ display: 70, callout: 20 }),
}));
// The hook only drives the focus scale; its import drags in the provider graph.
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: ({ onFocus }: { onFocus?: () => void }) => ({
    focused: false,
    handleFocus: () => onFocus?.(),
    handleBlur: () => {},
    animatedStyle: {},
  }),
}));
// Their data is not under test, only where the focus can go.
const { Text: MockText } = jest.requireActual("react-native");
jest.mock("@/components/livetv/TVChannelsGrid", () => ({
  TVChannelsGrid: () => <MockText>the only channel</MockText>,
}));
jest.mock("@/components/livetv/TVLiveTVGuide", () => ({
  TVLiveTVGuide: () => null,
}));
jest.mock("@/components/home/InfiniteScrollingCollectionList.tv", () => ({
  InfiniteScrollingCollectionList: () => null,
}));

// The renderer has no native View to receive the focus guide commands.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const isInAutoFocusGuide = (node: TestInstance) => {
  for (let at: TestInstance | null = node; at; at = at.parent) {
    if (at.props.autoFocus) return true;
  }
  return false;
};

// UIKit looks for the next focus straight below the tab. A lone channel sits at
// the left edge, under another tab, so Down from Channels found nothing.
test("Down from the Channels tab reaches a lone channel on Apple TV", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  await render(<TVLiveTVPage />);

  await fireEvent(screen.getByText("live_tv.tabs.channels"), "focus");

  expect(isInAutoFocusGuide(screen.getByText("the only channel"))).toBe(true);
});

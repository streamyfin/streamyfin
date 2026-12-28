import { userEvent } from "@testing-library/react-native";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { type ReactElement, type ReactNode, useEffect } from "react";
import { Text } from "react-native";

// The unit config maps expo-router to a stub with no navigators; this spec
// renders the real tabs layouts, so it takes the package itself.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

// The native pager, reduced to the pages it is given.
let mockPageKeys: (string | null)[] = [];
let mockScrollState: (event: object) => void = () => {};
jest.mock("react-native-pager-view", () => {
  const { Children, Component } = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: class PagerDouble extends Component<{
      children: ReactNode;
      onPageScrollStateChanged: (event: object) => void;
    }> {
      setPage() {}
      setPageWithoutAnimation() {}
      render() {
        mockScrollState = this.props.onPageScrollStateChanged;
        mockPageKeys = Children.toArray(this.props.children).map(
          (page: ReactElement) => page.key,
        );
        return <View>{this.props.children}</View>;
      }
    },
  };
});

let mounted: string[] = [];
const page = (name: string) => () => {
  useEffect(() => {
    mounted.push(name);
  }, []);
  return <Text>{`${name} page`}</Text>;
};

const LAYOUTS = [
  {
    page: "Music",
    dir: "music/[libraryId]",
    url: "/music/lib/suggestions",
    layout: "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/_layout",
    routes: [
      "suggestions",
      "albums",
      "artists",
      "playlists",
      "songs",
      "folders",
    ],
  },
  {
    page: "Audiobooks",
    dir: "audiobooks/[libraryId]",
    url: "/audiobooks/lib/listen",
    layout:
      "@/app/(auth)/(tabs)/(libraries,pinned)/audiobooks/[libraryId]/_layout",
    routes: ["listen", "books", "authors"],
  },
  {
    page: "Live TV",
    dir: "livetv",
    url: "/livetv/programs",
    layout:
      "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/livetv/_layout",
    routes: ["programs", "guide", "channels", "recordings"],
  },
];

const openTabs = async ({ dir, url, layout, routes }: (typeof LAYOUTS)[0]) => {
  await renderRouter(
    {
      [`${dir}/_layout`]: jest.requireActual(layout),
      ...Object.fromEntries(
        routes.map((name) => [`${dir}/${name}`, page(name)]),
      ),
    },
    { initialUrl: url },
  );
  // The pages beside the open one are only drawn once the width is known.
  let pager = screen.getByText(`${routes[0]} page`).parent;
  while (pager && !pager.props.onLayout) pager = pager.parent;
  await fireEvent(pager!, "layout", {
    nativeEvent: { layout: { width: 375, height: 600, x: 0, y: 0 } },
  });
  // The tab view draws them a timer later, and renderRouter fakes the timers.
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
};

beforeEach(() => {
  mounted = [];
  // Expo Router's advice about the anchor, which these layouts need.
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe.each(LAYOUTS)("$page tabs", (tabs) => {
  const { routes } = tabs;

  // The iOS pager carries a page that is replaced during a slide along with it
  // and stops one page too far: the first tap on Albums opened Artists. The key
  // is what tells React it is still the same page.
  test("keep their pages when a tab is tapped for the first time", async () => {
    const user = userEvent.setup();
    await openTabs(tabs);
    const opened = mockPageKeys;
    expect(opened).toHaveLength(routes.length);

    for (const [index, name] of routes.entries()) {
      await user.press(screen.getAllByRole("tab")[index]);
      expect(screen.getAllByRole("tab")[index]).toBeSelected();
      expect({ tapped: name, keys: mockPageKeys }).toEqual({
        tapped: name,
        keys: opened,
      });
    }
  });

  // Every page sends its own requests, some of them for a whole library.
  test("load a page at its first visit, once", async () => {
    const user = userEvent.setup();
    await openTabs(tabs);
    expect(mounted).toEqual([routes[0]]);

    for (const index of [1, 0, 1, 2]) {
      await user.press(screen.getAllByRole("tab")[index]);
    }
    expect(mounted).toEqual(routes.slice(0, 3));
  });

  // Otherwise the finger drags an empty page in.
  test("load only the pages beside the open one when a swipe starts", async () => {
    const user = userEvent.setup();
    await openTabs(tabs);
    const opened = mockPageKeys;
    const swipe = () =>
      act(async () =>
        mockScrollState({ nativeEvent: { pageScrollState: "dragging" } }),
      );

    await swipe();
    expect(mounted).toEqual(routes.slice(0, 2));

    // From the last tab, the one before it, unless it was loaded above.
    await user.press(screen.getAllByRole("tab")[routes.length - 1]);
    mounted = [];
    await swipe();
    expect(mounted).toEqual(routes.slice(2, -1).slice(-1));
    expect(mockPageKeys).toEqual(opened);
  });
});

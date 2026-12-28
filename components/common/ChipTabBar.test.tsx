import { userEvent } from "@testing-library/react-native";
import { act, renderRouter, screen } from "expo-router/testing-library";
import type { ReactNode } from "react";
import { Text } from "react-native";

// The unit config maps expo-router to a stub with no navigators; this spec
// renders the real tabs layouts, so it takes the package itself.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

// The native pager, reduced to the pages it is given and the swipe it reports.
let mockSwipeTo: (index: number) => void = () => {};
jest.mock("react-native-pager-view", () => {
  const { Component } = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: class PagerDouble extends Component<{
      children: ReactNode;
      onPageSelected: (event: object) => void;
    }> {
      setPage() {}
      setPageWithoutAnimation() {}
      render() {
        mockSwipeTo = (position) =>
          this.props.onPageSelected({ nativeEvent: { position } });
        return <View>{this.props.children}</View>;
      }
    },
  };
});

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
    labels: [
      "music.tabs.suggestions",
      "music.tabs.albums",
      "music.tabs.artists",
      "music.tabs.playlists",
      "music.tabs.tracks",
      "music.tabs.folders",
    ],
  },
  {
    page: "Audiobooks",
    dir: "audiobooks/[libraryId]",
    url: "/audiobooks/lib/listen",
    layout:
      "@/app/(auth)/(tabs)/(libraries,pinned)/audiobooks/[libraryId]/_layout",
    routes: ["listen", "books", "authors"],
    labels: [
      "audiobooks.tabs.listen_now",
      "audiobooks.tabs.books",
      "audiobooks.tabs.authors",
    ],
  },
];

const openTabs = ({ dir, url, layout, routes }: (typeof LAYOUTS)[0]) =>
  renderRouter(
    {
      [`${dir}/_layout`]: jest.requireActual(layout),
      ...Object.fromEntries(
        routes.map((name) => [
          `${dir}/${name}`,
          () => <Text>{`${name} page`}</Text>,
        ]),
      ),
    },
    { initialUrl: url },
  );

const selectedChips = () =>
  screen
    .getAllByRole("tab")
    .flatMap((chip, index) =>
      chip.props.accessibilityState.selected ? [index] : [],
    );

beforeEach(() => {
  // Expo Router's advice about the anchor, which these layouts need.
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe.each(LAYOUTS)("$page chips", (tabs) => {
  test("name every page in order, and open on the first", async () => {
    await openTabs(tabs);

    for (const [index, label] of tabs.labels.entries()) {
      expect(screen.getAllByRole("tab")[index]).toHaveTextContent(label);
    }
    expect(selectedChips()).toEqual([0]);
  });

  test("open the page of the chip that is pressed", async () => {
    const user = userEvent.setup();
    await openTabs(tabs);

    for (const index of [2, 1, 0]) {
      await user.press(screen.getAllByRole("tab")[index]);
      expect(selectedChips()).toEqual([index]);
      expect(screen).toHavePathname(
        `/${tabs.dir.split("/")[0]}/lib/${tabs.routes[index]}`,
      );
    }
  });

  test("follow a swipe between the pages", async () => {
    await openTabs(tabs);

    await act(async () => mockSwipeTo(1));
    expect(selectedChips()).toEqual([1]);
  });
});

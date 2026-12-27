import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render } from "@testing-library/react-native";
import { useNavigation } from "expo-router";
import { isValidElement, type ReactNode } from "react";
import { ItemContent } from "@/components/ItemContent";
import { PlayInRemoteSessionButton } from "@/components/PlayInRemoteSession";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  type Settings,
  settingsAtom,
  VideoPlayer,
} from "@/utils/atoms/settings";

// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
// The dropdown is SwiftUI on iOS and a sheet on Android: the double keeps the
// real option building in MediaSourceButton and lays the rows out inline, so
// a scenario can press them as a user would.
jest.mock("@/components/PlatformDropdown", () => {
  const React = jest.requireActual("react");
  const { Text, TouchableOpacity, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      groups,
      trigger,
    }: {
      groups: {
        title?: string;
        options: { label: string; onPress?: () => void; disabled?: boolean }[];
      }[];
      trigger: React.ReactNode;
    }) =>
      React.createElement(
        View,
        null,
        trigger,
        ...groups.flatMap((group, groupIndex) =>
          group.options.map((option, optionIndex) =>
            React.createElement(
              TouchableOpacity,
              {
                key: `${groupIndex}-${optionIndex}`,
                testID: `dropdown-option-${option.label}`,
                onPress: option.onPress,
                disabled: option.disabled,
              },
              React.createElement(Text, null, option.label),
            ),
          ),
        ),
      ),
  };
});
// What the device holds of the item, undefined while nothing of it is downloaded.
let mockDownloaded: { item: { Id: string } } | undefined;
jest.mock("@/providers/DownloadProvider", () => {
  const { downloadModule } = jest.requireActual("@/test-utils/appProviders");
  return {
    useDownload: () => ({
      ...downloadModule.useDownload(),
      getDownloadedItemById: () => mockDownloaded,
    }),
  };
});
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: async () => false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
// The player presentation is native; the page only asks whether one is up.
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
// Required unconditionally off TV, but only drawn in the navigation header,
// which a spec without a navigator never renders.
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ isLandscape: false, orientation: 1 }),
}));
jest.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: {
    Success: "success",
    Warning: "warning",
    Error: "error",
  },
  impactAsync: () => {},
  notificationAsync: () => {},
  selectionAsync: () => {},
}));
// SyncPlayButton's sheet imports the real drax-backed queue; the double keeps
// the JS-only layout.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// Color extraction is native; a fixed palette answers instead.
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({
    platform: "ios",
    detail: "#765432",
    primary: "#abcdef",
  }),
}));

// The item page's Play button is where the player gets its item: what the page
// hands it decides whether the player fetches the item again before it opens.
type PlayButtonProps = {
  item: BaseItemDto;
  itemIsComplete?: boolean;
  loadCompleteItem?: () => Promise<BaseItemDto | null>;
};
let mockPlayButtonProps: PlayButtonProps | null = null;
jest.mock("@/components/PlayButton", () => ({
  PlayButton: (props: PlayButtonProps) => {
    mockPlayButtonProps = props;
    return null;
  },
}));
// What the page's own item query answers when something asks for it.
let mockFullItem: BaseItemDto | null = null;
jest.mock("@/hooks/useItemQuery", () => ({
  useItemQueryOptions: () => ({
    queryKey: ["item", "movie-1", "all"],
    queryFn: async () => mockFullItem,
  }),
}));
let mockVersionItem: BaseItemDto | null = null;
let mockVersionPending = false;
jest.mock("@/hooks/useVersionItem", () => ({
  // Only another version than the item itself has a state of its own to load, as in the hook.
  useVersionItemState: (
    item: BaseItemDto,
    _sources: unknown,
    mediaSourceId?: string,
  ) => {
    const isOther = !!mediaSourceId && mediaSourceId !== item.Id;
    return {
      versionItem: (isOther && mockVersionItem) || item,
      isPending: isOther && mockVersionPending,
    };
  },
}));

const movie: BaseItemDto = {
  Id: "movie-1",
  Name: "The Movie",
  Type: "Movie",
  RunTimeTicks: 100,
  UserData: { PlaybackPositionTicks: 5, Key: "x" },
};
const movieWithSources: BaseItemDto = {
  ...movie,
  MediaSources: [{ Id: "movie-1" }],
  Chapters: [{ Name: "One", StartPositionTicks: 0 }],
};
// The page selects the first source: a version other than the item itself.
const movieWithOtherVersion: BaseItemDto = {
  ...movieWithSources,
  MediaSources: [{ Id: "movie-1-cut" }, { Id: "movie-1" }],
};

const renderPage = async (
  itemWithSources?: BaseItemDto,
  settings: Partial<Settings> = {},
) => {
  const { Wrapper } = createPerfWrapper((store) =>
    store.set(settingsAtom, settings),
  );
  await render(<ItemContent item={movie} itemWithSources={itemWithSources} />, {
    wrapper: Wrapper,
  });
  if (!mockPlayButtonProps) throw new Error("Play button was not rendered");
  return mockPlayButtonProps;
};

beforeEach(() => {
  mockPlayButtonProps = null;
  mockVersionItem = null;
  mockVersionPending = false;
  mockDownloaded = undefined;
  mockFullItem = movieWithSources;
});

test("hands the player the full item once the page's full query has loaded", async () => {
  const props = await renderPage(movieWithSources);
  expect(props.itemIsComplete).toBe(true);
  expect(props.item.MediaSources).toEqual(movieWithSources.MediaSources);
  expect(props.item.Chapters).toEqual(movieWithSources.Chapters);
});

test("waits for the page's full query when it has not loaded, instead of leaving a fetch to the player", async () => {
  const props = await renderPage(undefined);
  expect(props.itemIsComplete).toBe(false);
  expect(await props.loadCompleteItem?.()).toEqual(movieWithSources);
});

// Android's default player looks every item up itself: the wait only delayed its opening.
test("gives Play nothing to wait for with the older player", async () => {
  const props = await renderPage(undefined, {
    videoPlayer: VideoPlayer.MPV,
  });
  expect(props.item).toMatchObject({ Id: "movie-1" });
  expect(props.loadCompleteItem).toBeUndefined();
});

test("carries the selected version's resume point and runtime onto the full item", async () => {
  mockVersionItem = {
    Id: "movie-1-cut",
    RunTimeTicks: 150,
    UserData: { PlaybackPositionTicks: 77, Key: "y" },
  };
  const expected = {
    Id: "movie-1",
    RunTimeTicks: 150,
    UserData: { PlaybackPositionTicks: 77 },
    MediaSources: movieWithOtherVersion.MediaSources,
  };
  mockFullItem = movieWithOtherVersion;
  const loaded = await renderPage(movieWithOtherVersion);
  expect(loaded.itemIsComplete).toBe(true);
  expect(loaded.item).toMatchObject(expected);
  expect(await loaded.loadCompleteItem?.()).toMatchObject(expected);
});

// After a playback both page queries load again, and the full one is the slower: the resume point must not wait for it.
test("takes the resume point from the page's item, not from a full item loaded before the last playback", async () => {
  const before: BaseItemDto = {
    ...movieWithSources,
    UserData: { PlaybackPositionTicks: 0, Key: "x" },
  };
  mockFullItem = before;
  const props = await renderPage(before);
  expect(props.item.UserData?.PlaybackPositionTicks).toBe(5);
  expect(props.item.Chapters).toEqual(movieWithSources.Chapters);
  expect(
    (await props.loadCompleteItem?.())?.UserData?.PlaybackPositionTicks,
  ).toBe(5);
});

// The header is drawn by the navigator, which a spec has none of: what the page hands it is read off the elements.
const findRemoteButton = (
  node: ReactNode,
): Record<string, unknown> | undefined => {
  if (Array.isArray(node)) {
    return node.map(findRemoteButton).find(Boolean);
  }
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (node.type === PlayInRemoteSessionButton) return node.props;
  return findRemoteButton(node.props.children as ReactNode);
};

describe("the header's button to play on another device", () => {
  const renderHeader = async (
    settings: Partial<Settings> = {},
    itemWithSources: BaseItemDto = movieWithSources,
  ) => {
    const setOptions = jest.spyOn(useNavigation(), "setOptions");
    await renderPage(itemWithSources, settings);
    const options = setOptions.mock.calls.at(-1)?.[0] as {
      headerRight?: () => ReactNode;
    };
    setOptions.mockRestore();
    return findRemoteButton(options.headerRight?.());
  };

  // The user of the double has no policy: not an administrator.
  test("is offered to a user who is not an administrator", async () => {
    expect(await renderHeader()).toMatchObject({
      item: { Id: "movie-1", UserData: { PlaybackPositionTicks: 5 } },
      mediaSourceId: "movie-1",
      pointerEvents: "auto",
    });
  });

  test("sends another version with its own resume point", async () => {
    mockVersionItem = {
      Id: "movie-1-cut",
      UserData: { PlaybackPositionTicks: 77, Key: "y" },
    };
    expect(await renderHeader({}, movieWithOtherVersion)).toMatchObject({
      item: { Id: "movie-1", UserData: { PlaybackPositionTicks: 77 } },
      mediaSourceId: "movie-1-cut",
      pointerEvents: "auto",
    });
  });

  test("takes no press while the selected version's state is on its way", async () => {
    mockVersionPending = true;
    expect(await renderHeader({}, movieWithOtherVersion)).toMatchObject({
      pointerEvents: "none",
    });
  });

  // Local Play can open the download, whose position is the item's. Another device plays the selected version from the
  // server, so it gets that version's.
  test("sends the selected version's resume point for a downloaded item", async () => {
    mockDownloaded = { item: { Id: "movie-1" } };
    mockVersionItem = {
      Id: "movie-1-cut",
      UserData: { PlaybackPositionTicks: 77, Key: "y" },
    };
    const button = await renderHeader({}, movieWithOtherVersion);
    expect(button).toMatchObject({
      item: { Id: "movie-1", UserData: { PlaybackPositionTicks: 77 } },
      mediaSourceId: "movie-1-cut",
    });
    expect(mockPlayButtonProps?.item.UserData?.PlaybackPositionTicks).toBe(5);
  });

  test("waits for the selected version's state for a downloaded item", async () => {
    mockDownloaded = { item: { Id: "movie-1" } };
    mockVersionPending = true;
    expect(await renderHeader({}, movieWithOtherVersion)).toMatchObject({
      pointerEvents: "none",
    });
  });

  test("is hidden by its setting", async () => {
    expect(
      await renderHeader({ hideRemoteSessionButton: true }),
    ).toBeUndefined();
  });
});

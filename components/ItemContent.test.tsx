import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import { ItemContent } from "@/components/ItemContent";
import { NO_REMOTE_TARGET } from "@/modules/mpv-player/src/cast/Cast.types";
import {
  type CastDoubleState,
  createCastDoubleState,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import { navigation } from "@/test-utils/expoRouter";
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
let mockDownloaded = false;
jest.mock("@/providers/DownloadProvider", () => {
  const { downloadModule } = jest.requireActual("@/test-utils/appProviders");
  return {
    useDownload: () => ({
      ...downloadModule.useDownload(),
      getDownloadedItemById: () => (mockDownloaded ? {} : undefined),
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
  disabled?: boolean;
};
let mockPlayButtonProps: PlayButtonProps | null = null;
let mockOptionsProps: { onShowDetails?: () => void } | null = null;
jest.mock("@/components/MediaSourceButton", () => ({
  MediaSourceButton: (props: { onShowDetails?: () => void }) => {
    mockOptionsProps = props;
    return null;
  },
}));
let mockHasDownload = false;
jest.mock("@/components/DownloadItem", () => ({
  DownloadPageItem: () => {
    mockHasDownload = true;
    return null;
  },
}));
jest.mock("@/components/PlayButton", () => ({
  PlayButton: (props: PlayButtonProps) => {
    mockPlayButtonProps = props;
    return null;
  },
}));
// What the page's own item query answers when something asks for it.
let mockFullItem: BaseItemDto | null = null;
jest.mock("@/hooks/useItemQuery", () => ({
  ...jest.requireActual("@/hooks/useItemQuery"),
  useItemQueryOptions: () => ({
    queryKey: ["item", "movie-1", "all"],
    queryFn: async () => mockFullItem,
  }),
}));
let mockVersionItem: BaseItemDto | null = null;
jest.mock("@/hooks/useVersionItem", () => ({
  // No version asked for is the item itself.
  useVersionItemState: (
    item: BaseItemDto,
    _sources: unknown,
    sourceId: string | undefined,
  ) => ({
    versionItem: (sourceId && mockVersionItem) || item,
    isPending: false,
  }),
}));
let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: jest
    .requireActual("@/test-utils/cast")
    .castDoubleModule(() => mockCast),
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
  mockOptionsProps = null;
  mockHasDownload = false;
  mockVersionItem = null;
  mockFullItem = movieWithSources;
  mockDownloaded = false;
  mockCast = createCastDoubleState();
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
    MediaSources: movieWithSources.MediaSources,
  };
  const loaded = await renderPage(movieWithSources);
  expect(loaded.itemIsComplete).toBe(true);
  expect(loaded.item).toMatchObject(expected);
  expect(await loaded.loadCompleteItem?.()).toMatchObject(expected);
});

// Play here can open the download, whose position is the item's; a TV plays the version chosen, from the server.
test.each([
  ["here", NO_REMOTE_TARGET, 5],
  ["on a TV", playOnDoubleTarget(), 77],
])(
  "a downloaded item played %s starts where that copy was left",
  async (_where, target, positionTicks) => {
    mockDownloaded = true;
    mockCast.remoteTarget = target;
    mockVersionItem = {
      Id: "movie-1-cut",
      UserData: { PlaybackPositionTicks: 77, Key: "y" },
    };
    const { item } = await renderPage(movieWithSources);
    expect(item.UserData?.PlaybackPositionTicks).toBe(positionTicks);
  },
);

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

// The buttons act on the item they were made for: left over from the episode
// before, Played would mark that one.
test("shows no header buttons until those of a picked episode are there", async () => {
  const setOptions = jest.spyOn(navigation, "setOptions");
  const headerRight = () => setOptions.mock.lastCall?.[0].headerRight;
  const { Wrapper } = createPerfWrapper();
  const second = { ...movie, Id: "movie-2" };
  const { rerender } = await render(
    <ItemContent item={movie} itemWithSources={movieWithSources} />,
    { wrapper: Wrapper },
  );
  expect(headerRight()).toBeInstanceOf(Function);

  await rerender(<ItemContent item={second} />);
  expect(headerRight()).toBeUndefined();

  // Its sources can be there first: Played would still go by the row's copy.
  await rerender(
    <ItemContent
      item={second}
      itemWithSources={{ ...movieWithSources, Id: "movie-2" }}
      isItemProvisional
    />,
  );
  expect(headerRight()).toBeUndefined();

  await rerender(
    <ItemContent
      item={second}
      itemWithSources={{ ...movieWithSources, Id: "movie-2" }}
    />,
  );
  expect(headerRight()).toBeInstanceOf(Function);
  setOptions.mockRestore();
});

// The row can be older than the last playback on another device: Play would
// start at that position, for a whole SyncPlay group too.
test("keeps Play off while a picked episode is only the row's copy", async () => {
  const { Wrapper } = createPerfWrapper();
  const { rerender } = await render(
    <ItemContent item={movie} isItemProvisional />,
    { wrapper: Wrapper },
  );
  expect(mockPlayButtonProps?.disabled).toBe(true);

  await rerender(<ItemContent item={movie} isItemProvisional={false} />);
  expect(mockPlayButtonProps?.disabled).toBe(false);
});

test("a movie has a download, a program on Live TV has none", async () => {
  await renderPage(movieWithSources);
  expect(mockHasDownload).toBe(true);

  mockHasDownload = false;
  const program: BaseItemDto = { ...movie, Id: "program-1", Type: "Program" };
  const { Wrapper } = createPerfWrapper();
  await render(<ItemContent item={program} itemWithSources={program} />, {
    wrapper: Wrapper,
  });
  expect(mockHasDownload).toBe(false);
});

test("an episode's page names the season its row of episodes is from", async () => {
  const episode: BaseItemDto = {
    ...movie,
    Id: "episode-1",
    Type: "Episode",
    SeriesId: "series-1",
    SeasonId: "season-2",
    SeasonName: "The Second Season",
  };
  const { Wrapper } = createPerfWrapper();
  await render(<ItemContent item={episode} itemWithSources={episode} />, {
    wrapper: Wrapper,
  });
  expect(screen.getByText("The Second Season")).toBeTruthy();
});

// The menu opened a sheet that was not on the page.
test("details are offered only for a file whose streams are known", async () => {
  await renderPage(movieWithSources);
  expect(mockOptionsProps?.onShowDetails).toBeUndefined();

  await renderPage({
    ...movieWithSources,
    MediaSources: [{ Id: "movie-1", MediaStreams: [{ Type: "Video" }] }],
  });
  expect(mockOptionsProps?.onShowDetails).toBeInstanceOf(Function);
});

// Without the full item the button has nothing to open, and once that request
// has failed nothing is on its way: it would spin for as long as the page is up.
test("drops the media options button once the full item has failed to load", async () => {
  const { Wrapper } = createPerfWrapper();
  const { rerender } = await render(<ItemContent item={movie} />, {
    wrapper: Wrapper,
  });
  expect(mockOptionsProps).not.toBeNull();

  mockOptionsProps = null;
  await rerender(<ItemContent item={movie} itemWithSourcesFailed />);
  expect(mockOptionsProps).toBeNull();
});

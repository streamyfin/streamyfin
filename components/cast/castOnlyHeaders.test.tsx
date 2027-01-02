// Expo Router treats files under app/ as routes, so the pages' headers are read here. iOS draws its glass around a
// `headerRight` even when nothing is left in it: a page whose only button is the Cast one gives none beside the
// player's panel, which has that button.
import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { audioPanelUpAtom } from "@/utils/atoms/playerPanel";

type Options = { headerRight?: () => ReactNode };
let mockOptions: Options = {};
const mockNavigation = {
  setOptions: (options: Options) => {
    mockOptions = { ...mockOptions, ...options };
  },
};
jest.mock("expo-router", () => {
  const Stack = ({ children }: { children?: ReactNode }) => children;
  Stack.Screen = ({ name, options }: { name: string; options: Options }) => {
    if (name === "index") mockOptions = options;
    return null;
  };
  return {
    Stack,
    useLocalSearchParams: () => ({ albumId: "a", artistId: "a" }),
    useNavigation: () => mockNavigation,
    useRouter: () => ({}),
  };
});
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: () => ({ data: undefined, isLoading: true }),
}));
let mockSyncPlay = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay, enabled: false }),
}));
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({ playQueue: jest.fn() }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItemById: () => undefined }),
}));
jest.mock("@/utils/atoms/settings", () => ({
  ...jest.requireActual("@/utils/atoms/settings"),
  useSettings: () => ({ settings: {} }),
}));
jest.mock("@/hooks/useDefaultPlaySettings", () => ({
  __esModule: true,
  default: () => ({}),
}));
jest.mock("@/hooks/useImageColorsReturn", () => ({
  useImageColorsReturn: () => ({}),
}));
jest.mock("expo-router/react-navigation", () => ({
  ...jest.requireActual("expo-router/react-navigation"),
  useHeaderHeight: () => 100,
}));
jest.mock("@/hooks/useMiniPlayerTint", () => ({
  useArtworkColor: () => undefined,
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({}),
}));
jest.mock("@/hooks/useCompleteItemHandoff", () => ({
  useCompleteItemHandoff: () => ({}),
}));
jest.mock("@/hooks/useVersionItem", () => ({
  useVersionItemState: () => ({ versionItem: undefined, isPending: false }),
}));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/modules", () => ({}));
jest.mock("@/modules/mpv-player", () => ({}));
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => {}, off: () => {} },
  getAudioStorageRevision: () => 0,
  getSongDownloads: () => [],
  isPermanentDownloading: () => false,
  isPermanentlyDownloaded: () => false,
}));
// What the pages draw, never looked at here.
jest.mock("@/components/PlayButton", () => ({ PlayButton: () => null }));
jest.mock("@/components/DownloadItem", () => ({
  DownloadSingleItem: () => null,
}));
jest.mock("@/components/syncplay/SyncPlayButton", () => ({
  SyncPlayButton: () => null,
}));
jest.mock("@/components/item/ItemMoreMenu", () => ({
  ItemMoreMenu: () => null,
}));
jest.mock("@/components/ParallaxPage", () => ({
  ParallaxScrollView: () => null,
}));
jest.mock("@/components/music/MiniPlayerTabContent", () => ({
  MiniPlayerTabContent: ({ children }: { children?: ReactNode }) => children,
}));

const GROUP =
  "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)";
const pages: Record<string, () => ReactElement> = {
  album: () => {
    const Album: ComponentType = require(
      `${GROUP}/music/album/[albumId]`,
    ).default;
    return <Album />;
  },
  artist: () => {
    const Artist: ComponentType = require(
      `${GROUP}/music/artist/[artistId]`,
    ).default;
    return <Artist />;
  },
  "TV program": () => itemPage("Program"),
  film: () => itemPage("Movie"),
  home: () => {
    const Home: ComponentType =
      require("@/app/(auth)/(tabs)/(home)/_layout").default;
    return <Home />;
  },
};
const itemPage = (Type: "Program" | "Movie") => {
  const { ItemContent } = require("@/components/ItemContent");
  const item = { Id: "i", Type };
  return <ItemContent item={item} itemWithSources={item} />;
};

const panel = (up: boolean) =>
  act(async () => getDefaultStore().set(audioPanelUpAtom, up));

beforeEach(() => {
  mockOptions = {};
  mockSyncPlay = false;
});
afterEach(() => panel(false));

test.each(["album", "artist", "TV program", "home"])(
  "%s: no empty button beside the panel, the Cast one back once it folds",
  async (name) => {
    await render(pages[name]());
    expect(mockOptions.headerRight).toBeDefined();
    await panel(true);
    expect(mockOptions.headerRight).toBeUndefined();
    await panel(false);
    expect(mockOptions.headerRight).toBeDefined();
  },
);

test("a header with other buttons keeps them beside the panel", async () => {
  mockSyncPlay = true;
  await panel(true);
  await render(pages.home());
  expect(mockOptions.headerRight).toBeDefined();

  mockOptions = {};
  await render(pages.film());
  expect(mockOptions.headerRight).toBeDefined();
});

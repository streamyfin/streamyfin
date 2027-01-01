import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import SuggestionsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/suggestions";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";

jest.mock("expo-router", () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
  useFocusEffect: () => {},
}));
jest.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/utils/log", () => ({ writeDebugLog: jest.fn() }));
jest.mock("@/components/Loader", () => ({ Loader: () => null }));
jest.mock("@/components/common/HorizontalScroll", () => ({
  HorizontalScroll: () => null,
}));
jest.mock("@/components/music/MusicLibraryContext", () => ({
  useMusicLibraryId: () => "library-1",
}));
jest.mock("@/components/music/CreatePlaylistModal", () => ({
  CreatePlaylistModal: () => null,
}));
jest.mock("@/components/music/MusicAlbumCard", () => ({
  MusicAlbumCard: () => null,
}));
jest.mock("@/components/music/MusicPlaylistCard", () => ({
  MusicPlaylistCard: () => null,
}));
jest.mock("@/components/music/MusicShelfTitle", () => ({
  MusicShelfTitle: () => null,
}));
jest.mock("@/components/music/MusicShortcutGrid", () => ({
  MusicShortcutGrid: () => null,
}));
jest.mock("@/components/music/MusicTrackItem", () => ({
  MusicTrackItem: () => null,
}));
jest.mock("@/components/music/PlaylistPickerSheet", () => ({
  PlaylistPickerSheet: () => null,
}));
jest.mock("@/components/music/TrackOptionsSheet", () => ({
  TrackOptionsSheet: () => null,
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: { ListFooterComponent: React.ReactNode }) =>
    props.ListFooterComponent,
}));

const show = async ({
  playlists = [200, []],
  library = [200, []],
}: Partial<Record<"playlists" | "library", [number, unknown[]]>>) => {
  const api = makeApi();
  api.mock.onGet().reply(({ url }) => {
    const [status, items] = url?.includes("includeItemTypes=Playlist")
      ? playlists
      : library;
    return [status, url?.includes("Latest") ? items : { Items: items }];
  });
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  await render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={queryClient}>
        <SuggestionsScreen />
      </QueryClientProvider>
    </JotaiProvider>,
  );
  return queryClient;
};
const gym = { Id: "playlist-1", Name: "Gym" };

describe("the start tab", () => {
  test("says so when there is nothing", async () => {
    await show({});
    await screen.findByText("music.no_suggestions");
  });

  test("tells of an error when only the playlists failed and nothing else is there", async () => {
    await show({ playlists: [503, []] });
    await screen.findByText(/Failed to load music/);
  });

  // The playlists are asked for without the library, and hid that it failed.
  test("says that the library failed under the playlists that did load", async () => {
    await show({ playlists: [200, [gym]], library: [503, []] });
    await screen.findByText("music.part_not_loaded");
  });

  test("says nothing when all of it loaded", async () => {
    const queryClient = await show({ playlists: [200, [gym]] });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByText("music.part_not_loaded")).toBeNull();
    expect(screen.queryByText("music.no_suggestions")).toBeNull();
  });
});

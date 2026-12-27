import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import SuggestionsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/suggestions";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";

jest.mock("expo-router", () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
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
jest.mock("@shopify/flash-list", () => ({ FlashList: () => null }));

const show = async (playlistsStatus: number) => {
  const api = makeApi();
  api.mock.onGet().reply(({ url }) => {
    if (url?.includes("includeItemTypes=Playlist")) {
      return [playlistsStatus, { Items: [] }];
    }
    return [200, url?.includes("Latest") ? [] : { Items: [] }];
  });
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  await render(
    <JotaiProvider store={store}>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: {
              queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
            },
          })
        }
      >
        <SuggestionsScreen />
      </QueryClientProvider>
    </JotaiProvider>,
  );
};

describe("the start tab with nothing to show", () => {
  test("says so when the library is empty", async () => {
    await show(200);
    await screen.findByText("music.no_suggestions");
  });

  test("tells of an error when only the playlists failed", async () => {
    await show(503);
    await screen.findByText(/Failed to load music/);
  });
});

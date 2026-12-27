import { act, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import FavoritesPage from "@/app/(auth)/(tabs)/(more)/favorites/index";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
// The rows are covered by Favorites.test.tsx.
jest.mock("@/components/home/Favorites", () => ({ Favorites: () => null }));
jest.mock("@/components/home/Favorites.tv", () => ({ Favorites: () => null }));

let mockConnected = true;
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: mockConnected }),
}));

// One film on the phone, last watched before the server's own state.
const mockDownload = {
  item: {
    Id: "movie-1",
    UserData: { LastPlayedDate: "2026-12-01T10:00:00.000Z", Played: false },
  },
};
const mockUpdateDownloadedItem = jest.fn();
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItems: () => [mockDownload],
    getDownloadedItemById: () => mockDownload,
    updateDownloadedItem: mockUpdateDownloadedItem,
    triggerRefresh: () => {},
  }),
}));

const serverWhereItWasWatched = () => {
  const api = makeApi();
  api.mock.onGet(/\/Items\/movie-1/).reply(200, {
    Id: "movie-1",
    UserData: { LastPlayedDate: "2026-12-02T10:00:00.000Z", Played: true },
  });
  return api;
};

const pullToRefresh = () =>
  act(async () => {
    const list = screen.container.queryAll((node) =>
      Boolean(node.props.refreshControl),
    )[0];
    await list.props.refreshControl.props.onRefresh();
  });

const renderPage = async () => {
  const store = createStore();
  const api = serverWhereItWasWatched();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const tree = () => (
    <JotaiProvider store={store}>
      <QueryWrapper>
        <FavoritesPage />
      </QueryWrapper>
    </JotaiProvider>
  );
  return { api, store, tree, view: await render(tree()) };
};

describe("pulling the Favorites page down", () => {
  test("takes the server's watched state once the network is back", async () => {
    mockConnected = false;
    const { tree, view } = await renderPage();

    mockConnected = true;
    await view.rerender(tree());
    await pullToRefresh();

    expect(mockUpdateDownloadedItem).toHaveBeenCalledWith(
      "movie-1",
      expect.objectContaining({
        item: expect.objectContaining({
          UserData: expect.objectContaining({ Played: true }),
        }),
      }),
    );
  });

  // The address changes with the Wi-Fi, and the page stays open meanwhile.
  test("asks the server the session is on now, not the one it opened on", async () => {
    mockConnected = true;
    const { api: opened, store } = await renderPage();
    const current = serverWhereItWasWatched();

    await act(async () => store.set(apiAtom, current));
    await pullToRefresh();

    expect(current.mock.history.get).toHaveLength(1);
    expect(opened.mock.history.get).toHaveLength(0);
  });
});

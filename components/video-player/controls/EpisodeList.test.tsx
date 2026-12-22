import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { userAtom } from "@/providers/JellyfinProvider";
import { EpisodeList } from "./EpisodeList";

let mockDownloads: DownloadedItem[] = [];
let mockOffline = true;
const mockShowApi = { getSeasons: jest.fn(), getEpisodes: jest.fn() };

jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getShowApi: () => mockShowApi,
}));
jest.mock("@/utils/jellyfin/user-library/getUserItemData", () => ({
  getUserItemData: async () => null,
}));
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItems: () => mockDownloads }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://server", accessToken: "token" }),
    userAtom: atom(null),
  };
});
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => mockOffline,
}));
jest.mock("@/hooks/useControlsSafeAreaInsets", () => ({
  useControlsSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
// The row is not what is under test; an episode shows up as its name.
jest.mock("@/components/cards/CardRow", () => ({
  CardRow: ({ items }: { items: { Id: string; Name: string }[] }) => {
    const { Text } = jest.requireActual("react-native");
    return items.map((item) => <Text key={item.Id}>{item.Name}</Text>);
  },
}));
// The menu, always open: its options as buttons.
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: ({
    groups,
  }: {
    groups: { options: { label: string; onPress: () => void }[] }[];
  }) => {
    const { Text } = jest.requireActual("react-native");
    return groups[0].options.map((option) => (
      <Text key={option.label} onPress={option.onPress}>
        {option.label}
      </Text>
    ));
  },
}));

const episode = (
  name: string,
  season: number | null,
  seasonName: string,
): BaseItemDto => ({
  Id: `episode-${name}`,
  Type: "Episode",
  Name: name,
  SeriesId: "series-1",
  SeasonId: `id-${seasonName}`,
  ParentId: `id-${seasonName}`,
  ParentIndexNumber: season,
  SeasonName: seasonName,
});

const monday = episode("Monday", null, "Season Unknown");
const special = episode("Special", 0, "Specials");
const pilot = episode("Pilot", 1, "Season 1");

const renderList = async (item: BaseItemDto) => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const store = createStore();
  store.set(userAtom, { Id: "user" });
  const tree = (playing: BaseItemDto) => (
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <EpisodeList item={playing} close={() => {}} goToItem={() => {}} />
      </JotaiProvider>
    </QueryClientProvider>
  );
  const view = await render(tree(item));
  return { play: (next: BaseItemDto) => view.rerender(tree(next)) };
};

// #2704: an episode whose season has no number was taken for a special, and
// its season was missing from the list.
describe("EpisodeList, an episode without a season number", () => {
  beforeEach(() => {
    mockOffline = true;
    mockDownloads = [monday, special, pilot].map(
      (item) => ({ item }) as DownloadedItem,
    );
  });

  test("offline, opens on its own season", async () => {
    await renderList(monday);

    await waitFor(() => expect(screen.getByText("Monday")).toBeTruthy());
    expect(screen.queryByText("Special")).toBeNull();
  });

  test("offline, its season can be picked from another one", async () => {
    await renderList(pilot);
    await waitFor(() => expect(screen.getByText("Pilot")).toBeTruthy());

    await fireEvent.press(screen.getByText("Season Unknown"));

    await waitFor(() => expect(screen.getByText("Monday")).toBeTruthy());
    expect(screen.queryByText("Pilot")).toBeNull();
  });

  // The list stays open when an episode is picked from it.
  test("follows the player to an episode of another season", async () => {
    const { play } = await renderList(pilot);
    await waitFor(() => expect(screen.getByText("Pilot")).toBeTruthy());

    await play(monday);

    await waitFor(() => expect(screen.getByText("Monday")).toBeTruthy());
    expect(screen.getByText("Season 1")).toBeTruthy();
  });

  test("online, opens on its own season", async () => {
    mockOffline = false;
    mockShowApi.getSeasons.mockResolvedValue({
      data: {
        Items: [
          { Id: pilot.SeasonId, Name: "Season 1", IndexNumber: 1 },
          { Id: monday.SeasonId, Name: "Season Unknown" },
        ],
      },
    });
    mockShowApi.getEpisodes.mockImplementation(
      async ({ seasonId }: { seasonId: string }) => ({
        data: {
          Items: [pilot, monday].filter((e) => e.SeasonId === seasonId),
        },
      }),
    );

    await renderList(monday);

    await waitFor(() => expect(screen.getByText("Monday")).toBeTruthy());
    expect(mockShowApi.getEpisodes).toHaveBeenCalledWith(
      expect.objectContaining({ seasonId: monday.SeasonId }),
    );
  });
});

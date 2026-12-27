// Expo Router treats files under app/ as routes, so the item page spec lives here.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import ItemPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/items/page";
import { seasonEpisodesKey } from "@/hooks/useItemQuery";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";

let mockId = "pilot";
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useLocalSearchParams: () => ({ id: mockId }),
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/jellyfinProvider").makeJellyfinAtomsModule(),
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItemById: jest.fn() }),
}));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
// The page itself, down to the item it is given.
jest.mock("@/components/ItemContent", () => ({
  ItemContent: ({
    item,
    isItemProvisional,
  }: {
    item?: BaseItemDto | null;
    isItemProvisional?: boolean;
  }) => {
    const { Text } = jest.requireActual("react-native");
    return (
      <>
        <Text>{item ? `${item.Name}: ${item.Overview}` : "empty"}</Text>
        {isItemProvisional && <Text>provisional</Text>}
      </>
    );
  },
}));

const episode = (id: string, overview: string): BaseItemDto => ({
  Id: id,
  Name: id,
  SeasonId: "season-1",
  Type: "Episode",
  Overview: overview,
});

/** Opens the pilot, then the item the row's `setParams` puts in its place. */
const openThenPick = async (id: string) => {
  mockId = "pilot";
  const api = makeApi();
  const answers: (() => void)[] = [];
  api.mock.onGet().reply(({ params, url }) => {
    const query = new URL(url!, "https://jellyfin.example.com").searchParams;
    const asked = String(params?.ids ?? query.get("ids"));
    const answer: [number, object] = [
      200,
      { Items: [episode(asked, "loaded")] },
    ];
    if (asked === "pilot") return answer;
    return new Promise((resolve) => {
      answers.push(() => resolve(answer));
    });
  });
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1", ServerId: "server-1" });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  client.setQueryData(seasonEpisodesKey("season-1", false), [
    episode("pilot", "from the row"),
    episode("second", "from the row"),
  ]);
  const page = () => (
    <JotaiProvider store={store}>
      <QueryClientProvider client={client}>
        <ItemPage />
      </QueryClientProvider>
    </JotaiProvider>
  );
  const { rerender } = await render(page());
  expect(await screen.findByText("pilot: loaded")).toBeTruthy();

  mockId = id;
  await rerender(page());
  const answer = () =>
    act(async () => {
      for (const send of answers) send();
    });
  return { answer };
};

// Without the episode the page went blank until it was loaded, and came back
// scrolled to the top with the row at its start.
test("shows an episode picked in the row at once, then all of it", async () => {
  const { answer } = await openThenPick("second");

  expect(screen.getByText("second: from the row")).toBeTruthy();
  expect(screen.getByText("provisional")).toBeTruthy();

  await answer();

  expect(await screen.findByText("second: loaded")).toBeTruthy();
  expect(screen.queryByText("provisional")).toBeNull();
});

test("waits for an item the row does not have", async () => {
  const { answer } = await openThenPick("elsewhere");

  expect(screen.getByText("empty")).toBeTruthy();

  await answer();

  expect(await screen.findByText("elsewhere: loaded")).toBeTruthy();
});

import type { Api } from "@jellyfin/sdk";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactElement } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItems } from "@/test-utils/baseItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import { enterVideoSession } from "@/utils/videoSession";
import { StreamystatsPromotedWatchlists } from "./StreamystatsPromotedWatchlists.tv";
import { StreamystatsRecommendations } from "./StreamystatsRecommendations.tv";

jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/utils/atoms/settings", () =>
  jest
    .requireActual("@/test-utils/settings")
    .makeSettingsModule({ streamyStatsServerUrl: "http://streamystats.test" }),
);
// Navigation and the item actions pull in downloads, a native module.
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "/items/page",
}));
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
jest.mock("@/components/tv/TVPosterCard", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({ item }: { item: { Name: string } }) => (
      <Text>{item.Name}</Text>
    ),
  };
});

const mockRequests = {
  getRecommendationIds: jest.fn(async () => ({
    data: { movies: ["Movie-0"], series: [] },
  })),
  getPromotedWatchlists: jest.fn(async () => ({
    data: [{ id: 1, name: "Watchlist" }],
  })),
  getWatchlistItemIds: jest.fn(async () => ({ data: { items: ["Movie-0"] } })),
};
jest.mock("@/utils/streamystats/api", () => ({
  createStreamystatsApi: () => mockRequests,
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

beforeEach(() => {
  stubReactNative({ isTV: true });
  jest.useFakeTimers();
  (api as Api).update({ accessToken: "test-token" });
  api.mock.reset();
  api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Id: "server-1" });
  api.mock.onGet(/\/Items\?/).reply(200, { Items: makeItems(1, "Poster") });
});

let close = () => {};
afterEach(async () => {
  await act(async () => {
    close();
  });
  jest.useRealTimers();
});

const itemRequests = () =>
  api.mock.history.get.filter(({ url }) => url?.includes("/Items?")).length;

test.each<[string, ReactElement, string[], jest.Mock[]]>([
  [
    "recommendations",
    <StreamystatsRecommendations key='row' title='Row' type='Movie' />,
    ["streamystats", "recommendations", "items"],
    [mockRequests.getRecommendationIds],
  ],
  [
    "promoted watchlists",
    <StreamystatsPromotedWatchlists key='row' />,
    ["streamystats", "watchlist"],
    [mockRequests.getPromotedWatchlists, mockRequests.getWatchlistItemIds],
  ],
])(
  "the %s stop polling under a video, still answer an invalidation, and refresh once stale on return",
  async (_name, row, postersKey, lists) => {
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    });
    await render(
      <QueryClientProvider client={client}>{row}</QueryClientProvider>,
    );
    await screen.findByText("Poster 0");
    const wait = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    const requests = () => [
      itemRequests(),
      ...lists.map((list) => list.mock.calls.length),
    ];
    await act(async () => {
      close = enterVideoSession();
    });
    const once = requests();
    expect(once).toEqual([1, ...lists.map(() => 1)]);

    await act(async () => {
      await client.invalidateQueries({ queryKey: postersKey });
    });
    expect(itemRequests()).toBe(2);
    const beforeWait = requests();
    await wait(180_000);
    expect(requests()).toEqual(beforeWait);

    await act(async () => {
      close();
    });
    await wait(1);
    expect(requests()).toEqual(beforeWait.map((count) => count + 1));
  },
);

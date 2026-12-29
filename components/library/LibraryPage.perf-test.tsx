import type { FlashListProps } from "@shopify/flash-list";
import { act, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import LibraryPage from "@/app/(auth)/(tabs)/(libraries,pinned)/[libraryId]";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItems } from "@/test-utils/baseItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { reachListEnd } from "@/test-utils/lists";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  genreFilterAtom,
  SortByOption,
  sortByAtom,
} from "@/utils/atoms/filters";

// The page asks the server nothing for a library id that is not a Jellyfin
// id, so the scenario's library has a real one.
const mockLibraryId = "f137a2dd21bbc1b99aa5c0f6bf02a805";

// FlashList's Jest layout can trigger onEndReached before any scroll.
// Keep the real list and let reachListEnd invoke the wrapper's handler.
jest.mock("@shopify/flash-list", () => {
  const actual = jest.requireActual<typeof import("@shopify/flash-list")>(
    "@shopify/flash-list",
  );
  return {
    ...actual,
    FlashList: <T,>(props: FlashListProps<T>) => (
      <actual.FlashList {...props} onEndReached={undefined} />
    ),
  };
});

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ libraryId: mockLibraryId }),
}));
// Reach the player and other screens; nothing this scenario measures.
jest.mock("@/hooks/useLibraryPlayQueue", () => ({
  useLibraryPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
jest.mock("@/hooks/useTVLibrarySheet", () => ({
  useTVLibrarySheet: () => ({ openSheet: () => {} }),
}));
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ isLandscape: false, orientation: 1 }),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.9.0",
}));

const allItems = makeItems(100, "Movie");
const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const stubServer = () => {
  api.mock.reset();
  api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "10.9.0" });
  api.mock.onGet(new RegExp(`/Items/${mockLibraryId}`)).reply(200, {
    Id: mockLibraryId,
    Name: "Movies",
    CollectionType: "movies",
  });
  api.mock.onGet(new RegExp(`/Users/.*/Items/${mockLibraryId}`)).reply(200, {
    Id: mockLibraryId,
    Name: "Movies",
    CollectionType: "movies",
  });
  api.mock.onGet(/\/Items\/Filters(?:\?|$)/).reply(200, {
    Genres: ["Action", "Comedy", "Drama"],
    Years: [2024, 2023, 2022],
    Tags: [],
  });
  api.mock.onGet(/\/Items/).reply((config) => {
    const url = new URL(config.url!, "http://server");
    const startIndex = parseInt(url.searchParams.get("startIndex") || "0", 10);
    const limit = parseInt(url.searchParams.get("limit") || "36", 10);
    const items = allItems.slice(startIndex, startIndex + limit);
    return [200, { Items: items, TotalRecordCount: 100 }];
  });
};

describe("LibraryPage Performance", () => {
  beforeEach(() => {
    stubServer();
  });

  test("the library grid loads and responds to filter and page changes", async () => {
    const { Wrapper, getStore } = createPerfWrapper();

    await measureRenders(<LibraryPage />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // Wait for initial page to mount and load
        await screen.findByText("Movie 0");

        // 1. Change sort atom
        await act(async () => {
          getStore().set(sortByAtom, [SortByOption.DateCreated]);
        });
        await screen.findByText("Movie 0");

        // 2. Toggle one genre filter atom
        await act(async () => {
          getStore().set(genreFilterAtom, ["Action"]);
        });
        await screen.findByText("Movie 0");

        // 3. Append a page
        expect(screen.queryByText("Movie 36")).toBeNull();
        await reachListEnd();

        // Wait for appended page item
        await screen.findByText("Movie 36");
      },
    });
  });
});

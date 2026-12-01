import { act, fireEvent, screen } from "@testing-library/react-native";
import { createStore } from "jotai";
import { measureRenders } from "reassure";
import CollectionsPage from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/collections/[collectionId]";
import { GlobalModal } from "@/components/GlobalModal";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// The route stands on its own: its params and the api double's stubs are
// the fixtures.
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => ({ collectionId: "col-1" }),
}));
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
// The glass poster is a native view; the card still presses and names.
jest.mock("@/modules/glass-poster", () => ({
  GlassPosterView: () => null,
  isGlassEffectAvailable: () => false,
}));

const TOTAL = 60;
const PAGE_SIZE = 18;

const collectionItems = (start: number, count: number) =>
  Array.from({ length: count }, (_, index) => {
    const n = start + index;
    return {
      Id: `item-${n}`,
      Name: `Collection Item ${n}`,
      Type: "Movie",
      ProductionYear: 2020 + (n % 4),
    };
  });

const seedApi = (api: ReturnType<typeof makeApi>) => {
  api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "10.9.0" });
  api.mock.onGet(/\/Items\/col-1/).reply(200, {
    Id: "col-1",
    Name: "The Collection",
    Type: "BoxSet",
  });
  api.mock.onGet(/Items\/Filters/).reply(200, {
    Genres: ["Action", "Drama", "Comedy"],
    Years: [2020, 2021, 2022],
    Tags: ["family", "classics"],
    OfficialRatings: [],
  });
  api.mock.onGet(/\/Items/).reply((config) => {
    const params = new URL(`https://jellyfin.example.com${config.url}`)
      .searchParams;
    const startIndex = Number(params.get("startIndex") ?? 0);
    return [
      200,
      {
        Items: collectionItems(startIndex, PAGE_SIZE),
        TotalRecordCount: TOTAL,
      },
    ];
  });
};

// The provider double's apiAtom holds one `makeApi()` for every run's store;
// stub it once.
seedApi(createStore().get(apiAtom) as ReturnType<typeof makeApi>);

const flushQueries = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

describe("CollectionsPage Performance", () => {
  test("paginated collection grid and filter changes", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <GlobalModalProvider>
        <CollectionsPage />
        <GlobalModal />
      </GlobalModalProvider>,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("Collection Item 0");
          await flushQueries();

          // The next page arrives as the grid's end is reached.
          const list = screen.container.queryAll(
            (node) => typeof node.props.onEndReached === "function",
          )[0];
          await act(async () => {
            fireEvent(list, "endReached");
          });
          await screen.findByText(`Collection Item ${PAGE_SIZE}`);

          // Filter by a genre: the sheet the button opens picks the value,
          // the atom write re-queries the grid.
          await act(async () => {
            fireEvent.press(screen.getByText("Genres"));
          });
          await flushQueries();
          await act(async () => {
            fireEvent.press(screen.getByText("Action"));
          });
          // The pick re-keys the grid's query; let the page leave its loader.
          await flushQueries();

          // A different sort takes the same path.
          await act(async () => {
            fireEvent.press(screen.getByText("Sort by"));
          });
          await flushQueries();
        },
      },
    );
  });
});

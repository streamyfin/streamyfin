import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import i18next from "i18next";
import { createStore, Provider as JotaiProvider } from "jotai";
import { initReactI18next } from "react-i18next";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { useSettings } from "@/utils/atoms/settings";
import { LibraryItemCard } from "./LibraryItemCard";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(null, { Id: "user-1" }),
);
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule({
    libraryOptions: { display: "row", showStats: true },
  }),
);
// The row layout most of these specs render draws no image.
// Navigation is not what is under test; the card shows up as its content.
jest.mock("../common/TouchableItemRouter", () => ({
  TouchableItemRouter: ({ children }: { children: React.ReactNode }) =>
    children,
}));

let mockPageWidth = 390;
jest.mock("@/hooks/usePageDimensions", () => ({
  usePageDimensions: () => ({ width: mockPageWidth, height: 800 }),
}));

const LIBRARY: BaseItemDto = {
  Id: "library-1",
  Name: "Movies",
  CollectionType: "movies",
  ImageTags: { Primary: "tag" },
};

const renderCard = async (
  library: BaseItemDto = LIBRARY,
  gridWidth?: number,
) => {
  /** What the app's own query cache would have handed to Sentry. */
  const errors: Error[] = [];
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  const client = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => errors.push(error) }),
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const store = createStore();
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <LibraryItemCard library={library} gridWidth={gridWidth} />
      </JotaiProvider>
    </QueryClientProvider>,
  );
  // Lets a query that started on mount settle.
  await act(async () => {});
  return { store, errors };
};

// "cimode" shows the keys, which is what most of these specs read.
beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "cimode",
    resources: {
      en: { translation: { library: { item_types: { movies: "Movies" } } } },
      fr: { translation: { library: { item_types: { movies: "Films" } } } },
    },
  }),
);

afterEach(() => act(() => i18next.changeLanguage("cimode")));

describe("LibraryItemCard", () => {
  // Sentry REACT-NATIVE-D7: the card mounted before the api was restored and
  // its count query handed the null api to the SDK, which threw "Cannot read
  // property 'configuration' of null".
  test("does not ask for the item count before the api is there", async () => {
    const { errors } = await renderCard();

    expect(errors).toEqual([]);
  });

  // The query key does not carry the api, so a count that failed on a null
  // api never came back on its own.
  test("asks for the item count once the api arrives", async () => {
    const api = makeApi();
    // The SDK writes the query into the url.
    api.mock.onGet(/\/Items\?/).reply(200, { Items: [], TotalRecordCount: 12 });
    const { store, errors } = await renderCard();

    await act(async () => store.set(apiAtom, api));

    await waitFor(() =>
      expect(screen.getByText("12 library.item_types.movies")).toBeTruthy(),
    );
    expect(api.mock.history.get).toHaveLength(1);
    const query = new URL(api.mock.history.get[0].url ?? "").searchParams;
    expect(Object.fromEntries(query)).toEqual({
      userId: "user-1",
      parentId: "library-1",
      recursive: "true",
      limit: "0",
      includeItemTypes: "Movie",
    });
    expect(errors).toEqual([]);
  });

  test("counts the channels of the Live TV view", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/LiveTv\/Channels\?/)
      .reply(200, { Items: [], TotalRecordCount: 42 });
    const { store, errors } = await renderCard({
      Id: "livetv-1",
      Name: "Live TV",
      CollectionType: "livetv",
      ImageTags: { Primary: "tag" },
    });

    await act(async () => store.set(apiAtom, api));

    await waitFor(() =>
      expect(screen.getByText("42 live_tv.tabs.channels")).toBeTruthy(),
    );
    expect(api.mock.history.get).toHaveLength(1);
    const query = new URL(api.mock.history.get[0].url ?? "").searchParams;
    expect(Object.fromEntries(query)).toEqual({
      userId: "user-1",
      limit: "1",
      addCurrentProgram: "false",
    });
    expect(errors).toEqual([]);
  });

  // The library page stays mounted in its tab while the language changes in the
  // settings: the cards it had drawn kept "Movies" until the app restarted.
  test("names the items in the new language after a language change", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Items\?/).reply(200, { Items: [], TotalRecordCount: 12 });
    await act(() => i18next.changeLanguage("en"));
    const { store } = await renderCard();
    await act(async () => store.set(apiAtom, api));
    await waitFor(() => expect(screen.getByText("12 Movies")).toBeTruthy());

    await act(() => i18next.changeLanguage("fr"));

    expect(screen.getByText("12 Films")).toBeTruthy();
  });

  // getItemImageUrl answers null for a library without a Primary image, where
  // the old helper built an untagged URL; the card hid itself on that null and
  // the library dropped out of the list, in every layout.
  describe.each([
    ["row", { display: "row" }],
    ["cover", { display: "list", imageStyle: "cover", showTitles: true }],
    ["thumbnail", { display: "list", imageStyle: "poster" }],
  ])("in the %s layout", (_layout, libraryOptions) => {
    const options = useSettings().settings.libraryOptions;
    const before = { ...options };
    beforeEach(() => Object.assign(options, libraryOptions));
    afterEach(() => Object.assign(options, before));

    test("shows a library that has no image", async () => {
      await renderCard({ ...LIBRARY, ImageTags: {} });

      expect(screen.getByText("Movies")).toBeTruthy();
    });
  });

  // 80 pt high at any width, the artwork of an iPad was a strip (#1997).
  test.each([
    ["an iPhone SE", 320, 80],
    ["a large iPhone", 440, 80],
    ["an iPad upright", 820, 149],
    ["an iPad on its side", 1180, 215],
  ])("gives a cover card its height on %s", async (_, width, height) => {
    const options = useSettings().settings.libraryOptions;
    const before = { ...options };
    Object.assign(options, { display: "list", imageStyle: "cover" });
    mockPageWidth = width;
    try {
      const { store } = await renderCard();
      await act(async () => store.set(apiAtom, makeApi()));

      expect(screen.getByTestId("library-cover")).toHaveStyle({ height });
    } finally {
      Object.assign(options, before);
      mockPageWidth = 390;
    }
  });

  // With its titles off, a cover card is identified by its artwork alone; a
  // library without an image drew an empty card.
  test("names a library that has no image in the cover layout with titles off", async () => {
    const options = useSettings().settings.libraryOptions;
    const before = { ...options };
    Object.assign(options, {
      display: "list",
      imageStyle: "cover",
      showTitles: false,
      showStats: false,
    });
    try {
      await renderCard({ ...LIBRARY, ImageTags: {} });

      expect(screen.getByText("Movies")).toBeTruthy();
    } finally {
      Object.assign(options, before);
    }
  });

  // Both switches work in the grid, whichever the image style.
  describe.each(["cover", "poster"])("in the grid, image style %s", (style) => {
    const options = useSettings().settings.libraryOptions;
    const before = { ...options };
    afterEach(() => Object.assign(options, before));

    test.each([
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ])("titles %s, stats %s", async (showTitles, showStats) => {
      Object.assign(options, {
        display: "grid",
        imageStyle: style,
        showTitles,
        showStats,
      });
      const api = makeApi();
      api.mock
        .onGet(/\/Items\?/)
        .reply(200, { Items: [], TotalRecordCount: 12 });
      const { store } = await renderCard(LIBRARY, 180);
      await act(async () => store.set(apiAtom, api));

      await waitFor(() => expect(api.mock.history.get).toHaveLength(1));
      // The query hands its answer over on a timer.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(
        screen.queryAllByText("12 library.item_types.movies"),
      ).toHaveLength(showStats ? 1 : 0);
      expect(screen.queryAllByText("Movies")).toHaveLength(showTitles ? 1 : 0);
      // A picture alone still says its library to a screen reader.
      expect(screen.queryAllByLabelText("Movies")).toHaveLength(
        showTitles ? 0 : 1,
      );
    });

    test.each([true, false])(
      "names a library that has no image once, titles %s",
      async (showTitles) => {
        Object.assign(options, {
          display: "grid",
          imageStyle: style,
          showTitles,
        });
        await renderCard({ ...LIBRARY, ImageTags: {} }, 180);

        expect(screen.getAllByText("Movies")).toHaveLength(1);
      },
    );
  });
});

// Spec for app/(auth)/(tabs)/(search)/index.tsx with Streamystats or Marlin as the
// search engine. The rest of the page is in SearchPage.test.tsx.
import { act, render, screen, waitFor } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { getDefaultStore } from "jotai";
import SearchPage from "@/app/(auth)/(tabs)/(search)/index";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
// The header search bar is native: the screen hands its options to the
// navigation, which merges them.
const mockSearchBar: {
  placeholder?: string;
  onChangeText?: (e: { nativeEvent: { text: string } }) => void;
} = {};
jest.mock("expo-router", () => {
  const navigation = {
    setOptions: ({
      headerSearchBarOptions,
    }: {
      headerSearchBarOptions?: typeof mockSearchBar;
    }) => Object.assign(mockSearchBar, headerSearchBarOptions),
    addListener: () => () => {},
  };
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useNavigation: () => navigation,
  };
});
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.9.0",
}));
jest.mock("@/hooks/useSeerr", () => ({ useSeerr: () => ({}) }));
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule({
    searchEngine: "Streamystats",
    streamyStatsServerUrl: "https://stats.example.com",
  }),
);
jest.mock("@/components/seerr/SeerrIndexPage", () => ({
  SeerrIndexPage: () => null,
  SeerrSearchSort: jest.requireActual("@/components/search/searchSort")
    .SeerrSearchSort,
}));

/** Streamystats or Marlin, whichever is the engine. */
const searchServer = new MockAdapter(axios);

/** What Jellyfin has, by the ids or the types it is asked for. */
const ITEMS = [
  { Id: "m1", Name: "Interstellar", Type: "Movie" },
  { Id: "d1", Name: "Christopher Nolan", Type: "Person" },
  { Id: "a1", Name: "Nolan North", Type: "Person" },
  { Id: "c1", Name: "Nolan Collection", Type: "BoxSet" },
];

const search = async (text: string) => {
  const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;
  api.mock.reset();
  api.mock.onAny().reply((config) => {
    const url = new URL(
      api.axiosInstance.getUri(config),
      "https://jellyfin.example.com",
    );
    const asked = decodeURIComponent(`${url.pathname}${url.search}`);
    if (/persons/i.test(url.pathname)) {
      return [200, { Items: ITEMS.filter((item) => item.Type === "Person") }];
    }
    if (/studios/i.test(url.pathname)) return [200, { Items: [] }];
    const ids = ITEMS.filter((item) =>
      new RegExp(`[?&]ids=[^&]*${item.Id}|[?&]ids=${item.Id}`).test(asked),
    );
    const types = ITEMS.filter((item) =>
      new RegExp(`includeItemTypes=${item.Type}`, "i").test(asked),
    );
    return [200, { Items: ids.length ? ids : types }];
  });
  await render(<SearchPage />, { wrapper: createPerfWrapper().Wrapper });
  await act(async () =>
    mockSearchBar.onChangeText?.({ nativeEvent: { text } }),
  );
  return api;
};

describe("SearchPage with Streamystats", () => {
  beforeEach(() => searchServer.reset());

  // People were asked for as actors only, so a director was never found, and
  // the Collections row was filled with movies.
  test("finds directors, and asks Jellyfin for collections", async () => {
    searchServer.onAny().reply((config) => {
      const type = new URL(config.url ?? "").searchParams.get("type");
      if (type === "movies") return [200, { data: { movies: ["m1"] } }];
      if (type === "people") {
        return [200, { data: { actors: ["a1"], people: ["d1", "a1"] } }];
      }
      return [200, { data: {} }];
    });

    await search("nolan");

    await waitFor(() => screen.getByText("Christopher Nolan"));
    await waitFor(() => screen.getByText("Nolan Collection"));
    expect(screen.getAllByText("Interstellar")).toHaveLength(1);
  });

  test("takes an empty answer for what it is", async () => {
    searchServer.onAny().reply(200, { data: { movies: [], total: 0 } });

    const api = await search("nolan");

    await waitFor(() => screen.getByText("Nolan Collection"));
    expect(screen.queryByText("Interstellar")).toBeNull();
    expect(
      api.mock.history.get.filter((request) =>
        /persons/i.test(request.url ?? ""),
      ),
    ).toHaveLength(0);
  });

  // It used to say there were no results.
  test.each([
    ["is down", () => searchServer.onAny().networkError()],
    ["does not answer", () => searchServer.onAny().timeout()],
    ["fails", () => searchServer.onAny().reply(502)],
    [
      "answers with an error",
      () => searchServer.onAny().reply(200, { error: "Server not found" }),
    ],
    [
      "is behind a proxy's sign in page",
      () => searchServer.onAny().reply(200, "<!DOCTYPE html>"),
    ],
  ])("asks Jellyfin when Streamystats %s", async (_name, fail) => {
    fail();

    await search("nolan");

    await waitFor(() => screen.getByText("Interstellar"));
    await waitFor(() => screen.getByText("Christopher Nolan"));
  });
});

describe("SearchPage with Marlin", () => {
  const { settings } = jest.requireMock("@/utils/atoms/settings").useSettings();

  beforeEach(() => {
    searchServer.reset();
    settings.searchEngine = "Marlin";
    settings.marlinServerUrl = "https://marlin.example.com";
  });
  afterEach(() => {
    settings.searchEngine = "Streamystats";
  });

  test("shows what Marlin finds", async () => {
    searchServer.onAny().reply(200, { ids: ["d1"] });

    const api = await search("nolan");

    await waitFor(() =>
      expect(screen.getAllByText("Christopher Nolan").length).toBeGreaterThan(
        0,
      ),
    );
    expect(
      api.mock.history.get.filter((request) =>
        /persons/i.test(request.url ?? ""),
      ),
    ).toHaveLength(0);
  });

  test.each([
    ["an error object", { error: "down" }],
    ["a proxy's sign in page", "<!DOCTYPE html>"],
  ])("asks Jellyfin when the answer is %s", async (_name, body) => {
    searchServer.onAny().reply(200, body);

    await search("nolan");

    await waitFor(() => screen.getByText("Interstellar"));
  });
});

// Spec for app/(auth)/(tabs)/(search)/index.tsx. It lives here rather than
// next to the page because Expo Router turns every file under app/ into a route.
import { act, render, screen, waitFor } from "@testing-library/react-native";
import i18next from "i18next";
import { getDefaultStore } from "jotai";
import { initReactI18next } from "react-i18next";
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
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: undefined }),
}));
jest.mock("@/components/search/LoadingSkeleton", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    LoadingSkeleton: ({ isLoading }: { isLoading: boolean }) =>
      isLoading ? <Text>skeleton</Text> : null,
  };
});

beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "en",
    resources: {
      en: { translation: { search: { search: "Search..." } } },
      fr: { translation: { search: { search: "Rechercher..." } } },
    },
  }),
);

afterEach(() => act(() => i18next.changeLanguage("en")));

describe("SearchPage", () => {
  // The search tab stays mounted while the language changes in the settings:
  // its field kept the placeholder of the language it first opened in.
  test("names the search field in the new language after a language change", async () => {
    await render(<SearchPage />, { wrapper: createPerfWrapper().Wrapper });
    expect(mockSearchBar.placeholder).toBe("Search...");

    await act(() => i18next.changeLanguage("fr"));

    expect(mockSearchBar.placeholder).toBe("Rechercher...");
  });

  // The skeleton lies under the results. It stayed until the slowest of the
  // searches had answered, while the results showed once the movies and series
  // had, so both were on screen.
  test("takes the skeleton away when the first results show", async () => {
    const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;
    let answerArtists = () => {};
    const artistsAnswer = new Promise<[number, object]>((resolve) => {
      answerArtists = () =>
        resolve([
          200,
          { Items: [{ Id: "a1", Name: "Sabrina", Type: "MusicArtist" }] },
        ]);
    });
    api.mock.reset();
    api.mock.onAny().reply((config) => {
      const asked = `${config.url} ${JSON.stringify(config.params ?? {})}`;
      if (/Movie|Series/.test(asked)) return [200, { Items: [] }];
      if (/MusicArtist/.test(asked)) return artistsAnswer;
      // The rest is still under way.
      return new Promise(() => {});
    });
    await render(<SearchPage />, { wrapper: createPerfWrapper().Wrapper });

    await act(async () =>
      mockSearchBar.onChangeText?.({ nativeEvent: { text: "sabrina" } }),
    );
    // No movies or series, and nothing else yet: still loading, not empty.
    await waitFor(() => screen.getByText("skeleton"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByText("skeleton")).toBeTruthy();

    await act(async () => answerArtists());

    await waitFor(() => screen.getByText("Sabrina"));
    expect(screen.queryByText("skeleton")).toBeNull();
  });
});

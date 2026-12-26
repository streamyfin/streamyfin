// Spec for app/(auth)/(tabs)/(search)/index.tsx. It lives here rather than
// next to the page because Expo Router turns every file under app/ into a route.
import { act, render } from "@testing-library/react-native";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import SearchPage from "@/app/(auth)/(tabs)/(search)/index";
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
const mockSearchBar: { placeholder?: string } = {};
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
});

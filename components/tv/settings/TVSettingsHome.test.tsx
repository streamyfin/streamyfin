import type { UserConfiguration } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { initReactI18next } from "react-i18next";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";

/**
 * The root of the TV's Settings tab, through its route. Expo Router would turn a spec under
 * `app/` into a route.
 */

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest
    .requireActual("jotai")
    .atom({ basePath: "https://jellyfin.example.com" }),
  userAtom: jest.requireActual("jotai").atom({ Id: "user-1", Name: "Alex" }),
}));
// The real one loads the native download module.
jest.mock("@/providers/JellyfinProvider", () => require("@/utils/atoms/api"));
let mockProfile = { Id: "user-1", Configuration: {} as UserConfiguration };
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getUserApi: () => ({ getCurrentUser: async () => ({ data: mockProfile }) }),
  getSystemApi: () => ({
    getPublicSystemInfo: async () => ({ data: { Version: "10.11.0" } }),
  }),
  getLocalizationApi: () => ({
    getCultures: async () => ({
      data: [{ DisplayName: "French", ThreeLetterISOLanguageName: "fra" }],
    }),
  }),
}));
let mockSyncPlay = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay }),
}));
let mockFocused = true;
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useIsFocused: () => mockFocused,
    useFocusEffect: (effect: React.EffectCallback) => {
      const focused = mockFocused;
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));

stubReactNative({ OS: "ios", isTV: true });
const { defaultValues, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const TabRoot = require("@/app/(auth)/(tabs)/(tv-settings)/index").default;
const { View } = require("react-native") as typeof import("react-native");

const store = getDefaultStore();
const ROUTES = "/(auth)/(tabs)/(tv-settings)";

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);
beforeEach(() => {
  clearMmkv();
  mockSyncPlay = false;
  mockFocused = true;
  mockProfile = { Id: "user-1", Configuration: {} };
  mockRequestTVFocus.mockReset();
  store.set(settingsAtom, { ...defaultValues });
});
afterEach(() => store.set(settingsAtom, null));

const Root = () => (
  <View testID='root'>
    <TabRoot />
  </View>
);
const show = () => render(<Root />, { wrapper: QueryWrapper });
const rows = () =>
  screen
    .getAllByTestId(/^setting-row-/)
    .map((node) => node.props.testID.replace("setting-row-", ""));
const row = (id: string) => screen.getByTestId(`setting-${id}`);
const panel = () => within(screen.getByTestId("tv-settings-panel"));

describe("the root of the TV settings", () => {
  it("lists the account, then the pages a TV has, by section", async () => {
    await show();

    expect(rows()).toEqual([
      "page-account",
      "search",
      "page-playback",
      "page-quality",
      "page-audio-subtitles",
      "page-segment-skip",
      "page-home",
      "page-interface",
      "page-network",
      "page-integrations",
      "page-video-player",
      "page-storage",
      "page-logs",
      "page-about",
      "reset-all",
    ]);
    for (const section of Object.values(en.home.settings.sections)) {
      expect(screen.getByText(section)).toBeOnTheScreen();
    }
  });

  it("names the user on the account's row", async () => {
    await show();
    expect(
      within(screen.getByTestId("setting-row-page-account")).getByText("Alex"),
    ).toBeOnTheScreen();
  });

  // A preferred focus on a tab root takes it off the tab bar as the tab mounts
  // (docs/conventions/tv.md).
  it.each([
    ["with", true],
    ["without", false],
  ])(
    "leaves the initial focus on the tab bar, %s SyncPlay",
    async (_, offered) => {
      mockSyncPlay = offered;
      await show();
      expect(
        screen
          .getByTestId("root")
          .queryAll((node) => node.props.hasTVPreferredFocus === true),
      ).toHaveLength(0);
    },
  );

  it("says on the left what the page under the focus holds", async () => {
    await show();
    await fireEvent(row("page-integrations"), "focus");
    for (const name of ["Seerr", "Streamystats", "Marlin", "KefinTweaks"]) {
      expect(panel().getByText(new RegExp(name))).toBeOnTheScreen();
    }

    await fireEvent(row("page-playback"), "focus");
    expect(
      panel().getByText(
        new RegExp(en.home.settings.other.auto_play_next_episode),
      ),
    ).toBeOnTheScreen();
    expect(panel().queryByText(/SyncPlay/)).toBeNull();
  });

  it("names SyncPlay in it once the server offers it", async () => {
    mockSyncPlay = true;
    await show();
    await fireEvent(row("page-playback"), "focus");
    expect(panel().getByText(/SyncPlay/)).toBeOnTheScreen();
  });

  it("applies the languages of the Jellyfin profile as it opens", async () => {
    mockProfile.Configuration = { SubtitleLanguagePreference: "fra" };
    await show();
    await waitFor(() =>
      expect(
        store.get(settingsAtom)?.defaultSubtitleLanguage
          ?.ThreeLetterISOLanguageName,
      ).toBe("fra"),
    );
  });

  // The native tabs mount every root at launch, well before it is opened.
  it("applies the ones changed since the app started, once it is opened", async () => {
    mockFocused = false;
    const { rerender } = await show();
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    mockProfile = {
      Id: "user-1",
      Configuration: { SubtitleLanguagePreference: "fra" },
    };

    mockFocused = true;
    await rerender(<Root />);
    await waitFor(() =>
      expect(
        store.get(settingsAtom)?.defaultSubtitleLanguage
          ?.ThreeLetterISOLanguageName,
      ).toBe("fra"),
    );
  });

  it("opens a page, and takes the focus back from it", async () => {
    const { rerender } = await show();
    await fireEvent.press(row("page-quality"));
    expect(appRouter.push).toHaveBeenCalledWith(`${ROUTES}/quality`);

    mockFocused = false;
    await rerender(<Root />);
    expect(mockRequestTVFocus).not.toHaveBeenCalled();
    mockFocused = true;
    await rerender(<Root />);
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(mockRequestTVFocus.mock.calls[0][0]?.props?.testID).toBe(
      "setting-page-quality",
    );
  });
});

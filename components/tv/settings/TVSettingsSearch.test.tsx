import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { createContext } from "react";
import { initReactI18next } from "react-i18next";
import "@/augmentations/number";
import { SETTINGS_SEARCH_DEBOUNCE_MS } from "@/constants/Settings";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { remote } from "@/test-utils/tvRemote";
import en from "@/translations/en.json";
import fr from "@/translations/fr-FR.json";
import type { Settings } from "@/utils/atoms/settings";
import { tvSettingChoiceAtom } from "@/utils/atoms/tvSettingChoice";
import {
  KEYLESS_ROWS,
  pagesFor,
  rowsOf,
  settingRowKey,
} from "@/utils/settings/layout";
import { SETTINGS_REGISTRY } from "@/utils/settings/registry";

/**
 * The search of the TV's settings, through its route. What a query finds is
 * covered by utils/settings/search.test.ts.
 */

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
const mockLogout = jest.fn();
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
  useJellyfin: () => ({ logout: mockLogout }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/hooks/useTVEventHandler",
  () => jest.requireActual("@/test-utils/tvRemote").tvEventHandlerModule,
);
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
const mockClearAll = jest.fn();
jest.mock("@/utils/clearAllCache", () => ({
  clearAllCache: () => mockClearAll(),
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  lastDetection: () => ({}),
  ensureNetworkKnown: async () => undefined,
  onDetectionChanged: () => () => undefined,
}));
const mockScreenFocus = createContext(true);
jest.mock("expo-router", () => {
  const { useContext, useEffect } = jest.requireActual("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useIsFocused: () => useContext(mockScreenFocus),
    useFocusEffect: (effect: React.EffectCallback) => {
      const focused = useContext(mockScreenFocus);
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
const mockUpdateMedia = jest.fn();
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({
    updateMediaSettings: mockUpdateMedia,
    serverVersion: "10.11.0",
    cultures: [],
    areCulturesPending: false,
    isReady: true,
  }),
}));
// The native bar of Apple TV, which says what is typed in it.
jest.mock("@/modules/tv-search", () => ({
  TvSearchView: (props: object) => {
    const { View } = jest.requireActual("react-native");
    return <View testID='native-search' {...props} />;
  },
}));

stubReactNative({ OS: "ios", isTV: true });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const TAB = "@/app/(auth)/(tabs)/(tv-settings)";
const Root = require(`${TAB}/index`).default;
const Search = require(`${TAB}/settings-search`).default;
const ROUTES = "/(auth)/(tabs)/(tv-settings)";

const store = getDefaultStore();

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  stubReactNative({ OS: "ios", isTV: true });
  clearMmkv();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  store.set(tvSettingChoiceAtom, null);
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const type = async (text: string) => {
  const native = screen.queryByTestId("native-search");
  if (native) {
    await fireEvent(native, "changeText", { nativeEvent: { text } });
  } else {
    await fireEvent.changeText(screen.getByTestId("tv-search-field"), text);
  }
  await act(async () => {
    jest.advanceTimersByTime(SETTINGS_SEARCH_DEBOUNCE_MS);
  });
};
const search = async (text: string) => {
  await render(<Search />, { wrapper: QueryWrapper });
  await type(text);
};
const row = (id: string) => screen.queryByTestId(`setting-row-${id}`);
const control = (id: string) => screen.getByTestId(`setting-${id}`);
const press = (id: string) => fireEvent.press(control(id));
const focus = (id: string) => fireEvent(control(id), "focus");
const panel = () => within(screen.getByTestId("tv-settings-panel"));
const setting = (key: keyof Settings) => store.get(settingsAtom)?.[key];
const lock = (key: keyof Settings, value: unknown) =>
  store.set(pluginSettingsAtom, { [key]: { locked: true, value } } as never);

describe("the search of the TV settings", () => {
  it("is on the root, under the account, and gets the focus back", async () => {
    const App = ({ covered = false }) => (
      <mockScreenFocus.Provider value={!covered}>
        <Root />
      </mockScreenFocus.Provider>
    );
    const { rerender } = await render(<App />, { wrapper: QueryWrapper });
    expect(
      screen
        .getAllByTestId(/^setting-row-/)
        .slice(0, 2)
        .map((node) => node.props.testID),
    ).toEqual(["setting-row-page-account", "setting-row-search"]);

    await press("search");
    expect(appRouter.push).toHaveBeenCalledWith(`${ROUTES}/settings-search`);
    await rerender(<App covered />);
    await rerender(<App />);
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    expect(mockRequestTVFocus.mock.calls.at(-1)?.[0]?.props?.testID).toBe(
      "setting-search",
    );
  });

  it("types with the system's keyboard, open at once on Android TV", async () => {
    await render(<Search />, { wrapper: QueryWrapper });
    expect(screen.getByTestId("native-search")).toBeOnTheScreen();
    await screen.unmount();

    stubReactNative({ OS: "android", isTV: true });
    await render(<Search />, { wrapper: QueryWrapper });
    expect(screen.getByTestId("tv-search-field").props.autoFocus).toBe(true);
  });

  it("shows nothing until there is something to look for, and says when nothing matches", async () => {
    await search("s");
    expect(screen.queryAllByTestId(/^setting-row-/)).toHaveLength(0);
    expect(screen.queryByText(en.common.no_results)).toBeNull();

    await type("zzzz");
    expect(screen.getByText(en.common.no_results)).toBeOnTheScreen();
  });

  // The field keeps it while the user types.
  it("leaves the focus to the field", async () => {
    await search("subtitle");
    expect(screen.queryAllByTestId(/^setting-row-/).length).toBeGreaterThan(3);
    expect(
      screen.container.queryAll(
        (node) => node.props.hasTVPreferredFocus === true,
      ),
    ).toHaveLength(0);
  });
});

describe("a result on a TV", () => {
  it("is the row of its page, set in place, and says where it lives", async () => {
    await search("subtitles when muted");
    const found = within(row("subtitlesOnMute")!);
    const place = `${en.home.settings.audio_subtitles.title} › ${en.home.settings.subtitles.subtitle_title}`;
    expect(found.getByText(place)).toBeOnTheScreen();
    expect(control("subtitlesOnMute").props.accessibilityLabel).toContain(
      place,
    );

    await focus("subtitlesOnMute");
    expect(
      panel().getByText(en.home.settings.subtitles.subtitles_on_mute_hint),
    ).toBeOnTheScreen();
    await press("subtitlesOnMute");
    expect(setting("subtitlesOnMute")).toBe(!defaultValues.subtitlesOnMute);
  });

  it("changes a number with left and right", async () => {
    await search("subtitle size");
    await focus("subtitleSize");
    await remote("right");
    expect(setting("subtitleSize")).toBe(1.1);
  });

  it("opens its choices, which say where it lives", async () => {
    await search("skip intro");
    await press("skipIntro");
    expect(appRouter.push).toHaveBeenCalledWith(`${ROUTES}/setting-choice`);
    expect(store.get(tvSettingChoiceAtom)).toMatchObject({
      settingKey: "skipIntro",
      place: en.home.settings.pages.segment_skip,
    });
  });

  it("writes to the Jellyfin profile what its page writes there", async () => {
    await search(i18n.t("home.settings.subtitles.set_subtitle_track"));
    await press("rememberSubtitleSelections");
    expect(mockUpdateMedia).toHaveBeenCalledWith({
      rememberSubtitleSelections: !defaultValues.rememberSubtitleSelections,
    });
  });

  it("stays reachable once locked, says why, and writes nothing", async () => {
    lock("subtitlesOnMute", true);
    await search("subtitles when muted");
    expect(control("subtitlesOnMute").props.focusable).not.toBe(false);
    await focus("subtitlesOnMute");
    expect(
      panel().getByText(en.home.settings.disabled_by_admin),
    ).toBeOnTheScreen();
    await press("subtitlesOnMute");
    expect(setting("subtitlesOnMute")).toBe(defaultValues.subtitlesOnMute);
  });

  it("has its dot, without the reset of its page", async () => {
    store.set(settingsAtom, { ...defaultValues, subtitlesOnMute: false });
    await search("subtitles when muted");
    expect(
      within(row("subtitlesOnMute")!).getByTestId("setting-changed", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(row("reset-page")).toBeNull();
    expect(row("reset-all")).toBeNull();
  });

  // The row picked it, and the focus comes back to it.
  it("stays once it changed the app's language, and reads in the new one", async () => {
    i18n.addResourceBundle("fr", "translation", fr);
    await search("app language");
    const found = control("preferedLanguage");
    try {
      await act(async () => {
        await i18n.changeLanguage("fr");
      });
      expect(control("preferedLanguage")).toBe(found);
      expect(
        within(row("preferedLanguage")!).getByText(
          fr.home.settings.languages.app_language,
        ),
      ).toBeOnTheScreen();

      // Typed from now on, it is looked for in the new language.
      await type("app languag");
      expect(row("preferedLanguage")).toBeNull();
      await type(fr.home.settings.languages.app_language);
      expect(row("preferedLanguage")).toBeOnTheScreen();
    } finally {
      await act(async () => {
        await i18n.changeLanguage("en");
      });
    }
  });

  // Nothing is erased, nor signed out, from a list a letter changes.
  it.each([
    ["log out", "log-out", "account"],
    ["clear all cache", "clear-cache", "storage"],
    ["disable streamystats", "streamystats-disable", "integrations"],
    ["custom headers", "custom-headers", "network"],
    ["logs", "logs", "logs"],
  ])("only opens its page for %s, drawn by hand", async (text, id, page) => {
    await search(text);
    await press(id);
    expect(appRouter.push).toHaveBeenCalledTimes(1);
    expect(appRouter.push).toHaveBeenCalledWith(`${ROUTES}/${page}`);
    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockClearAll).not.toHaveBeenCalled();
  });

  it("never finds nor spells a secret", async () => {
    const SECRET = "s3cr3tkey";
    store.set(settingsAtom, { ...defaultValues, openSubtitlesApiKey: SECRET });
    await search(SECRET);
    expect(screen.getByText(en.common.no_results)).toBeOnTheScreen();
    await type("api key");
    expect(row("openSubtitlesApiKey")).toBeTruthy();
    expect(screen.queryByText(new RegExp(SECRET))).toBeNull();
  });
});

// A row the layout gives the TV has to come out of its search, with what its
// page hands it; one it does not give never does.
describe.each([
  ["tvos", "ios"],
  ["androidtv", "android"],
] as const)("on %s", (family, OS) => {
  it.each(pagesFor(family).map((page) => page.id))(
    "finds every row of the %s page, a setting as its own row",
    async (page) => {
      stubReactNative({ OS, isTV: true });
      for (const id of rowsOf(page, family)) {
        const key = settingRowKey(id);
        const titleKey = key
          ? (SETTINGS_REGISTRY[key] as { titleKey: string }).titleKey
          : KEYLESS_ROWS[id as keyof typeof KEYLESS_ROWS].titleKey;
        await search(i18n.t(titleKey));
        // Its page hides it too, with the player of a new install.
        const hidden = id === "matchRefreshRate";
        expect([id, row(id) !== null]).toEqual([id, !hidden]);
        await screen.unmount();
      }
    },
  );

  it("finds none of the phone's alone", async () => {
    stubReactNative({ OS, isTV: true });
    for (const [text, key] of [
      ["haptic", "disableHapticFeedback"],
      ["seerr", "seerrServerUrl"],
    ]) {
      await search(text);
      expect(row(key)).toBeNull();
      await screen.unmount();
    }
  });
});

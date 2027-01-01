import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import { initReactI18next } from "react-i18next";
import { Keyboard } from "react-native";
import "@/augmentations/number";
import { SETTINGS_SEARCH_DEBOUNCE_MS } from "@/constants/Settings";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import {
  scrolledPagesAtom,
  setPageScrolledAtom,
} from "@/utils/atoms/scrolledPages";
import type { Settings } from "@/utils/atoms/settings";
import { KEYLESS_ROWS, rowsOf, settingRowKey } from "@/utils/settings/layout";
import { SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { PageId } from "@/utils/settings/types";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "expo-router",
  () => jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
);
// Reached at import by pages the search can draw; neither is called here.
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => undefined },
}));
jest.mock("@/providers/DownloadProvider", () => ({ useDownload: () => ({}) }));
jest.mock("@/providers/IntroSheetProvider", () => ({
  useIntroSheet: () => ({}),
}));
// Drawn by hand on their pages, which the results only open.
jest.mock("@/components/settings/SubtitlePreview", () => ({}));
jest.mock("@/components/settings/CastReceiverSettings", () => ({}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  lastDetection: () => ({}),
  ensureNetworkKnown: async () => undefined,
  onDetectionChanged: () => () => undefined,
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: () => undefined,
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
let mockNotificationsOffered = true;
jest.mock("@/hooks/useNotificationsOffered", () => ({
  useNotificationsOffered: () => mockNotificationsOffered,
}));
// The profile writer: what crosses it goes to the Jellyfin user's profile.
const mockUpdateMedia = jest.fn();
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({
    updateMediaSettings: mockUpdateMedia,
    serverVersion: "10.11.0",
    cultures: [],
    isReady: true,
  }),
}));

stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { SettingsHome } =
  require("./SettingsHome") as typeof import("./SettingsHome");
const { GesturesSettingsPage } =
  require("./VideoAudioPages") as typeof import("./VideoAudioPages");

const store = getDefaultStore();
const FRENCH = {
  tabs: {},
  home: {
    settings: { subtitles: { subtitle_size: "Taille des sous-titres" } },
  },
};

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    fallbackLng: "en",
    resources: { en: { translation: en }, fr: { translation: FRENCH } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(async () => {
  jest.useFakeTimers();
  stubReactNative({ OS: "ios", isTV: false });
  clearMmkv();
  mockNotificationsOffered = true;
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  await i18n.changeLanguage("en");
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const type = async (query: string) => {
  await fireEvent.changeText(screen.getByTestId("settings-search"), query);
  await act(async () => {
    jest.advanceTimersByTime(SETTINGS_SEARCH_DEBOUNCE_MS);
  });
};
const search = async (query: string) => {
  await render(<SettingsHome />, { wrapper: QueryWrapper });
  await type(query);
};
const row = (id: string) => screen.queryByTestId(`setting-row-${id}`);
const lock = (settings: Record<string, unknown>) =>
  store.set(
    pluginSettingsAtom,
    Object.fromEntries(
      Object.entries(settings).map(([key, value]) => [
        key,
        { locked: true, value },
      ]),
    ) as never,
  );
const HIDDEN = { includeHiddenElements: true };
const setting = (key: keyof Settings) => store.get(settingsAtom)?.[key];

describe("the search field of the settings home", () => {
  it("keeps the pages until there is something to look for", async () => {
    await search("s");

    expect(row("page-playback")).toBeTruthy();
    expect(screen.queryByTestId("settings-search-results")).toBeNull();
  });

  it("puts the results in place of the pages, and gives them back once cleared", async () => {
    await search("subtitle size");
    expect(row("subtitleSize")).toBeTruthy();
    expect(row("page-playback")).toBeNull();
    expect(screen.queryByTestId("settings-hero")).toBeNull();

    await fireEvent.press(screen.getByTestId("settings-search-clear"));
    expect(row("subtitleSize")).toBeNull();
    expect(row("page-playback")).toBeTruthy();
    expect(screen.getByTestId("settings-hero")).toBeTruthy();
  });

  // A result is a page's body, and opened at the top it told the header so.
  it("leaves the header of a scrolled Android page alone", async () => {
    await render(
      <ClearHeaderContext.Provider value='settings-1'>
        <SettingsHome />
      </ClearHeaderContext.Provider>,
      { wrapper: QueryWrapper },
    );
    await act(() => store.set(setPageScrolledAtom, "settings-1", true));
    await type("subtitle size");
    expect(row("subtitleSize")).toBeTruthy();
    expect(store.get(scrolledPagesAtom).has("settings-1")).toBe(true);
    store.set(setPageScrolledAtom, "settings-1", false);
  });

  // Pages that hold a field put the keyboard away when left: their rows going
  // out of the results is not leaving them.
  it.each(["subtitle", "marlin"])(
    "keeps the keyboard up when the results of %p go",
    async (query) => {
      const dismiss = jest.spyOn(Keyboard, "dismiss").mockReturnValue();
      await search(query);
      await type("haptic");
      expect(row("disableHapticFeedback")).toBeTruthy();
      expect(dismiss).not.toHaveBeenCalled();
      dismiss.mockRestore();
    },
  );

  // React Native puts the page back within its own bounds when the keyboard
  // goes, and those leave out the see-through header: the field ended under it.
  it("lets the page keep its place under the header when the keyboard goes", async () => {
    await search("haptic");
    let page = screen.getByTestId("settings-search").parent;
    while (page && !page.props.automaticallyAdjustKeyboardInsets) {
      page = page.parent;
    }
    expect(page?.props.scrollToOverflowEnabled).toBe(true);
  });

  it("says when nothing matches", async () => {
    await search("zzzz");

    expect(screen.getByText(en.common.no_results)).toBeTruthy();
    expect(row("page-playback")).toBeNull();
  });

  it("follows the language changed under it", async () => {
    await search("taille des sous titres");
    expect(row("subtitleSize")).toBeNull();

    await act(async () => {
      await i18n.changeLanguage("fr");
    });
    expect(row("subtitleSize")).toBeTruthy();
    expect(screen.getByText("Taille des sous-titres")).toBeTruthy();
  });
});

describe("a result", () => {
  it("sets the setting, which its page then shows", async () => {
    const checked = () =>
      screen.getByTestId("setting-disableHapticFeedback").props
        .accessibilityState.checked;
    await search("haptic");
    const before = checked();
    await fireEvent.press(screen.getByTestId("setting-disableHapticFeedback"));
    expect(checked()).toBe(!before);

    await screen.unmount();
    await render(<GesturesSettingsPage />, { wrapper: QueryWrapper });
    expect(checked()).toBe(!before);
  });

  it("sets a choice from its menu", async () => {
    await search("skip outro");
    await fireEvent.press(
      within(row("skipOutro")!).getByRole("menuitem", {
        name: en.home.settings.other.segment_skip_auto,
      }),
    );

    expect(setting("skipOutro")).toBe("auto");
  });

  // The six settings of the Jellyfin profile go to the server with it.
  it("writes to the Jellyfin profile what its page writes there", async () => {
    await search("set subtitle track");
    await fireEvent.press(
      screen.getByTestId("setting-rememberSubtitleSelections"),
    );

    expect(mockUpdateMedia).toHaveBeenCalledWith({
      rememberSubtitleSelections: !defaultValues.rememberSubtitleSelections,
    });
  });

  it.each([
    ["a switch", "haptic", "disableHapticFeedback", "gestures"],
    ["a choice", "skip outro", "skipOutro", "segment-skip"],
    ["a stepper", "subtitle size", "subtitleSize", "audio-subtitles"],
    ["a field", "marlin server url", "marlinServerUrl", "integrations"],
  ])(
    "opens its page from the title of %s, without a write",
    async (_kind, query, key, page) => {
      const before = store.get(settingsAtom);
      await search(query);
      await fireEvent.press(screen.getByTestId(`setting-row-${key}-open`));

      expect(appRouter.push).toHaveBeenCalledWith(`/settings/${page}`);
      expect(store.get(settingsAtom)).toEqual(before);
    },
  );

  // The cross takes the press without the field being left first.
  it("writes what was typed in its field when the search is cleared", async () => {
    await search("api key");
    await fireEvent.changeText(
      screen.getByTestId("setting-openSubtitlesApiKey"),
      "typed",
    );
    await fireEvent.press(screen.getByTestId("settings-search-clear"));

    expect(row("openSubtitlesApiKey")).toBeNull();
    expect(setting("openSubtitlesApiKey")).toBe("typed");
  });

  it("tells a screen reader where it lives and why it is locked", async () => {
    lock({ skipOutro: "auto" });
    await search("skip outro");

    expect(
      screen.getByTestId("setting-row-skipOutro-open").props.accessibilityLabel,
    ).toBe(
      [
        en.home.settings.other.skip_outro,
        en.home.settings.other.skip_outro_description,
        en.home.settings.pages.segment_skip,
        en.home.settings.disabled_by_admin,
      ].join(", "),
    );
  });

  // A switch or a stepper is one element to a screen reader: its title cannot be pressed alone.
  it.each([
    ["haptic", "setting-disableHapticFeedback", "gestures"],
    ["subtitle size", "setting-row-subtitleSize", "audio-subtitles"],
  ])("opens the page of %s from a screen reader", async (query, id, page) => {
    await search(query);
    await fireEvent(screen.getByTestId(id), "accessibilityAction", {
      nativeEvent: { actionName: "open-page" },
    });

    expect(appRouter.push).toHaveBeenCalledWith(`/settings/${page}`);
  });

  it.each([
    [
      "the subtitle preview",
      "subtitle preview",
      "subtitle-preview",
      "audio-subtitles",
    ],
    ["the logs", "logs", "logs", "logs"],
    [
      "the quality on receivers",
      "chromecast",
      "remotePlaybackQuality",
      "quality",
    ],
    ["Seerr's address", "jellyseerr", "seerrServerUrl", "integrations"],
    [
      "the notifications",
      "notifications",
      "server-notifications",
      "notifications",
    ],
    ["log out", "sign out", "log-out", "account"],
  ])(
    "only opens its page for %s, drawn by hand",
    async (_what, query, id, page) => {
      await search(query);
      await fireEvent.press(screen.getByTestId(`setting-${id}`));

      expect(appRouter.push).toHaveBeenCalledTimes(1);
      expect(appRouter.push).toHaveBeenCalledWith(`/settings/${page}`);
    },
  );
});

describe("what the search shows of a setting", () => {
  it("keeps a locked one, greyed, and writes nothing", async () => {
    lock({ disableHapticFeedback: true });
    await search("haptic");
    const locked = within(row("disableHapticFeedback")!);

    expect(locked.getByText(en.home.settings.disabled_by_admin)).toBeTruthy();
    const toggle = screen.getByTestId("setting-disableHapticFeedback");
    expect(toggle.props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(toggle);
    expect(setting("disableHapticFeedback")).toBe(
      defaultValues.disableHapticFeedback,
    );
  });

  it("says it of a locked one that only opens its page", async () => {
    lock({ seerrServerUrl: "https://seerr.example.com" });
    await search("jellyseerr");

    expect(
      within(row("seerrServerUrl")!).getByText(
        en.home.settings.disabled_by_admin,
      ),
    ).toBeTruthy();
  });

  // The row model hides it, on its page as here.
  // The row is its page's, dot included; the page's reset is not a result.
  it("marks a changed one, without the reset of its page", async () => {
    store.set(settingsAtom, { ...defaultValues, disableHapticFeedback: true });
    await search("haptic");

    expect(screen.getAllByTestId("setting-changed", HIDDEN)).toHaveLength(1);
    expect(screen.queryByTestId("settings-reset-page")).toBeNull();
    expect(row("reset-all")).toBeNull();
  });

  // Drawn by hand on their pages: here they are links, which have the dot too.
  it.each<[string, keyof Settings, unknown]>([
    ["jellyseerr", "seerrServerUrl", "https://seerr.example.com"],
    [
      "chromecast quality",
      "remotePlaybackQuality",
      { ...defaultValues.remotePlaybackQuality, byKind: { cast: "4000000" } },
    ],
  ])(
    "marks a changed one that only opens its page: %s",
    async (text, key, value) => {
      await search(text);
      expect(
        within(row(key)!).queryByTestId("setting-changed", HIDDEN),
      ).toBeNull();

      await act(async () =>
        store.set(settingsAtom, { ...defaultValues, [key]: value } as never),
      );

      expect(
        within(row(key)!).getByTestId("setting-changed", HIDDEN),
      ).toBeTruthy();
    },
  );

  it("leaves out a row its page hides", async () => {
    store.set(settingsAtom, { ...defaultValues, videoPlayer: 2 } as never);
    await search("safe area");
    expect(row("safeAreaInControlsEnabled")).toBeNull();
    expect(screen.getByText(en.common.no_results)).toBeTruthy();
  });

  it("leaves out the notifications the home leaves out", async () => {
    mockNotificationsOffered = false;
    await search("notifications");

    expect(row("server-notifications")).toBeNull();
  });

  it("never finds nor spells a secret", async () => {
    const SECRET = "s3cr3tkey";
    store.set(settingsAtom, {
      ...defaultValues,
      openSubtitlesApiKey: SECRET,
      seerrApiKey: SECRET,
    });
    await search(SECRET);
    expect(screen.getByText(en.common.no_results)).toBeTruthy();

    await type("api key");
    expect(row("seerrApiKey")).toBeTruthy();
    // The one typed in its real row is masked, as on its page.
    expect(
      screen.getByTestId("setting-openSubtitlesApiKey").props.secureTextEntry,
    ).toBe(true);
    expect(screen.queryByText(new RegExp(SECRET))).toBeNull();
    expect(screen.getAllByDisplayValue(SECRET)).toHaveLength(1);
  });
});

// A page added to the layout, or a row it moves, has to come out of the search too.
describe.each(["ios", "android"] as const)("on %s", (OS) => {
  const PAGES = [
    "playback",
    "gestures",
    "quality",
    "audio-subtitles",
    "segment-skip",
    "music",
    "audiobooks",
    "home",
    "interface",
    "downloads",
    "integrations",
    "video-player",
    "logs",
  ] as const satisfies PageId[];
  const DRAWN_BY_HAND = new Set<string>([
    "remotePlaybackQuality",
    "castReceiverChannel",
    "seerrServerUrl",
    "seerrApiKey",
    "autoLoginSeerr",
  ]);

  it.each(PAGES)(
    "sets from the results the settings of the %s page",
    async (page) => {
      stubReactNative({ OS, isTV: false });
      for (const id of rowsOf(page, OS)) {
        const key = settingRowKey(id);
        const titleKey = key
          ? (SETTINGS_REGISTRY[key] as { titleKey: string }).titleKey
          : KEYLESS_ROWS[id as keyof typeof KEYLESS_ROWS].titleKey;
        await search(i18n.t(titleKey));
        const shown = row(id);
        const hidden = key !== null && shown === null;
        const settable =
          screen.queryByTestId(`setting-row-${id}-open`) !== null;
        expect([id, hidden || settable]).toEqual([
          id,
          hidden || (key !== null && !DRAWN_BY_HAND.has(id)),
        ]);
        if (hidden) {
          expect([
            "safeAreaInControlsEnabled",
            "enablePinchToZoom",
            "enableDoubleTapToSeek",
          ]).toContain(id);
        }
        await screen.unmount();
      }
    },
  );
});

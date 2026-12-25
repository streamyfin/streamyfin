import { existsSync } from "node:fs";
import { join } from "node:path";
import { disabled } from "@expo/ui/swift-ui/modifiers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type React from "react";
import { initReactI18next } from "react-i18next";
import "@/augmentations/number";
import { APP_LANGUAGES } from "@/i18n";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { rowsOf } from "@/utils/settings/layout";
import type { PageId } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";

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
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: () => undefined,
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));

// What the pieces kept as they are reach: the disk, the music cache, the intro.
const mockDeleteAllFiles = jest.fn(async () => undefined);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    deleteAllFiles: mockDeleteAllFiles,
    appSizeUsage: async () => ({ appSize: 1, total: 4, remaining: 2 }),
  }),
}));
const mockClearMusicCache = jest.fn(async () => undefined);
const mockClearSongs = jest.fn(async () => undefined);
jest.mock("@/providers/AudioStorage", () => ({
  clearCache: () => mockClearMusicCache(),
  clearPermanentDownloads: () => mockClearSongs(),
  getStorageStats: async () => ({ cacheSize: 0, permanentSize: 0 }),
}));
jest.mock("@/hooks/useConfirmDelete", () => ({
  useConfirmDelete:
    () =>
    ({ onConfirm }: { onConfirm: () => Promise<void> }) =>
      onConfirm(),
}));
const mockShowIntro = jest.fn();
jest.mock("@/providers/IntroSheetProvider", () => ({
  useIntroSheet: () => ({ showIntro: mockShowIntro }),
}));
jest.mock("@/utils/version", () => ({
  getVersionInfo: () => ({ display: "0.55.2" }),
}));
// Pieces with specs of their own.
jest.mock("@/components/settings/CustomHeadersSettings", () => ({
  CustomHeadersSettings: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>custom headers</Text>;
  },
}));
jest.mock("@/components/settings/LocalNetworkSettings", () => ({
  LocalNetworkSettings: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>local network</Text>;
  },
}));

stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { apiAtom } =
  require("@/providers/JellyfinProvider") as typeof import("@/providers/JellyfinProvider");
const personalization =
  require("./PersonalizationPages") as typeof import("./PersonalizationPages");
const connections =
  require("./ConnectionPages") as typeof import("./ConnectionPages");
const advanced = require("./AdvancedPages") as typeof import("./AdvancedPages");

const PAGES: Partial<Record<PageId, React.ComponentType>> = {
  home: personalization.HomeSettingsPage,
  interface: personalization.InterfaceSettingsPage,
  downloads: personalization.DownloadsSettingsPage,
  network: connections.NetworkSettingsPage,
  storage: advanced.StorageSettingsPage,
  logs: advanced.LogsSettingsPage,
  about: advanced.AboutSettingsPage,
};
const store = getDefaultStore();
const api = () =>
  (store.get(apiAtom) as unknown as { mock: import("axios-mock-adapter") })
    .mock;

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  jest.clearAllMocks();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  api().reset();
  api()
    .onGet(/\/UserViews/)
    .reply(200, {
      Items: [
        { Id: "lib-movies", Name: "Movies" },
        { Id: "lib-shows", Name: "Shows" },
      ],
    });
});

afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const renderPage = async (page: PageId) => {
  const Page = PAGES[page] as React.ComponentType;
  await render(<Page />, { wrapper: QueryWrapper });
  // The libraries and the disk answer after the first render.
  await act(async () => {});
};
const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const storeSettings = (update: Partial<Settings>) =>
  store.set(settingsAtom, { ...defaultValues, ...update });
const rowOf = (id: string) => within(screen.getByTestId(`setting-row-${id}`));
const choicesIn = (id: string) =>
  rowOf(id)
    .getAllByRole("menuitem")
    .map((item) => item.props.accessibilityLabel ?? item.props.children);
const chooseIn = async (id: string, label: string) =>
  fireEvent.press(
    rowOf(id)
      .getAllByRole("menuitem")
      .find(
        (item) =>
          (item.props.accessibilityLabel ?? item.props.children) === label,
      ) as never,
  );

describe("the pages drawn from the layout", () => {
  it.each(Object.keys(PAGES) as PageId[])(
    "the %s page shows every row the layout places on an iPhone",
    async (page) => {
      await renderPage(page);

      const shown = rowsOf(page, "ios").filter(
        (row) => screen.queryByTestId(`setting-row-${row}`) !== null,
      );
      expect(shown).toEqual(rowsOf(page, "ios"));
    },
  );
});

describe("the home page", () => {
  it("says what the hero carousel shows (discussion #1774)", async () => {
    await renderPage("home");

    expect(
      rowOf("showHeroCarousel").getByText(
        en.home.settings.appearance.show_hero_carousel_hint,
      ),
    ).toBeTruthy();
    expect(en.home.settings.appearance.show_hero_carousel_hint).toMatch(
      /Continue watching, Next up and Recently added/,
    );
  });

  it.each<[boolean, boolean]>([
    [false, true],
    [true, false],
  ])(
    "with the carousel on: %s, greys its two filters: %s",
    async (carousel, greyed) => {
      storeSettings({ showHeroCarousel: carousel });
      await renderPage("home");

      for (const [key, choice] of [
        ["hiddenHomeHeroSections", en.home.next_up],
        ["hiddenHomeHeroMediaTypes", en.common.movies],
      ] as const) {
        await chooseIn(key, choice);
        expect([
          key,
          rowOf(key).queryByText(
            en.home.settings.disabled_reasons.hero_carousel_off,
          ) !== null,
          stored()[key] === undefined,
        ]).toEqual([key, greyed, greyed]);
      }
    },
  );
});

describe("the interface page", () => {
  it("offers the system language, then APP_LANGUAGES as they are", async () => {
    await renderPage("interface");

    expect(choicesIn("preferedLanguage")).toEqual([
      en.home.settings.languages.system,
      ...APP_LANGUAGES.map((language) => language.label),
    ]);
  });

  it.each<[string, string, string | undefined]>([
    ["a language", "Deutsch", "de"],
    ["the system's", en.home.settings.languages.system, undefined],
  ])("writes %s", async (_what, label, value) => {
    storeSettings({ preferedLanguage: "fr" });
    await renderPage("interface");

    await chooseIn("preferedLanguage", label);

    expect(stored().preferedLanguage).toBe(value);
  });

  it("hides libraries from a menu of the user's libraries, with no page of its own", async () => {
    await renderPage("interface");

    // The libraries come from the server.
    await waitFor(() =>
      expect(choicesIn("hiddenLibraries")).toEqual(["Movies", "Shows"]),
    );
    await chooseIn("hiddenLibraries", "Shows");
    expect(stored().hiddenLibraries).toEqual(["lib-shows"]);
    expect(
      existsSync(
        join(
          __dirname,
          "../../app/(auth)/(tabs)/(more)/settings/appearance/hide-libraries",
        ),
      ),
    ).toBe(false);
  });

  describe("before the server gave the libraries", () => {
    /** Whether the row's menu is the one SwiftUI greys and keeps shut. */
    const librariesClosed = () => {
      const menu = rowOf("hiddenLibraries").getByTestId("swiftui-menu");
      return JSON.stringify(menu.props.menuModifiers).includes(
        JSON.stringify(disabled(true)),
      );
    };

    // It opened on an empty menu.
    it("keeps their row closed, then opens it", async () => {
      let answer = (_reply: [number, unknown]) => {};
      api()
        .onGet(/\/UserViews/)
        .reply(() => new Promise((resolve) => (answer = resolve)));
      await renderPage("interface");
      expect(librariesClosed()).toBe(true);

      await act(async () =>
        answer([200, { Items: [{ Id: "lib-movies", Name: "Movies" }] }]),
      );

      await waitFor(() => expect(librariesClosed()).toBe(false));
      expect(choicesIn("hiddenLibraries")).toEqual(["Movies"]);
    });

    it.each<[string, () => void]>([
      [
        "the server fails",
        () =>
          api()
            .onGet(/\/UserViews/)
            .reply(500),
      ],
      [
        "the network is gone",
        () =>
          api()
            .onGet(/\/UserViews/)
            .networkError(),
      ],
    ])("does not hold the row when %s", async (_what, answer) => {
      answer();
      await renderPage("interface");

      await waitFor(() => expect(librariesClosed()).toBe(false));
    });

    it("does not hold the row while a failed read is tried again", async () => {
      // Without the default answer, which would come before the failure.
      api().reset();
      api()
        .onGet(/\/UserViews/)
        .replyOnce(500)
        .onGet(/\/UserViews/)
        .reply(() => new Promise(() => {}));
      const client = new QueryClient({
        defaultOptions: {
          queries: {
            gcTime: Number.POSITIVE_INFINITY,
            retry: 1,
            retryDelay: 0,
          },
        },
      });
      await render(<personalization.InterfaceSettingsPage />, {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });

      await waitFor(() => expect(api().history.get).toHaveLength(2));
      expect(librariesClosed()).toBe(false);
      client.clear();
    });
  });
});

describe("the downloads page", () => {
  it("is the Live Activity, which only an iPhone has", () => {
    expect(rowsOf("downloads", "ios")).toEqual(["showDownloadLiveActivity"]);
    expect(rowsOf("downloads", "android")).toEqual([]);
  });
});

describe("the network page", () => {
  it("names the server the app reaches, beside its headers and local network", async () => {
    storage.set("serverUrl", "https://remote.example");
    await renderPage("network");

    expect(
      rowOf("current-server").getByText("https://remote.example"),
    ).toBeTruthy();
    expect(screen.getByText("custom headers")).toBeTruthy();
    expect(screen.getByText("local network")).toBeTruthy();
  });
});

describe("the storage page", () => {
  it.each<[string, string, jest.Mock]>([
    [
      "downloaded-files",
      en.home.settings.storage.delete_all_downloaded_files,
      mockDeleteAllFiles,
    ],
    [
      "music-cache",
      en.home.settings.storage.clear_music_cache,
      mockClearMusicCache,
    ],
    [
      "music-cache",
      en.home.settings.storage.delete_all_downloaded_songs,
      mockClearSongs,
    ],
  ])("in its %s row, %s does it", async (row, label, done) => {
    await renderPage("storage");

    await fireEvent.press(rowOf(row).getByLabelText(label));
    await act(async () => {});

    expect(done).toHaveBeenCalledTimes(1);
  });

  it("leaves clearing every cache to the TV", () => {
    expect(rowsOf("storage", "ios")).not.toContain("clear-cache");
    expect(rowsOf("storage", "tvos")).toContain("clear-cache");
  });
});

describe("the logs page", () => {
  it("never takes crash reports from the plugin's free default", async () => {
    store.set(pluginSettingsAtom, {
      sentryEnabled: { locked: false, value: false },
    } as never);
    await renderPage("logs");

    expect(
      screen.getByTestId("setting-sentryEnabled").props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(stored().sentryEnabled).toBeUndefined();
  });

  it("opens the logs", async () => {
    await renderPage("logs");

    await fireEvent.press(screen.getByTestId("setting-logs"));

    expect(appRouter.push).toHaveBeenCalledWith("/settings/logs/viewer/page");
  });
});

describe("the about page", () => {
  it("shows the app's version", async () => {
    await renderPage("about");

    expect(rowOf("app-version").getByText("0.55.2")).toBeTruthy();
  });

  it.each<[string, () => void]>([
    ["intro", () => expect(mockShowIntro).toHaveBeenCalledTimes(1)],
    [
      "reset-intro",
      () => expect(storage.getBoolean("hasShownIntro")).toBe(false),
    ],
  ])("runs its %s row", async (row, check) => {
    storage.set("hasShownIntro", true);
    await renderPage("about");

    await fireEvent.press(screen.getByTestId(`setting-${row}`));

    check();
  });
});

// Until the next PR draws Integrations, the Plugins pages stay: nothing moved
// here may show on them too.
describe("a row moved to these pages", () => {
  it.each<[string, () => React.ComponentType, string]>([
    [
      "crash reports, from the Plugins page",
      () => require("./PluginSettings").PluginSettings,
      en.home.settings.plugins.crash_reports,
    ],
    [
      "the watchlists tab, from the Streamystats page",
      () =>
        require("@/app/(auth)/(tabs)/(more)/settings/plugins/streamystats/page")
          .default,
      en.home.settings.plugins.streamystats.hide_watchlists_tab,
    ],
  ])("leaves %s", async (_what, load, title) => {
    const Old = load();
    await render(<Old />, { wrapper: QueryWrapper });

    expect(screen.queryByText(title)).toBeNull();
  });
});

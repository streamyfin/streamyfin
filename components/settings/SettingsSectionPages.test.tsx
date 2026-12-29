import { existsSync } from "node:fs";
import { join } from "node:path";
import { disabled } from "@expo/ui/swift-ui/modifiers";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { Image as ExpoImage } from "expo-image";
import i18n from "i18next";
import { getDefaultStore, useAtomValue } from "jotai";
import type React from "react";
import { useEffect } from "react";
import { initReactI18next } from "react-i18next";
import { Alert, Text } from "react-native";
import { accountKeyFor } from "@/utils/accountKey";
import "@/augmentations/number";
import { toast } from "sonner-native";
import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  DOWNLOAD_REQUEST_KEY_PREFIX,
  DOWNLOAD_STORE_INDEX_KEY,
  DOWNLOAD_STORE_KEY_PREFIX,
  DOWNLOAD_VIDEO_CARRIED_KEY,
  DOWNLOAD_VIDEO_SETTLED_KEY,
  LEGACY_DOWNLOADS_KEY,
} from "@/constants/Downloads";
import { SEERR_USER_STORAGE_KEY } from "@/constants/Seerr";
import { useSeerr } from "@/hooks/useSeerr";
import { APP_LANGUAGES } from "@/i18n";
import { fakeFiles } from "@/test-utils/fileSystem";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { settingsOnDisk } from "@/test-utils/storedSettings";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import {
  customHeadersVersionAtom,
  getIntegrationHeaders,
  updateIntegrationHeaderConfig,
} from "@/utils/customHeaders";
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
const mockParams: { current: Record<string, unknown> } = { current: {} };
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => mockParams.current,
}));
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
  getAudioStorageSize: () => 1,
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
// The pages are drawn without a provider: one store for them and the app.
jest.mock("@/utils/store", () => ({
  store: jest.requireActual("jotai").getDefaultStore(),
}));
jest.mock("@/utils/version", () => ({
  getVersionInfo: () => ({ display: "0.55.2" }),
}));
// The network an address is resolved over: an https address answers, nothing else does.
const mockProbe = jest.fn(async (url: string, _headers?: object) => ({
  status: url.startsWith("https://")
    ? ("ok" as const)
    : ("unreachable" as const),
}));
jest.mock("@/utils/serverUrl/probes/reachability", () => ({
  reachabilityProbe: (url: string, _signal: AbortSignal, headers?: object) =>
    headers && Object.keys(headers).length > 0
      ? mockProbe(url, headers)
      : mockProbe(url),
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
const {
  defaultValues,
  pluginSettingsAtom,
  pluginSettingsAccountAtom,
  settingsAtom,
} =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { apiAtom, userAtom } =
  require("@/providers/JellyfinProvider") as typeof import("@/providers/JellyfinProvider");
const personalization =
  require("./PersonalizationPages") as typeof import("./PersonalizationPages");
const connections =
  require("./ConnectionPages") as typeof import("./ConnectionPages");
const advanced = require("./AdvancedPages") as typeof import("./AdvancedPages");

const { useDisableStreamystats } =
  require("@/hooks/useIntegrationSettings") as typeof import("@/hooks/useIntegrationSettings");

const { default: IntegrationsRoute } =
  require("@/app/(auth)/(tabs)/(more)/settings/integrations/index") as typeof import("@/app/(auth)/(tabs)/(more)/settings/integrations/index");
const { default: WatchlistsPage } =
  require("@/app/(auth)/(tabs)/(more)/watchlists/index") as typeof import("@/app/(auth)/(tabs)/(more)/watchlists/index");

const PAGES: Partial<Record<PageId, React.ComponentType>> = {
  home: personalization.HomeSettingsPage,
  interface: personalization.InterfaceSettingsPage,
  downloads: personalization.DownloadsSettingsPage,
  network: connections.NetworkSettingsPage,
  integrations: connections.IntegrationsSettingsPage,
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
  mockParams.current = {};
  jest.clearAllMocks();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  // What a test locks was given to the account signed in.
  store.set(pluginSettingsAccountAtom, accountKeyFor(store.get(userAtom)));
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
const stored = () => settingsOnDisk(store.get(userAtom));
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

// Seerr's sign-in draws its three settings itself, once a test of the server passed.
const DRAWN_BY_THEIR_GROUP = new Set([
  "seerrServerUrl",
  "seerrApiKey",
  "autoLoginSeerr",
]);

describe("the pages drawn from the layout", () => {
  it.each(Object.keys(PAGES) as PageId[])(
    "the %s page shows every row the layout places on an iPhone",
    async (page) => {
      await renderPage(page);

      const placed = rowsOf(page, "ios").filter(
        (row) => !DRAWN_BY_THEIR_GROUP.has(row),
      );
      const shown = placed.filter(
        (row) => screen.queryByTestId(`setting-row-${row}`) !== null,
      );
      expect(shown).toEqual(placed);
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

  // One byte of video and one of music, of four, with two free: the music was
  // counted as something else on the device.
  it("counts the music as space the app takes", async () => {
    await renderPage("storage");

    expect(await screen.findByText("App 50.00%")).toBeTruthy();
    expect(screen.getByText("Device 0.00%")).toBeTruthy();
  });

  it("leaves clearing every cache to the TV, and gives a phone its own", () => {
    expect(rowsOf("storage", "ios")).not.toContain("clear-cache");
    expect(rowsOf("storage", "tvos")).toContain("clear-cache");
    expect(rowsOf("storage", "ios")).toContain("image-cache");
    expect(rowsOf("storage", "tvos")).not.toContain("image-cache");
  });
});

describe("clearing a phone's cache", () => {
  const IMAGE = "https://jf.example.com/Items/1/Images/Primary?tag=a";
  // What useImageColorsReturn keeps for an image it took its colours from.
  const COLOURS = [`${IMAGE}-primary`, `${IMAGE}-text`];
  const KEPT: [string, string][] = [
    ["the settings", SETTINGS_KEY],
    ["the server", "serverUrl"],
    ["the session", "token"],
    ["the account", "user"],
    ["the other accounts", "previousServers"],
    ["the downloads of an older version", LEGACY_DOWNLOADS_KEY],
    ["the pending downloads", "downloads.pending.v1.json"],
    ["the list of downloads", DOWNLOAD_STORE_INDEX_KEY],
    ["the mark of the carried downloads", DOWNLOAD_VIDEO_CARRIED_KEY],
    ["the downloads settled before", DOWNLOAD_VIDEO_SETTLED_KEY],
    ["a finished download", `${DOWNLOAD_RECORD_KEY_PREFIX}item.source`],
    ["a requested download", `${DOWNLOAD_REQUEST_KEY_PREFIX}movie:item`],
    ["a download key added later", `${DOWNLOAD_STORE_KEY_PREFIX}added later`],
    ["what the app shows offline", "REACT_QUERY_OFFLINE_CACHE"],
    ["the music queue", "music_player_queue"],
    ["an integration's headers", "custom_headers_config_seerr"],
    ["the intro, seen", "hasShownIntro"],
  ];
  const DOWNLOAD = "file:///documents/movie.mp4";

  const clearCache = async () => {
    for (const [, key] of KEPT) storage.set(key, "kept");
    for (const key of COLOURS) storage.set(key, "#123456");
    fakeFiles.clear();
    fakeFiles.add(DOWNLOAD);
    await renderPage("storage");
    await fireEvent.press(screen.getByTestId("setting-image-cache"));
    await act(async () => {});
  };

  let disk: jest.SpyInstance;
  let memory: jest.SpyInstance;
  beforeEach(() => {
    disk = jest.spyOn(ExpoImage, "clearDiskCache").mockResolvedValue(true);
    memory = jest.spyOn(ExpoImage, "clearMemoryCache").mockResolvedValue(true);
  });
  afterEach(() => {
    disk.mockRestore();
    memory.mockRestore();
  });

  it("clears the images, on disk and in memory, and the colours taken from them", async () => {
    await clearCache();

    expect([disk.mock.calls.length, memory.mock.calls.length]).toEqual([1, 1]);
    expect(COLOURS.filter((key) => storage.contains(key))).toEqual([]);
    expect(jest.mocked(toast.success)).toHaveBeenCalledWith(
      en.home.settings.storage.cache_cleared,
    );
  });

  it.each(KEPT)("keeps %s", async (_what, key) => {
    await clearCache();

    expect(storage.getString(key)).toBe("kept");
  });

  it("deletes no downloaded file, and leaves the music cache alone", async () => {
    await clearCache();

    expect(fakeFiles.deleted()).toEqual([]);
    expect(mockDeleteAllFiles).not.toHaveBeenCalled();
    expect(mockClearMusicCache).not.toHaveBeenCalled();
    expect(mockClearSongs).not.toHaveBeenCalled();
  });

  it("says so when the images could not be cleared", async () => {
    disk.mockRejectedValue(new Error("disk"));
    await clearCache();

    expect(jest.mocked(toast.error)).toHaveBeenCalledWith(
      en.home.settings.storage.clear_all_cache_error_desc,
    );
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

    expect(appRouter.push).toHaveBeenCalledWith("/settings/logs/viewer");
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

describe("the integrations page", () => {
  const SETTINGS_SCREENS = join(
    __dirname,
    "../../app/(auth)/(tabs)/(more)/settings",
  );
  const STATS = "https://stats.example.com";
  const lock = (values: Partial<Settings>) => {
    storeSettings(values);
    store.set(
      pluginSettingsAtom,
      Object.fromEntries(
        Object.entries(values).map(([key, value]) => [
          key,
          { locked: true, value },
        ]),
      ) as never,
    );
  };
  const typeInto = async (key: string, text: string) => {
    const field = screen.getByTestId(`setting-${key}`);
    await fireEvent(field, "focus");
    await fireEvent.changeText(field, text);
    await fireEvent(field, "endEditing");
    await act(async () => {});
  };
  const ENGINES = ["Jellyfin", "Marlin", "Streamystats"] as const;
  const BOTH = { streamyStatsServerUrl: STATS, marlinServerUrl: STATS };
  // The engine the menu's trigger shows, its choices left aside.
  const engineShown = () =>
    ENGINES.filter((engine) =>
      rowOf("searchEngine")
        .getAllByText(engine)
        .some((node) => node.props.accessibilityRole !== "menuitem"),
    );

  it.each([
    "plugins/page.tsx",
    "plugins/seerr/page.tsx",
    "plugins/streamystats/page.tsx",
    "plugins/marlin-search/page.tsx",
    "plugins/kefinTweaks/page.tsx",
  ])("takes the place of the Plugins screen %s", (screenFile) => {
    expect(existsSync(join(SETTINGS_SCREENS, screenFile))).toBe(false);
    expect(existsSync(join(SETTINGS_SCREENS, "integrations/index.tsx"))).toBe(
      true,
    );
  });

  describe("opened on a group", () => {
    // Every card, a header's one included: it has no title to say whose it is.
    const cards = () =>
      screen
        .getAllByTestId(/^(settings-group-|setting-row-.*-headers$)/)
        .map((card) =>
          card.props.testID.replace(/^(settings-group|setting-row)-/, ""),
        );
    const USUAL = [
      "seerr",
      "streamystats",
      "streamystats-headers",
      "search",
      "marlin-headers",
      "kefintweaks",
      "wikidata",
      "plugin",
    ];
    const openRoute = async (params: Record<string, unknown>) => {
      mockParams.current = params;
      await render(<IntegrationsRoute />, { wrapper: QueryWrapper });
      await act(async () => {});
    };

    // It opened on Seerr: on an iPhone SE the tab bar hid Streamystats.
    it("starts at Streamystats from the lists' link", async () => {
      await render(<WatchlistsPage />, { wrapper: QueryWrapper });
      await fireEvent.press(screen.getByText(en.watchlists.go_to_settings));
      const [{ pathname, params }] = appRouter.push.mock.calls[0];
      expect(pathname).toBe("/settings/integrations");

      await openRoute(params);

      expect(cards()).toEqual([
        "streamystats",
        "streamystats-headers",
        "seerr",
        "search",
        "marlin-headers",
        "kefintweaks",
        "wikidata",
        "plugin",
      ]);
    });

    it.each<[string, Record<string, unknown>]>([
      ["from the settings, with no group", {}],
      ["on a group it does not know", { group: "gone" }],
      ["on an empty group", { group: "" }],
      ["on a group given twice", { group: ["streamystats", "search"] }],
      ["on its first group", { group: "seerr" }],
    ])("keeps its usual order %s", async (_how, params) => {
      await openRoute(params);

      expect(cards()).toEqual(USUAL);
    });
  });

  it("draws Seerr's sign-in in its group", async () => {
    await renderPage("integrations");

    expect(
      within(screen.getByTestId("settings-group-seerr")).getByText(
        en.home.settings.plugins.seerr.server_url,
      ),
    ).toBeTruthy();
  });

  // With no Seerr address either, the password shows until Jellyfin says
  // whether it has Quick Connect. It took the focus, which scrolled the page
  // down to it, and then went away.
  it("gives no field the focus while Quick Connect has not answered", async () => {
    api()
      .onGet(/QuickConnect\/Enabled/)
      .reply(() => new Promise(() => {}));
    await renderPage("integrations");

    expect(
      screen.getByText(en.home.settings.plugins.seerr.password),
    ).toBeTruthy();
    expect(
      screen.container.queryAll((node) => node.props.autoFocus === true),
    ).toEqual([]);
  });

  it.each(ENGINES)(
    "names %s, the engine the searches go to",
    async (engine) => {
      storeSettings({ searchEngine: engine, ...BOTH });
      await renderPage("integrations");

      expect(engineShown()).toEqual([engine]);
    },
  );

  // The Marlin and Streamystats pages each had a switch that wrote these.
  it.each<[Settings["searchEngine"], Settings["searchEngine"]]>([
    ["Jellyfin", "Marlin"],
    ["Jellyfin", "Streamystats"],
    ["Marlin", "Jellyfin"],
    ["Streamystats", "Jellyfin"],
  ])("sends the searches from %s to %s in one menu", async (from, to) => {
    storeSettings({ searchEngine: from, ...BOTH });
    await renderPage("integrations");

    await chooseIn("searchEngine", to);

    expect(stored().searchEngine).toBe(to);
  });

  describe.each([
    ["Streamystats", "streamyStatsServerUrl", "Marlin", "marlinServerUrl"],
    ["Marlin", "marlinServerUrl", "Streamystats", "streamyStatsServerUrl"],
  ] as const)("%s among the search engines", (engine, url, other, otherUrl) => {
    const greyed = () =>
      rowOf("searchEngine")
        .getAllByRole("menuitem")
        .filter((item) => item.props.accessibilityState?.disabled)
        .map((item) => item.props.children);

    // Chosen without an address, every search came back empty.
    it("cannot be chosen without its address, the other's in place", async () => {
      storeSettings({ [otherUrl]: STATS });
      await renderPage("integrations");
      expect(greyed()).toEqual([engine]);

      await chooseIn("searchEngine", engine);
      expect(stored().searchEngine).toBeUndefined();

      await chooseIn("searchEngine", other);
      expect(stored().searchEngine).toBe(other);
    });

    it("can be chosen as soon as its address is in place", async () => {
      await renderPage("integrations");
      expect(greyed()).toContain(engine);
      await typeInto(url, "stats.example.com");
      await waitFor(() => expect(greyed()).toEqual([other]));

      await chooseIn("searchEngine", engine);

      expect(stored().searchEngine).toBe(engine);
    });

    // Another account of the device can have its address: the pick is kept.
    it("reads as Jellyfin, which answers, when chosen before without an address", async () => {
      storeSettings({ searchEngine: engine, [otherUrl]: STATS });
      await renderPage("integrations");

      expect(engineShown()).toEqual(["Jellyfin"]);
      expect(greyed()).toEqual([engine]);
      expect(store.get(settingsAtom)?.searchEngine).toBe(engine);
    });

    // The pick is the device's: another account can have its own address.
    it.each([
      [engine, "is answered by Jellyfin", "Jellyfin"],
      [other, "stays", other],
    ])(
      "with the address emptied, %s %s, and the pick is kept",
      async (chosen, _outcome, answers) => {
        storeSettings({ searchEngine: chosen, ...BOTH });
        await renderPage("integrations");

        await typeInto(url, "");

        expect(stored()[url]).toBe("");
        expect(store.get(settingsAtom)?.searchEngine).toBe(chosen);
        expect(engineShown()).toEqual([answers]);
      },
    );

    it("stays the pick an administrator locked, with the address emptied", async () => {
      lock({ searchEngine: engine });
      storeSettings({ searchEngine: engine, [url]: STATS });
      await renderPage("integrations");

      await typeInto(url, "");

      expect(stored()).toMatchObject({ [url]: "", searchEngine: engine });
      expect(engineShown()).toEqual(["Jellyfin"]);
    });

    it("stays the engine when an administrator locked its address", async () => {
      lock({ [url]: STATS });
      storeSettings({ searchEngine: engine, [otherUrl]: STATS });
      await renderPage("integrations");

      await typeInto(url, "");

      expect(greyed()).toEqual([]);
      expect(engineShown()).toEqual([engine]);
    });
  });

  it.each<[string, keyof Settings]>([
    ["the Streamystats address", "streamyStatsServerUrl"],
    ["the Marlin address", "marlinServerUrl"],
  ])("opens no keyboard on %s an administrator set", async (_what, key) => {
    lock({ [key]: STATS });
    await renderPage("integrations");

    const field = screen.getByTestId(`setting-${key}`);
    expect([field.props.value, field.props.editable]).toEqual([STATS, false]);
  });

  it("opens no keyboard on the Seerr address an administrator set", async () => {
    lock({ seerrServerUrl: "https://seerr.example.com" });
    await renderPage("integrations");

    expect(
      screen.getByDisplayValue("https://seerr.example.com").props.editable,
    ).toBe(false);
  });

  describe("the Seerr address on the sign-in form", () => {
    const OLD = "https://old.example.com";
    const MOVED = "https://moved.example.com";
    const provide = (value: string) =>
      store.set(pluginSettingsAtom, {
        seerrServerUrl: { locked: false, value },
      } as never);

    beforeEach(() => provide(OLD));

    it("follows the plugin's when that one changes", async () => {
      await renderPage("integrations");
      expect(screen.getByDisplayValue(OLD)).toBeOnTheScreen();

      await act(async () => provide(MOVED));
      expect(screen.getByDisplayValue(MOVED)).toBeOnTheScreen();
    });

    it("stays as typed when the plugin's changes", async () => {
      await renderPage("integrations");
      await fireEvent.changeText(screen.getByDisplayValue(OLD), "https://mine");

      await act(async () => provide(MOVED));
      expect(screen.getByDisplayValue("https://mine")).toBeOnTheScreen();
    });
  });

  // The plugin's address changed under the session: nothing signs it out.
  describe("Seerr's headers, held back while signed in to it", () => {
    const MOVED = "https://moved.example.com";
    const TEXTS = en.home.settings.plugins.seerr;
    const configure = (source: "custom" | "none") =>
      updateIntegrationHeaderConfig(
        "seerr",
        {
          source,
          customHeaders: [{ key: "X-Gate", value: "s3cret", enabled: true }],
        },
        "https://seerr.example.com",
      );
    const asked = jest.fn();
    // Signed in, with a client built as it renders, as every Seerr screen has.
    const Session = () => {
      const { setSeerrUser } = useSeerr();
      useEffect(() => {
        setSeerrUser({ id: 7 } as never);
        return () => setSeerrUser(undefined);
      }, [setSeerrUser]);
      useAtomValue(customHeadersVersionAtom);
      const headers = getIntegrationHeaders("seerr", MOVED);
      useQuery({
        queryKey: ["seerr", "read"],
        queryFn: async () => {
          asked(headers);
          return null;
        },
      });
      return null;
    };
    const sendThem = async () => {
      const Page = connections.IntegrationsSettingsPage;
      await render(
        <>
          <Session />
          <Page />
        </>,
        { wrapper: QueryWrapper },
      );
      expect(
        screen.getByText(TEXTS.reset_seerr_config_button),
      ).toBeOnTheScreen();
      await waitFor(() => expect(asked).toHaveBeenCalledWith({}));
      asked.mockClear();
      await fireEvent.press(
        screen.getByText(i18n.t("custom_headers.send_to", { address: MOVED })),
      );
    };

    beforeEach(() => {
      asked.mockClear();
      configure("custom");
      lock({ seerrServerUrl: MOVED });
    });
    afterEach(() => act(async () => configure("none")));

    it("are sent once asked to, and never asked for without them again", async () => {
      storage.setAny(SEERR_USER_STORAGE_KEY, { id: 7 });
      await sendThem();
      await waitFor(() => expect(asked).toHaveBeenCalled());
      expect(asked.mock.calls).toEqual([[{ "X-Gate": "s3cret" }]]);
      expect(screen.queryByText(MOVED, { exact: false })).toBeNull();
      expect(
        screen.getByText(TEXTS.reset_seerr_config_button),
      ).toBeOnTheScreen();
    });

    // The key signs each request by itself: nothing has to be opened again.
    it("leave a session that an API key keeps open", async () => {
      lock({ seerrServerUrl: MOVED, seerrApiKey: "key" });
      storage.remove(SEERR_USER_STORAGE_KEY);
      await sendThem();
      await waitFor(() => expect(asked).toHaveBeenCalled());
      expect(
        screen.getByText(TEXTS.reset_seerr_config_button),
      ).toBeOnTheScreen();
      expect(storage.get(SEERR_USER_STORAGE_KEY)).toEqual({ id: 7 });
    });

    // A gateway's 403 erased it from the device: only a new sign-in helps.
    it("bring the sign-in back when the session was refused without them", async () => {
      storage.remove(SEERR_USER_STORAGE_KEY);
      await sendThem();
      expect(await screen.findByText(TEXTS.login_button)).toBeOnTheScreen();
    });
  });

  it("asks for no Seerr key an administrator set", async () => {
    // Their key goes to their address and no other, so it stands in there only.
    lock({
      seerrServerUrl: "https://seerr.example.com",
      seerrApiKey: "admin-key",
    });
    await renderPage("integrations");

    expect(
      screen.queryByPlaceholderText(
        en.home.settings.plugins.seerr.api_key_placeholder,
      ),
    ).toBeNull();
    expect(
      screen.getByText(
        i18n.t("home.settings.plugins.seerr.api_key_from_admin", {
          username: "",
        }),
        { exact: false },
      ),
    ).toBeTruthy();
  });

  it.each<[keyof Settings, string, string]>([
    [
      "streamyStatsServerUrl",
      "stats.example.com/",
      "https://stats.example.com",
    ],
    [
      "streamyStatsServerUrl",
      "http://down.example.com/",
      "http://down.example.com",
    ],
    ["marlinServerUrl", "marlin.example.com", "https://marlin.example.com"],
    ["marlinServerUrl", "http://down.example.com/", "http://down.example.com"],
  ])(
    "writes %s typed as %s as the address that answers, %s",
    async (key, typed, written) => {
      await renderPage("integrations");

      await typeInto(key, typed);

      await waitFor(() => expect(stored()[key]).toBe(written));
    },
  );

  it("types the addresses on the keyboard made for them", async () => {
    await renderPage("integrations");

    expect(
      ["streamyStatsServerUrl", "marlinServerUrl"].map(
        (key) => screen.getByTestId(`setting-${key}`).props.keyboardType,
      ),
    ).toEqual(["url", "url"]);
  });

  it("says at which address the server answered", async () => {
    await renderPage("integrations");

    await typeInto("streamyStatsServerUrl", "stats.example.com");

    expect(
      await screen.findByText(i18n.t("server_url.resolved", { url: STATS })),
    ).toBeTruthy();
  });

  it.each([undefined, "https://other.example.com"])(
    "forgets that answer once a reset brings back %p",
    async (served) => {
      store.set(pluginSettingsAtom, {
        streamyStatsServerUrl: { locked: false, value: served },
      } as never);
      await renderPage("integrations");
      await typeInto("streamyStatsServerUrl", "stats.example.com");
      const answer = i18n.t("server_url.resolved", { url: STATS });
      await screen.findByText(answer);

      await fireEvent.press(screen.getByTestId("settings-reset-page"));

      expect(stored().streamyStatsServerUrl).toBe(served ?? "");
      expect(screen.queryByText(answer)).toBeNull();
    },
  );

  describe("an address typed while the integration has headers", () => {
    const KEY = "streamyStatsServerUrl";
    const OLD = "https://old.example.com";
    const TEXTS = en.custom_headers;
    const HEADERS = { "X-Gate": "s3cret" };
    const field = () => screen.getByTestId(`setting-${KEY}`);
    const alert = jest.spyOn(Alert, "alert");
    const press = (text: string) =>
      act(async () =>
        alert.mock.calls
          .at(-1)?.[2]
          ?.find((button) => button.text === text)
          ?.onPress?.(),
      );
    const withHeaders = () =>
      updateIntegrationHeaderConfig(
        "streamystats",
        {
          source: "custom",
          customHeaders: [{ key: "X-Gate", value: "s3cret", enabled: true }],
        },
        OLD,
      );
    const withoutHeaders = () =>
      updateIntegrationHeaderConfig(
        "streamystats",
        { source: "none", customHeaders: [] },
        OLD,
      );

    beforeEach(() => {
      alert.mockReset().mockImplementation(() => undefined);
      storeSettings({ [KEY]: OLD });
      withHeaders();
    });
    const signedIn = store.get(userAtom);
    afterEach(() => {
      withoutHeaders();
      store.set(userAtom, signedIn);
    });

    it("is asked about before anything is sent, by its name", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "https://stats.example.com");

      expect(mockProbe).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0].slice(0, 2)).toEqual([
        TEXTS.send_title,
        i18n.t("custom_headers.send_question", {
          service: "Streamystats",
          address: STATS,
        }),
      ]);
      expect(alert.mock.calls[0][1]).toContain(STATS);
      expect(field().props.value).toBe(OLD);

      await press(TEXTS.send);
      expect(mockProbe).toHaveBeenCalledWith(STATS, HEADERS);
      expect(stored()[KEY]).toBe(STATS);
    });

    it("keeps the old one, and sends nothing, on a no", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "https://stats.example.com");
      await press(en.common.cancel);

      expect(mockProbe).not.toHaveBeenCalled();
      expect(stored()[KEY]).toBeUndefined();
      expect(field().props.value).toBe(OLD);
    });

    it("sends them over https alone when the scheme was left out", async () => {
      mockProbe.mockImplementation(async (url) => ({
        status: url.startsWith("http://") ? "ok" : "unreachable",
      }));
      await renderPage("integrations");
      await typeInto(KEY, "stats.example.com");
      expect(alert.mock.calls[0][1]).toContain(STATS);
      await press(TEXTS.send);

      const inClear = STATS.replace("https", "http");
      expect(mockProbe.mock.calls).toEqual([[STATS, HEADERS], [inClear]]);
      expect(stored()[KEY]).toBe(inClear);
      // Behind a gateway that address answers 403 without them: the page says
      // why, and how to send them.
      const address = { address: inClear };
      expect(
        screen.getByText(i18n.t("custom_headers.held_back", address)),
      ).toBeOnTheScreen();
      expect(
        screen.getByText(i18n.t("custom_headers.send_to", address)),
      ).toBeOnTheScreen();
      mockProbe.mockImplementation(async (url) => ({
        status: url.startsWith("https://") ? "ok" : "unreachable",
      }));
    });

    it("lets an address agreed to before land under a no for the next", async () => {
      const answers = new Map<string, () => void>();
      mockProbe.mockImplementation(
        (url) =>
          new Promise((resolve) =>
            answers.set(url, () => resolve({ status: "ok" })),
          ),
      );
      await renderPage("integrations");
      await typeInto(KEY, STATS);
      await press(TEXTS.send);
      await typeInto(KEY, "https://later.example.com");
      await act(async () => answers.get(STATS)?.());
      expect(stored()[KEY]).toBe(STATS);

      // And a yes given after it landed still counts.
      await press(TEXTS.send);
      await act(async () => answers.get("https://later.example.com")?.());
      expect(stored()[KEY]).toBe("https://later.example.com");
      mockProbe.mockImplementation(async (url) => ({
        status: url.startsWith("https://") ? "ok" : "unreachable",
      }));
    });

    // An address nobody typed here: another account's, or the plugin's.
    it("says which address they are held back from, and sends them once asked to", async () => {
      storeSettings({ [KEY]: `${STATS}/base` });
      // The home rows, mounted under the settings, had been refused.
      const Rows = () => {
        const { data } = useQuery({
          queryKey: ["streamystats", "rows"],
          queryFn: async () =>
            Object.keys(getIntegrationHeaders("streamystats", STATS)).length,
        });
        return <Text>{`rows with ${data}`}</Text>;
      };
      const Page = connections.IntegrationsSettingsPage;
      await render(
        <>
          <Rows />
          <Page />
        </>,
        { wrapper: QueryWrapper },
      );
      await screen.findByText("rows with 0");
      const address = { address: STATS };
      expect(
        screen.getByText(i18n.t("custom_headers.held_back", address)),
      ).toBeOnTheScreen();
      expect(getIntegrationHeaders("streamystats", STATS)).toEqual({});

      const send = i18n.t("custom_headers.send_to", address);
      await fireEvent.press(screen.getByText(send));
      expect(getIntegrationHeaders("streamystats", STATS)).toEqual(HEADERS);
      expect(screen.queryByText(send)).toBeNull();
      await screen.findByText("rows with 1");
    });

    it.each([
      ["the origin does not change", `${OLD}/base`, withHeaders],
      ["it has no header to send", "https://stats.example.com", withoutHeaders],
    ])("is not asked about when %s", async (_what, typed, configure) => {
      configure();
      await renderPage("integrations");
      await typeInto(KEY, typed);
      expect(alert).not.toHaveBeenCalled();
      expect(stored()[KEY]).toBe(typed);
    });

    it("is not asked about when it is emptied", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "");
      expect(alert).not.toHaveBeenCalled();
      expect(stored()[KEY]).toBe("");
    });

    it.each([
      [
        "another account came in",
        () => act(async () => store.set(userAtom, { Id: "user-2" } as never)),
      ],
      [
        "Streamystats was turned off",
        () =>
          fireEvent.press(screen.getByTestId("setting-streamystats-disable")),
      ],
      [
        "the page was reset",
        () => fireEvent.press(screen.getByTestId("settings-reset-page")),
      ],
      [
        "another address was typed",
        () => typeInto(KEY, "https://later.example.com"),
      ],
    ])("sends nothing on a yes that comes after %s", async (_what, change) => {
      await renderPage("integrations");
      await typeInto(KEY, "https://stats.example.com");
      const yes = alert.mock.calls[0][2]?.find(
        ({ text }) => text === TEXTS.send,
      );
      await change();
      await act(async () => yes?.onPress?.());
      expect(mockProbe).not.toHaveBeenCalled();
    });
  });

  describe("while an address is being resolved", () => {
    const KEY = "streamyStatsServerUrl";
    const OLD = "https://old.example.com";
    const field = () => screen.getByTestId(`setting-${KEY}`);
    // The probes left waiting, by the host they ask.
    const waiting = new Map<string, () => void>();
    const answer = (host: string) =>
      act(async () => {
        for (const [url, reply] of waiting) if (url.includes(host)) reply();
      });

    beforeEach(() => {
      waiting.clear();
      storeSettings({ [KEY]: OLD });
      mockProbe.mockImplementation(
        (url) =>
          new Promise((resolve) =>
            waiting.set(url, () =>
              resolve({
                status: url.startsWith("https://") ? "ok" : "unreachable",
              }),
            ),
          ),
      );
    });
    afterEach(async () => {
      // No probe may outlive its test: each holds a timer.
      await answer("");
      jest.useRealTimers();
      mockProbe.mockImplementation(async (url) => ({
        status: url.startsWith("https://") ? "ok" : "unreachable",
      }));
    });

    it("shows the address typed, and writes nothing yet", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "stats.example.com");

      expect(field().props.value).toBe("stats.example.com");
      expect(stored()[KEY]).toBeUndefined();

      await answer("stats.example.com");
      expect(field().props.value).toBe(STATS);
    });

    // The Search tab stays mounted under the settings, and its queries do not
    // name the address: asked again too early, they read the old one for good.
    const SearchTab = () => {
      const { useSettings } =
        require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
      const { settings } = useSettings();
      const { data } = useQuery({
        queryKey: ["search", "movies"],
        queryFn: async () => `asked ${settings[KEY] || "Jellyfin"}`,
      });
      return <Text>{data}</Text>;
    };
    // The clock is held: the readers are asked again a moment after the write,
    // which a slow machine could reach before act has rendered it.
    const renderOverSearch = async () => {
      jest.useFakeTimers();
      const Page = connections.IntegrationsSettingsPage;
      await render(
        <>
          <SearchTab />
          <Page />
        </>,
        { wrapper: QueryWrapper },
      );
      await screen.findByText(`asked ${OLD}`);
    };

    it("keeps the address when the page is left before the answer, and asks again with it", async () => {
      await renderOverSearch();
      await typeInto(KEY, "stats.example.com");
      await screen.rerender(<SearchTab />);

      await answer("stats.example.com");

      expect(stored()[KEY]).toBe(STATS);
      expect(await screen.findByText(`asked ${STATS}`)).toBeTruthy();
    });

    // The cross of the settings' search takes the row away before its field is left.
    it("asks again without the address when its row goes with the field emptied", async () => {
      await renderOverSearch();
      await fireEvent.changeText(field(), "");
      await screen.rerender(<SearchTab />);

      expect(stored()[KEY]).toBe("");
      expect(await screen.findByText("asked Jellyfin")).toBeTruthy();
    });

    it("leaves Streamystats off when it is turned off meanwhile", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "stats.example.com");
      await fireEvent.press(screen.getByTestId("setting-streamystats-disable"));
      expect(field().props.value).toBe("");

      await answer("stats.example.com");

      expect(stored()[KEY]).toBe("");
      expect(field().props.value).toBe("");
      expect(
        screen.queryByText(i18n.t("server_url.resolved", { url: STATS })),
      ).toBeNull();
    });

    // Pressed after the address was typed, the reset is what the user wants last.
    it.each([
      ["", ""],
      ["the server's", OLD],
    ])(
      "drops it at a reset that leaves the address as it was: %s",
      async (_what, address) => {
        store.set(pluginSettingsAtom, {
          [KEY]: { locked: false, value: address },
        } as never);
        storeSettings({
          [KEY]: address,
          marlinServerUrl: "https://m.example.com",
        });
        await renderPage("integrations");
        await typeInto(KEY, "stats.example.com");

        await fireEvent.press(screen.getByTestId("settings-reset-page"));
        expect(field().props.value).toBe(address);
        await answer("stats.example.com");

        expect(stored()).toMatchObject({ [KEY]: address, marlinServerUrl: "" });
        expect(field().props.value).toBe(address);
        expect(
          screen.queryByText(i18n.t("server_url.resolved", { url: STATS })),
        ).toBeNull();

        await typeInto(KEY, "stats.example.com");
        await answer("stats.example.com");
        expect(stored()[KEY]).toBe(STATS);
      },
    );

    it("leaves Streamystats off when it is turned off, then the page left", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "stats.example.com");
      await fireEvent.press(screen.getByTestId("setting-streamystats-disable"));
      await screen.unmount();
      await answer("stats.example.com");

      expect(stored()[KEY]).toBe("");
    });

    describe.each(["streamyStatsServerUrl", "marlinServerUrl"] as const)(
      "%s, its page left",
      (key) => {
        const SIGNED_IN = { ServerId: "server-1", Id: "user-1" };
        afterEach(() => store.set(userAtom, SIGNED_IN));
        const leaveWhileResolving = async () => {
          await act(async () => store.set(userAtom, SIGNED_IN));
          await renderPage("integrations");
          await typeInto(key, "stats.example.com");
          await screen.unmount();
        };

        // The settings are shared by the accounts: written now, the address
        // would be sent the next account's token.
        it.each([
          ["another user", { ServerId: "server-1", Id: "user-2" }],
          [
            "the same user id on another server",
            { ServerId: "server-2", Id: "user-1" },
          ],
          ["nobody", null],
        ])("is dropped with %s signed in at the answer", async (_who, user) => {
          await leaveWhileResolving();
          await act(async () => store.set(userAtom, user));
          await answer("stats.example.com");

          expect(stored()[key]).toBeUndefined();
        });

        it("is written with the same account, its profile read again", async () => {
          await leaveWhileResolving();
          await act(async () =>
            store.set(userAtom, { ...SIGNED_IN, Name: "Ada" }),
          );
          await answer("stats.example.com");

          expect(stored()[key]).toBe(STATS);
        });
      },
    );

    it("shows the address in force on a page opened again", async () => {
      await renderPage("integrations");
      await typeInto(KEY, "stats.example.com");
      await screen.unmount();
      await renderPage("integrations");
      expect(field().props.value).toBe(OLD);

      await answer("stats.example.com");
      expect(field().props.value).toBe(STATS);
    });

    it.each([
      ["first", ["first.example.com", "second.example.com"]],
      ["last", ["second.example.com", "first.example.com"]],
    ])(
      "writes the address saved on the page opened again, the older one answering %s",
      async (_when, order) => {
        await renderPage("integrations");
        await typeInto(KEY, "first.example.com");
        await screen.unmount();
        await renderPage("integrations");
        await typeInto(KEY, "second.example.com");

        for (const host of order) await answer(host);

        expect(stored()[KEY]).toBe("https://second.example.com");
        expect(field().props.value).toBe("https://second.example.com");
      },
    );
  });

  it.each<[string, () => Promise<void>, string]>([
    [
      "a Streamystats row",
      () =>
        fireEvent.press(
          screen.getByTestId("setting-streamyStatsMovieRecommendations"),
        ),
      "streamystats",
    ],
    ["the search engine", () => chooseIn("searchEngine", "Marlin"), "search"],
  ])("asks again what %s changes", async (_what, change, family) => {
    storeSettings(BOTH);
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
    });
    client.setQueryData([family, "answer"], 1);
    await render(<connections.IntegrationsSettingsPage />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => {});

    await change();
    await act(async () => {});

    expect(client.getQueryState([family, "answer"])?.isInvalidated).toBe(true);
    client.clear();
  });

  it("turns Streamystats off: no address, Jellyfin search, its rows and the watchlists tab back", async () => {
    storeSettings({
      streamyStatsServerUrl: STATS,
      searchEngine: "Streamystats",
      streamyStatsMovieRecommendations: true,
      streamyStatsSeriesRecommendations: true,
      streamyStatsPromotedWatchlists: true,
      hideWatchlistsTab: true,
    });
    await renderPage("integrations");

    await fireEvent.press(screen.getByTestId("setting-streamystats-disable"));

    expect(stored()).toMatchObject({
      streamyStatsServerUrl: "",
      searchEngine: "Jellyfin",
      streamyStatsMovieRecommendations: false,
      streamyStatsSeriesRecommendations: false,
      streamyStatsPromotedWatchlists: false,
      hideWatchlistsTab: false,
    });
  });

  it.each<[string, Record<string, unknown>, "disabled" | "still_on"]>([
    ["off, with nothing from the server", {}, "disabled"],
    [
      "off, with a search engine locked on it and no address left",
      { searchEngine: { locked: true, value: "Streamystats" } },
      "disabled",
    ],
    [
      "on, with the address the server gives without a lock",
      { streamyStatsServerUrl: { locked: false, value: STATS } },
      "still_on",
    ],
    [
      "on, with an address locked once the button is on screen",
      { streamyStatsServerUrl: { locked: true, value: STATS } },
      "still_on",
    ],
  ])("says Streamystats is %s", async (_what, plugin, said) => {
    storeSettings({
      streamyStatsServerUrl: "https://mine.example.com",
      searchEngine: "Streamystats",
    });
    const { result } = await renderHook(() => useDisableStreamystats());
    // The press of an earlier render: a lock can land meanwhile.
    const { disable } = result.current;
    await act(async () => store.set(pluginSettingsAtom, plugin as never));

    await act(async () => disable());

    const texts = en.home.settings.plugins.streamystats.toasts;
    const shown = [
      ...jest.mocked(toast.success).mock.calls,
      ...jest.mocked(toast.info).mock.calls,
    ].map(([text]) => text);
    expect(shown).toEqual([texts[said]]);
  });

  it.each<[string, boolean]>([
    ["without an address", false],
    ["with the address an administrator set", true],
  ])("cannot turn Streamystats off %s", async (_what, locked) => {
    if (locked) lock({ streamyStatsServerUrl: STATS });
    await renderPage("integrations");

    await fireEvent.press(screen.getByTestId("setting-streamystats-disable"));

    expect(stored().searchEngine).toBeUndefined();
  });

  it.each([
    ["streamystats-docs", "https://github.com/fredrikburmester/streamystats"],
    ["marlin-docs", "https://github.com/fredrikburmester/marlin-search"],
  ])("opens %s at %s", async (row, url) => {
    const { Linking } = require("react-native");
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await renderPage("integrations");

    await fireEvent.press(screen.getByTestId(`setting-${row}`));

    expect(open).toHaveBeenCalledWith(url);
    open.mockRestore();
  });

  it.each<[string, () => Promise<unknown>, () => void]>([
    [
      "the plugin answers",
      async () => ({}),
      () =>
        expect(jest.mocked(toast.success)).toHaveBeenCalledWith(
          en.home.settings.plugins.streamystats.toasts.refreshed,
        ),
    ],
    [
      "the plugin fails",
      async () => {
        throw new Error("HTTP 503");
      },
      () =>
        expect(jest.mocked(toast.error)).toHaveBeenCalledWith(
          en.home.settings.plugins.streamystats.toasts.refresh_failed,
        ),
    ],
  ])(
    "refreshes the plugin's settings; when %s it says so",
    async (_what, answer, check) => {
      const real = store.get(apiAtom);
      store.set(
        apiAtom,
        Object.assign(Object.create(real as object), {
          getStreamyfinPluginSettings: answer,
        }),
      );
      await renderPage("integrations");

      await fireEvent.press(
        screen.getByTestId("setting-refresh-plugin-settings"),
      );
      await act(async () => {});

      check();
      store.set(apiAtom, real);
    },
  );
});

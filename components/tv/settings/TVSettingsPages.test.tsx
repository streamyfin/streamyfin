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
import { initReactI18next } from "react-i18next";
import { Alert } from "react-native";
import { toast } from "sonner-native";
import "@/augmentations/number";
import { UNANSWERED_READ_RETRY_MS } from "@/constants/Query";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { settingsOnDisk } from "@/test-utils/storedSettings";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { tvConfirmAtom } from "@/utils/atoms/tvConfirm";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import {
  bumpCustomHeadersVersion,
  type CustomHeader,
  getIntegrationHeaderConfig,
  HEADER_PRESETS,
  presetRows,
} from "@/utils/customHeaders";
import { storeLogEntry } from "@/utils/logStorage";
import { storage } from "@/utils/mmkv";
import {
  type LayoutRow,
  pagesFor,
  settingRowKey,
} from "@/utils/settings/layout";
import { SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { SettingKey } from "@/utils/settings/types";
import { store as appStore } from "@/utils/store";
import { getVersionInfo } from "@/utils/version";

/**
 * The pages of the TV's settings, each through its route: Expo Router would
 * turn a spec under `app/` into a route. The rows themselves are covered by
 * TVSettings.test.tsx.
 */

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/hooks/useTVEventHandler",
  () => jest.requireActual("@/test-utils/tvRemote").tvEventHandlerModule,
);
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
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
jest.mock("@/providers/JellyfinProvider", () => ({
  ...require("@/utils/atoms/api"),
  cacheVersionAtom: jest.requireActual("jotai").atom(0),
  useJellyfin: () => ({}),
}));
let mockSyncPlay = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay }),
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useIsFocused: () => true,
}));

const mockUserViews = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getUserViewApi: () => ({ getUserViews: mockUserViews }),
}));
jest.mock("expo-file-system", () => ({
  ...jest.requireActual("expo-file-system"),
  Paths: { totalDiskSpace: 64e9, availableDiskSpace: 40e9 },
}));
const mockSaveHeaders = jest.fn();
let mockServerHeaders: CustomHeader[] = [];
jest.mock("@/utils/secureCredentials", () => ({
  ...jest.requireActual("@/utils/secureCredentials"),
  getServerCustomHeaders: () => mockServerHeaders,
  updateServerCustomHeaders: (url: string, headers: CustomHeader[]) =>
    mockSaveHeaders(url, headers),
}));
// The network an address is resolved over: only https answers.
jest.mock("@/utils/serverUrl/probes/reachability", () => ({
  reachabilityProbe: async (url: string) => ({
    status: url.startsWith("https://") ? "ok" : "unreachable",
  }),
}));
const mockClearAll = jest.fn();
jest.mock("@/utils/clearAllCache", () => ({
  clearAllCache: () => mockClearAll(),
}));
// What Auto last measured from the server, and a measure that stays under way.
const mockDetection = { current: {} as { bitrate?: number; failure?: string } };
const mockDetect = jest.fn(() => new Promise<void>(() => {}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: () => mockDetect(),
  ensureNetworkKnown: async () => {},
  lastDetection: () => mockDetection.current,
  onDetectionChanged: () => () => {},
}));

const SETTING_KEYS = Object.keys(SETTINGS_REGISTRY) as SettingKey[];

stubReactNative({ OS: "ios", isTV: true });
const {
  defaultValues,
  pluginSettingsAccountAtom,
  pluginSettingsAtom,
  settingsAtom,
} =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { TVSettingsPage } =
  require("./TVSettingsPage") as typeof import("./TVSettingsPage");
const { TVRow } = require("./rows/TVRow") as typeof import("./rows/TVRow");

const store = getDefaultStore();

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
  stubReactNative({ OS: "ios", isTV: true });
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  // What a test locks was given to the account signed in.
  store.set(pluginSettingsAccountAtom, ":user-1");
});
let consoleError: jest.SpyInstance | undefined;
/** For a test that expects an error to be logged. */
const muteConsoleError = () => {
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
};
afterEach(() => {
  consoleError?.mockRestore();
  consoleError = undefined;
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const stored = () => settingsOnDisk({ Id: "user-1" });
/** The rows of the layout: the reset under them is TVSettingsReset.test.tsx's. */
const rows = () =>
  screen
    .queryAllByTestId(/^setting-row-(?!reset-page$)/)
    .map((node) => node.props.testID.replace("setting-row-", ""));
const row = (id: LayoutRow) => within(screen.getByTestId(`setting-row-${id}`));
const control = (id: LayoutRow) => screen.getByTestId(`setting-${id}`);
const press = (id: LayoutRow) => fireEvent.press(control(id));
const focus = (id: LayoutRow) => fireEvent(control(id), "focus");
const panel = () => within(screen.getByTestId("tv-settings-panel"));
const preferred = () =>
  screen.container
    .queryAll(
      (node) =>
        typeof node.type === "string" &&
        node.props.hasTVPreferredFocus === true,
    )
    .map((node) => node.props.testID);

describe("a page with rows that have no setting", () => {
  const Version = ({ preferred }: { preferred?: boolean }) => (
    <TVRow
      rowTestID='setting-row-app-version'
      testID='setting-app-version'
      title='Version'
      panel={{ title: "Version" }}
      preferred={preferred}
      onPress={() => {}}
    />
  );
  const Nothing = () => null;

  it("draws the piece it is handed, with the focus when it comes first", async () => {
    await render(
      <TVSettingsPage page='about' pieces={{ "app-version": Version }} />,
    );
    expect(rows()).toEqual(["app-version"]);
    expect(preferred()).toEqual(["setting-app-version"]);
  });

  it("refuses to lose a row it was not given", async () => {
    muteConsoleError();
    await expect(async () =>
      render(<TVSettingsPage page='about' pieces={{}} />),
    ).rejects.toThrow('"app-version"');
  });

  it("names a group by its proper name", async () => {
    await render(
      <TVSettingsPage
        page='integrations'
        pieces={{
          "seerr-headers": Nothing,
          "streamystats-disable": Nothing,
          "streamystats-headers": Nothing,
          "marlin-headers": Nothing,
          "refresh-plugin-settings": Nothing,
        }}
      />,
    );
    for (const name of ["Seerr", "Streamystats", "KefinTweaks", "Wikidata"]) {
      expect(screen.getByText(name)).toBeOnTheScreen();
    }
  });
});

describe("segment skip", () => {
  it("shows its five rows", async () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/segment-skip").default;
    await render(<Screen />);
    expect(rows()).toEqual([
      "skipIntro",
      "skipOutro",
      "skipRecap",
      "skipCommercial",
      "skipPreview",
    ]);
    expect(row("skipIntro").getByText("Ask to skip")).toBeOnTheScreen();
  });
});

describe("home", () => {
  it("shows its rows and turns one over", async () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/home").default;
    await render(<Screen />);
    expect(rows()).toEqual([
      "showHeroCarousel",
      "mergeNextUpAndContinueWatching",
      "useEpisodeImagesForNextUp",
      "showUpcomingOnHome",
      "showHomeBackdrop",
    ]);
    await focus("showHomeBackdrop");
    expect(panel().getByText("Settings › Home")).toBeOnTheScreen();
    const before = store.get(settingsAtom)?.showHomeBackdrop;
    await press("showHomeBackdrop");
    expect(stored().showHomeBackdrop).toBe(!before);
  });
});

describe("playback", () => {
  const open = () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/playback").default;
    return render(<Screen />);
  };

  it("gives the TV what plays next, and what it asks before stopping", async () => {
    await open();
    expect(rows()).toEqual([
      "autoPlayNextEpisode",
      "stillWatchingPreset",
      "showResumeDialog",
      "confirmBeforeStoppingPlayback",
    ]);
  });

  it("keeps what plays next closed with the classic player, and says why", async () => {
    await open();
    for (const key of ["autoPlayNextEpisode", "stillWatchingPreset"] as const) {
      await focus(key);
      expect(
        panel().getByText(
          en.home.settings.disabled_reasons.needs_native_player,
        ),
      ).toBeOnTheScreen();
      await press(key);
    }
    expect(stored()).toEqual({});
  });

  it("shows SyncPlay on a server that has it", async () => {
    mockSyncPlay = true;
    await open();
    expect(rows()).toContain("syncPlayIgnoreWait");
    expect(screen.getByText(en.syncplay.title)).toBeOnTheScreen();
  });
});

describe("quality", () => {
  const open = () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/quality").default;
    return render(<Screen />);
  };
  beforeEach(() => {
    mockDetection.current = { bitrate: 42_300_000 };
    mockDetect.mockClear();
  });

  it("shows the default quality, what sets Auto, and its last measure", async () => {
    await open();
    expect(rows()).toEqual([
      "defaultBitrate",
      "neverTranscodeAtMax",
      "autoBitrateRatio",
      "autoBitrateTtlMinutes",
      "autoBitrateInNetworkMin",
      "autoBitrateAdapt",
      "last-measure",
      "measure-now",
    ]);
    expect(row("defaultBitrate").getByText("Auto")).toBeOnTheScreen();
    expect(row("last-measure").getByText("42.3 Mb/s")).toBeOnTheScreen();
    expect(preferred()).toEqual(["setting-defaultBitrate"]);
  });

  it("measures once, and says so while it does", async () => {
    await open();
    await press("measure-now");
    expect(
      row("measure-now").getByText(en.home.settings.quality.measuring),
    ).toBeOnTheScreen();
    await press("measure-now");
    expect(mockDetect).toHaveBeenCalledTimes(1);
    expect(control("measure-now").props.focusable).not.toBe(false);
  });
});

describe("interface", () => {
  let client: QueryClient;
  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY, retryDelay: 0 },
      },
    });
  });
  afterEach(() => {
    client.clear();
    jest.useRealTimers();
  });
  const open = () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/interface").default;
    return render(
      <QueryClientProvider client={client}>
        <Screen />
      </QueryClientProvider>,
    );
  };
  const { tvSettingChoiceAtom } =
    require("@/utils/atoms/tvSettingChoice") as typeof import("@/utils/atoms/tvSettingChoice");

  it("opens the user's libraries once the server gave them", async () => {
    let answer = (_reply: unknown) => {};
    mockUserViews.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await open();
    expect(rows()).toEqual([
      "preferedLanguage",
      "hiddenLibraries",
      "hideWatchlistsTab",
      "tvTypographyScale",
      "showSeriesPosterOnEpisode",
      "tvThemeMusicEnabled",
    ]);
    expect(row("preferedLanguage").getByText("System")).toBeOnTheScreen();

    await focus("hiddenLibraries");
    expect(panel().getByText(en.home.settings.tv.waiting)).toBeOnTheScreen();
    await press("hiddenLibraries");
    expect(appRouter.push).not.toHaveBeenCalled();

    await act(async () =>
      answer({ data: { Items: [{ Id: "lib-movies", Name: "Movies" }] } }),
    );
    await waitFor(() =>
      expect(panel().queryByText(en.home.settings.tv.waiting)).toBeNull(),
    );
    await press("hiddenLibraries");
    expect(appRouter.push).toHaveBeenCalledTimes(1);
    expect(store.get(tvSettingChoiceAtom)?.sources?.libraries).toEqual([
      { value: "lib-movies", label: "Movies" },
    ]);
    store.set(tvSettingChoiceAtom, null);
  });

  it("keeps the libraries closed once the server failed to answer, until it does", async () => {
    jest.useFakeTimers();
    mockUserViews.mockRejectedValue(new Error("unreachable"));
    await open();
    // Past the last retry: before it, the read only looks slow.
    await waitFor(() =>
      expect(client.getQueryState(["user-views", "user-1"])?.status).toBe(
        "error",
      ),
    );

    await focus("hiddenLibraries");
    expect(panel().getByText(en.home.settings.tv.waiting)).toBeOnTheScreen();
    expect(control("hiddenLibraries").props.focusable).not.toBe(false);
    await press("hiddenLibraries");
    expect(appRouter.push).not.toHaveBeenCalled();

    mockUserViews.mockResolvedValue({
      data: { Items: [{ Id: "lib-movies", Name: "Movies" }] },
    });
    await act(() => jest.advanceTimersByTimeAsync(UNANSWERED_READ_RETRY_MS));
    expect(panel().queryByText(en.home.settings.tv.waiting)).toBeNull();
    await press("hiddenLibraries");
    expect(store.get(tvSettingChoiceAtom)?.sources?.libraries).toEqual([
      { value: "lib-movies", label: "Movies" },
    ]);
    store.set(tvSettingChoiceAtom, null);

    // Answered: the server is left alone.
    mockUserViews.mockClear();
    await act(() => jest.advanceTimersByTimeAsync(UNANSWERED_READ_RETRY_MS));
    expect(mockUserViews).not.toHaveBeenCalled();
  });

  it("keeps the row closed when the server has no library for the user, and says so", async () => {
    mockUserViews.mockResolvedValue({ data: { Items: [] } });
    await open();
    await focus("hiddenLibraries");
    expect(
      await panel().findByText(en.library.no_libraries_found),
    ).toBeOnTheScreen();
    expect(panel().queryByText(en.home.settings.tv.waiting)).toBeNull();
    expect(control("hiddenLibraries").props.focusable).not.toBe(false);
    await press("hiddenLibraries");
    expect(appRouter.push).not.toHaveBeenCalled();
  });
});

describe("video player", () => {
  const open = () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/video-player").default;
    return render(<Screen />);
  };
  const BUFFER = [
    "mpvCacheEnabled",
    "mpvCacheSeconds",
    "mpvDemuxerMaxBytes",
    "mpvDemuxerMaxBackBytes",
  ];

  it("greys the native player before tvOS 26, and says why", async () => {
    await open();
    expect(rows()).toEqual(["nativeVideoPlayerTV", ...BUFFER]);
    await focus("nativeVideoPlayerTV");
    expect(
      panel().getByText(en.home.settings.disabled_reasons.needs_tvos_26),
    ).toBeOnTheScreen();
    await press("nativeVideoPlayerTV");
    expect(stored()).toEqual({});
  });

  it("gives MPV its buffer and video output on Android TV", async () => {
    stubReactNative({ OS: "android", isTV: true });
    store.set(settingsAtom, { ...defaultValues, videoPlayer: 0 });
    await open();
    expect(rows()).toEqual([
      "videoPlayer",
      "nativeVideoPlayerAndroidTV",
      ...BUFFER,
      "mpvVoDriver",
    ]);
    await focus("videoPlayer");
    expect(
      panel().getByText(en.home.settings.video_player.mpv_note),
    ).toBeOnTheScreen();
  });
});

describe("logs and diagnostics", () => {
  const openPage = () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/logs").default;
    return render(<Screen />);
  };
  const openViewer = () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/logs-viewer").default;
    return render(<Screen />);
  };

  it("turns crash reports off, and opens the logs", async () => {
    await openPage();
    expect(rows()).toEqual(["sentryEnabled", "logs"]);
    await press("sentryEnabled");
    expect(stored().sentryEnabled).toBe(false);
    await press("logs");
    expect(appRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(tv-settings)/logs-viewer",
    );
  });

  it("lists the logs from the last one, and says all of one on the left", async () => {
    storeLogEntry("INFO", "Signed in");
    storeLogEntry("INFO", "Playback failed", { code: "E_DECODER" });
    await openViewer();

    const entries = screen.getAllByTestId(/^log-/);
    expect(within(entries[0]).getByText("Playback failed")).toBeOnTheScreen();
    expect(within(entries[1]).getByText("Signed in")).toBeOnTheScreen();
    expect(preferred()).toEqual([entries[0].props.testID]);
    expect(screen.queryByText(/E_DECODER/)).toBeNull();

    await fireEvent(entries[0], "focus");
    expect(panel().getByText(/E_DECODER/)).toBeOnTheScreen();
  });

  it("cuts what a log holds to what the panel can show", async () => {
    storeLogEntry("INFO", "Long one", { text: "x".repeat(5000) });
    await openViewer();
    await fireEvent(screen.getAllByTestId(/^log-/)[0], "focus");
    const shown = panel().getByText(/xxx/).props.children as string;
    expect(shown.length).toBeLessThan(1000);
    expect(shown.endsWith("…")).toBe(true);
  });

  it("says when there is none", async () => {
    await openViewer();
    expect(
      screen.getByText(en.home.settings.logs.no_logs_available),
    ).toBeOnTheScreen();
    expect(preferred()).toEqual(["setting-no-logs"]);
  });
});

describe("about", () => {
  it("gives the version alone: a TV has no intro", async () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/about").default;
    await render(<Screen />);
    expect(rows()).toEqual(["app-version"]);
    expect(
      row("app-version").getByText(getVersionInfo().display),
    ).toBeOnTheScreen();
  });
});

describe("storage and cache", () => {
  const { cacheVersionAtom } =
    require("@/providers/JellyfinProvider") as typeof import("@/providers/JellyfinProvider");
  const { Paths: disk } = require("expo-file-system") as {
    Paths: { availableDiskSpace: number };
  };
  const open = () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/storage").default;
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <Screen />
      </QueryClientProvider>,
    );
  };
  const alert = jest.spyOn(Alert, "alert");
  beforeEach(() => {
    alert.mockReset();
    mockClearAll.mockReset();
    store.set(cacheVersionAtom, 0);
    store.set(tvConfirmAtom, null);
    disk.availableDiskSpace = 40e9;
  });
  /** The yes of the page the last press opened. */
  const confirm = () => act(async () => store.get(tvConfirmAtom)?.onConfirm());

  it("says what the TV's storage has left", async () => {
    await open();
    expect(rows()).toEqual(["storage-usage", "clear-cache"]);
    expect(
      row("storage-usage").getByText("24 GB of 64 GB used"),
    ).toBeOnTheScreen();
  });

  it("clears the cache once the user confirmed", async () => {
    await open();
    await press("clear-cache");
    expect(mockClearAll).not.toHaveBeenCalled();
    await confirm();
    expect(mockClearAll).toHaveBeenCalledTimes(1);
    expect(store.get(cacheVersionAtom)).toBe(1);
  });

  it("says what is left once the cache is cleared, on the same row", async () => {
    mockClearAll.mockImplementation(async () => {
      disk.availableDiskSpace = 50e9;
    });
    await open();
    const before = screen.getByTestId("setting-row-storage-usage");
    await press("clear-cache");
    await confirm();
    expect(
      row("storage-usage").getByText("14 GB of 64 GB used"),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("setting-row-storage-usage")).toBe(before);
  });

  it("says so when the cache could not be cleared", async () => {
    muteConsoleError();
    // Some of it was cleared before the failure.
    mockClearAll.mockImplementation(async () => {
      disk.availableDiskSpace = 50e9;
      throw new Error("disk");
    });
    await open();
    await press("clear-cache");
    await confirm();
    expect(alert).toHaveBeenLastCalledWith(
      en.home.settings.toasts.error_deleting_files,
      en.home.settings.storage.clear_all_cache_error_desc,
    );
    expect(
      row("storage-usage").getByText("14 GB of 64 GB used"),
    ).toBeOnTheScreen();
    expect(store.get(cacheVersionAtom)).toBe(1);
  });
});

/** Types in a row's field, and closes its keyboard. */
const type = async (id: string, text: string) => {
  await fireEvent.press(screen.getByTestId(`setting-${id}`));
  const field = screen.getByTestId(`setting-${id}-field`);
  await fireEvent.changeText(field, text);
  await fireEvent(field, "endEditing");
};
/** Picks an option of the modal the last press opened. */
const pick = (label: string) => {
  const modal = appStore.get(tvOptionModalAtom);
  const option = modal?.options.find((each) => each.label === label);
  return act(async () => modal?.onSelect(option?.value));
};

describe("network", () => {
  const SERVER = "https://jellyfin.example.com";
  const open = () => {
    const Screen = require("@/app/(auth)/(tabs)/(tv-settings)/network").default;
    return render(<Screen />);
  };
  beforeEach(() => {
    mockSaveHeaders.mockReset();
    mockServerHeaders = [];
    storage.set("serverUrl", SERVER);
  });

  it("says where the server is, and that it sends no header", async () => {
    await open();
    expect(rows()).toEqual([
      "remote-url",
      "active-url",
      "jellyfin-no-headers",
      "jellyfin-add-preset",
      "jellyfin-add-header",
    ]);
    expect(preferred()).toEqual(["setting-remote-url"]);
    expect(
      within(screen.getByTestId("setting-row-active-url")).getByText(SERVER),
    ).toBeOnTheScreen();
  });

  it("adds a header, typed in two rows, its value never shown", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("setting-jellyfin-add-header"));
    await type("jellyfin-header-0-name", "X-Auth");
    await type("jellyfin-header-0-value", "s3cret");

    expect(mockSaveHeaders).toHaveBeenLastCalledWith(SERVER, [
      expect.objectContaining({
        key: "X-Auth",
        value: "s3cret",
        enabled: true,
      }),
    ]);
    expect(screen.queryByText("s3cret")).toBeNull();
    expect(
      within(
        screen.getByTestId("setting-row-jellyfin-header-0-value"),
      ).getByText("••••••••"),
    ).toBeOnTheScreen();
  });

  // The row grows under its own focus: it must stay the same view, and no other
  // may be asked to take the focus.
  it("says on the row which character cannot be sent, and keeps the focus there", async () => {
    mockServerHeaders = [{ key: "X-Auth", value: "abc", enabled: true }];
    const says = en.custom_headers.refused_character.replace(
      "{{character}}",
      "é",
    );
    await open();
    const VALUE = "setting-row-jellyfin-header-0-value";
    const before = screen.getByTestId(VALUE);
    expect(within(before).queryByText(says)).toBeNull();
    mockRequestTVFocus.mockClear();

    await type("jellyfin-header-0-value", "clé");

    expect(screen.getByTestId(VALUE)).toBe(before);
    expect(within(before).getByText(says)).toBeOnTheScreen();
    // In what is read first: hints can be turned off.
    const { accessibilityLabel, accessibilityHint } = control(
      "jellyfin-header-0-value" as LayoutRow,
    ).props;
    expect(accessibilityLabel).toContain(says);
    expect(accessibilityHint ?? "").not.toContain(says);
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(mockRequestTVFocus.mock.lastCall?.[0].props.testID).toBe(
      "setting-jellyfin-header-0-value",
    );

    await type("jellyfin-header-0-value", "cle");
    expect(within(screen.getByTestId(VALUE)).queryByText(says)).toBeNull();
  });

  it("points at a header saved before the rule, in its name as in its value", async () => {
    mockServerHeaders = [{ key: "X-Clé", value: "10 €", enabled: true }];
    await open();
    for (const [part, character] of [
      ["name", "é"],
      ["value", "€"],
    ]) {
      expect(
        within(
          screen.getByTestId(`setting-row-jellyfin-header-0-${part}`),
        ).getByText(
          en.custom_headers.refused_character.replace(
            "{{character}}",
            character,
          ),
        ),
      ).toBeOnTheScreen();
    }
  });

  it("turns a header off, removes one, and clears them all", async () => {
    mockServerHeaders = [
      { key: "X-One", value: "1", enabled: true },
      { key: "X-Two", value: "2", enabled: true },
    ];
    await open();
    await fireEvent.press(screen.getByTestId("setting-jellyfin-header-0"));
    expect(mockSaveHeaders.mock.lastCall?.[1][0].enabled).toBe(false);

    await fireEvent.press(
      screen.getByTestId("setting-jellyfin-header-0-remove"),
    );
    expect(mockSaveHeaders.mock.lastCall?.[1]).toEqual([
      { key: "X-Two", value: "2", enabled: true },
    ]);

    await fireEvent.press(screen.getByTestId("setting-jellyfin-clear-headers"));
    expect(mockSaveHeaders.mock.lastCall?.[1]).toEqual([]);
  });

  // The row that had the focus goes. Left alone, the focus landed on a dimmed
  // row far up the page.
  it("keeps the focus in the headers when one goes", async () => {
    mockServerHeaders = ["X-One", "X-Two", "X-Three"].map((key) => ({
      key,
      value: "1",
      enabled: true,
    }));
    await open();
    const focused = async (pressed: string) => {
      mockRequestTVFocus.mockClear();
      await fireEvent.press(screen.getByTestId(`setting-jellyfin-${pressed}`));
      await waitFor(() => expect(mockRequestTVFocus).toHaveBeenCalledTimes(1));
      const { testID } = mockRequestTVFocus.mock.calls[0][0].props;
      return within(screen.getByTestId(testID));
    };

    // The next header, in the same row: one that moved up as the rows above it
    // went ended off the screen. Then the one before when the last goes.
    const row = screen.getByTestId("setting-row-jellyfin-header-1");
    (await focused("header-1-remove")).getByText("X-Three");
    expect(screen.getByTestId("setting-row-jellyfin-header-1")).toBe(row);
    (await focused("header-1-remove")).getByText("X-One");
    const addPreset = en.custom_headers.add_preset;
    (await focused("header-0-remove")).getByText(addPreset);

    await fireEvent.press(screen.getByTestId("setting-jellyfin-add-header"));
    (await focused("clear-headers")).getByText(addPreset);
  });

  it("adds the headers of a preset", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("setting-jellyfin-add-preset"));
    const preset = HEADER_PRESETS[0];
    await pick(preset.label);
    expect(mockSaveHeaders).toHaveBeenLastCalledWith(
      SERVER,
      presetRows(preset).map((row) => expect.objectContaining(row)),
    );
  });
});

describe("integrations", () => {
  const STATS = "https://stats.example.com";
  const open = async () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/integrations").default;
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <Screen />
      </QueryClientProvider>,
    );
  };
  const storeSettings = (update: Partial<Settings>) =>
    store.set(settingsAtom, { ...defaultValues, ...update });
  const lock = (values: Partial<Settings>) =>
    store.set(
      pluginSettingsAtom,
      Object.fromEntries(
        Object.entries(values).map(([key, value]) => [
          key,
          { locked: true, value },
        ]),
      ) as never,
    );
  const inRow = (id: string) => within(screen.getByTestId(`setting-row-${id}`));

  it("shows its rows, Seerr's sign-in left out for now", async () => {
    await open();
    expect(rows()).toEqual([
      "seerr-headers",
      "streamyStatsServerUrl",
      "streamyStatsMovieRecommendations",
      "streamyStatsSeriesRecommendations",
      "streamyStatsPromotedWatchlists",
      "streamystats-disable",
      "streamystats-headers",
      "marlinServerUrl",
      "searchEngine",
      "marlin-headers",
      "useKefinTweaks",
      "wikidataAwardsEnabled",
      "refresh-plugin-settings",
    ]);
    expect(preferred()).toEqual(["setting-seerr-headers"]);
  });

  it.each<["streamyStatsServerUrl" | "marlinServerUrl", string, string]>([
    ["streamyStatsServerUrl", "stats.example.com/", STATS],
    ["marlinServerUrl", "marlin.example.com", "https://marlin.example.com"],
    ["marlinServerUrl", "http://down.example.com/", "http://down.example.com"],
  ])("writes %s typed as %s as %s", async (key, typed, written) => {
    await open();
    await type(key, typed);
    await waitFor(() => expect(stored()[key]).toBe(written));
  });

  it("types an address on the keyboard made for it", async () => {
    await open();
    await press("marlinServerUrl");
    expect(
      screen.getByTestId("setting-marlinServerUrl-field").props.keyboardType,
    ).toBe("url");
  });

  it("says on the left what the server answered", async () => {
    await open();
    await focus("streamyStatsServerUrl");
    await type("streamyStatsServerUrl", "http://down.example.com");
    expect(
      await panel().findByText(en.server_url.unreachable),
    ).toBeOnTheScreen();
    await type("streamyStatsServerUrl", "stats.example.com");
    expect(await panel().findByText(`→ ${STATS}`)).toBeOnTheScreen();
  });

  // The pick is the device's: another account can have its own address.
  it("reads as Jellyfin with the address of the engine emptied, and keeps the pick", async () => {
    storeSettings({ marlinServerUrl: STATS, searchEngine: "Marlin" });
    await open();
    await type("marlinServerUrl", "");
    expect(stored()).toMatchObject({
      marlinServerUrl: "",
      searchEngine: "Marlin",
    });
    expect(inRow("searchEngine").getByText("Jellyfin")).toBeOnTheScreen();
  });

  it("turns Streamystats off at once", async () => {
    storeSettings({
      streamyStatsServerUrl: STATS,
      searchEngine: "Streamystats",
      streamyStatsMovieRecommendations: true,
      hideWatchlistsTab: true,
    });
    await open();
    await press("streamystats-disable");
    expect(stored()).toMatchObject({
      streamyStatsServerUrl: "",
      searchEngine: "Jellyfin",
      streamyStatsMovieRecommendations: false,
      hideWatchlistsTab: false,
    });
  });

  it.each([
    [
      "without an address",
      false,
      en.home.settings.disabled_reasons.no_streamystats_url,
    ],
    [
      "with the address an administrator set",
      true,
      en.home.settings.disabled_by_admin,
    ],
  ])(
    "cannot turn Streamystats off %s, and says why",
    async (_what, locked, reason) => {
      if (locked) lock({ streamyStatsServerUrl: STATS });
      await open();
      await focus("streamystats-disable");
      expect(panel().getByText(reason)).toBeOnTheScreen();
      await press("streamystats-disable");
      expect(stored().searchEngine).toBeUndefined();
    },
  );

  it("opens no keyboard on an address an administrator set, and keeps it in sight", async () => {
    lock({ marlinServerUrl: STATS });
    await open();
    await press("marlinServerUrl");
    expect(screen.queryByTestId("setting-marlinServerUrl-field")).toBeNull();
    expect(row("marlinServerUrl").getByText(STATS)).toBeOnTheScreen();
  });

  it("says whether the plugin's settings could be read again", async () => {
    await open();
    await press("refresh-plugin-settings");
    await waitFor(() =>
      expect(jest.mocked(toast.error)).toHaveBeenCalledWith(
        en.home.settings.plugins.streamystats.toasts.refresh_failed,
      ),
    );
  });

  const jellyfinHeader = (key: string, value: string): CustomHeader => ({
    key,
    value,
    enabled: true,
  });
  const notSent = (name: string) =>
    en.custom_headers.not_sent.replace("{{name}}", name);
  describe.each(["seerr", "streamystats", "marlin"] as const)(
    "the headers of %s",
    (integration) => {
      const id = `${integration}-headers` as const;
      const config = () => getIntegrationHeaderConfig(integration);

      it("are none, the Jellyfin ones, or its own", async () => {
        await open();
        expect(inRow(id).getByText("None")).toBeOnTheScreen();
        await focus(id);
        expect(
          panel().getByText(en.custom_headers.integration_none),
        ).toBeOnTheScreen();

        await press(id);
        await pick("Jellyfin");
        expect(config().source).toBe("jellyfin");
        expect(
          panel().getByText(en.custom_headers.using_jellyfin_headers),
        ).toBeOnTheScreen();
        expect(
          screen.queryByTestId(`setting-${integration}-add-header`),
        ).toBeNull();
      });

      it.each<[string, CustomHeader[], string[]]>([
        [
          "names the Jellyfin header that is not sent",
          [jellyfinHeader("X-Probe", "clé")],
          [notSent("X-Probe")],
        ],
        [
          "names each one that is not sent, next to one that is",
          [
            jellyfinHeader("X-Probe", "clé"),
            jellyfinHeader("X-Plain", "abc"),
            jellyfinHeader("X-Two", "é"),
          ],
          [notSent("X-Probe"), notSent("X-Two")],
        ],
        [
          "says there is none to reuse",
          [],
          [en.custom_headers.no_jellyfin_headers],
        ],
        ["says nothing more", [jellyfinHeader("X-Plain", "abc")], []],
      ])("%s", async (_what, headers, notices) => {
        mockServerHeaders = headers;
        storage.set("serverUrl", "https://jellyfin.example.com");
        bumpCustomHeadersVersion();
        await open();
        const before = rows();
        await focus(id);
        await press(id);
        await pick("Jellyfin");

        // In the panel: no row is added, so the focus keeps its way.
        expect(rows()).toEqual(before);
        const said = [
          en.custom_headers.no_jellyfin_headers,
          ...headers.map(({ key }) => notSent(key)),
        ].filter((text) => panel().queryByText(text, { exact: false }));
        expect(said).toEqual(notices);
        expect(screen.queryByText(/clé/)).toBeNull();
      });

      it("are typed in rows once its own, and kept when the source changes", async () => {
        await open();
        await press(id);
        await pick("Custom");
        await fireEvent.press(
          screen.getByTestId(`setting-${integration}-add-header`),
        );
        await type(`${integration}-header-0-name`, "X-Auth");
        await type(`${integration}-header-0-value`, "s3cret");
        const headers = [{ key: "X-Auth", value: "s3cret", enabled: true }];
        expect(config()).toMatchObject({
          source: "custom",
          customHeaders: headers,
        });

        await press(id);
        await pick("None");
        expect(config()).toMatchObject({
          source: "none",
          customHeaders: headers,
        });
      });
    },
  );
});

// A row that looks free under a lock does nothing when pressed: the settings
// drop the write.
describe.each([
  ["Apple TV", "ios", "tvos"],
  ["Android TV", "android", "androidtv"],
] as const)("under an administrator's locks, on %s", (_tv, OS, family) => {
  it.each(pagesFor(family).map((page) => page.id))(
    "the %s page shows the lock of every setting that can have one",
    async (page) => {
      stubReactNative({ OS, isTV: true });
      mockSyncPlay = true;
      mockUserViews.mockResolvedValue({ data: { Items: [] } });
      store.set(
        pluginSettingsAtom,
        Object.fromEntries(
          SETTING_KEYS.map((key) => [
            key,
            { locked: true, value: defaultValues[key] },
          ]),
        ) as never,
      );
      const Screen = require(
        `@/app/(auth)/(tabs)/(tv-settings)/${page}`,
      ).default;
      await render(<Screen />, { wrapper: QueryWrapper });

      const shown = rows() as LayoutRow[];
      expect(shown.length).toBeGreaterThan(0);
      const looksFree = shown.filter((id) => {
        const key = settingRowKey(id);
        return (
          key !== null &&
          SETTINGS_REGISTRY[key].lockable === true &&
          control(id).props.accessibilityHint !==
            en.home.settings.disabled_by_admin
        );
      });
      expect(looksFree).toEqual([]);
    },
  );
});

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
import "@/augmentations/number";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storeLogEntry } from "@/utils/logStorage";
import { storage } from "@/utils/mmkv";
import type { LayoutRow } from "@/utils/settings/layout";
import { SETTINGS_KEY } from "@/utils/storedSettings";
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
}));
let mockSyncPlay = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay }),
}));
jest.mock(
  "expo-router",
  () => jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
);

const mockUserViews = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  ...jest.requireActual("@jellyfin/sdk/lib/utils/api"),
  getUserViewApi: () => ({ getUserViews: mockUserViews }),
}));
jest.mock("expo-file-system", () => ({
  ...jest.requireActual("expo-file-system"),
  Paths: { totalDiskSpace: 64e9, availableDiskSpace: 40e9 },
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

stubReactNative({ OS: "ios", isTV: true });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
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
});
afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const rows = () =>
  screen
    .queryAllByTestId(/^setting-row-/)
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
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(async () =>
      render(<TVSettingsPage page='about' pieces={{}} />),
    ).rejects.toThrow('"app-version"');
  });

  it("names a group by its proper name", async () => {
    await render(
      <TVSettingsPage
        page='integrations'
        pieces={{
          "streamystats-disable": Nothing,
          "streamystats-headers": Nothing,
          "marlin-headers": Nothing,
          "refresh-plugin-settings": Nothing,
        }}
      />,
    );
    for (const name of ["Streamystats", "KefinTweaks", "Wikidata"]) {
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
  const open = () => {
    const Screen =
      require("@/app/(auth)/(tabs)/(tv-settings)/interface").default;
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
    });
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

  it("gives Android TV its engine, its native player and the video output", async () => {
    stubReactNative({ OS: "android", isTV: true });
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
  });
  const confirm = () =>
    act(async () => alert.mock.calls[0][2]?.at(-1)?.onPress?.());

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

  it("says so when the cache could not be cleared", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockClearAll.mockRejectedValue(new Error("disk"));
    await open();
    await press("clear-cache");
    await confirm();
    expect(alert).toHaveBeenLastCalledWith(
      en.home.settings.toasts.error_deleting_files,
      en.home.settings.storage.clear_all_cache_error_desc,
    );
    expect(store.get(cacheVersionAtom)).toBe(0);
  });
});

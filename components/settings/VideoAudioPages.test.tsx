import type { CultureDto } from "@jellyfin/sdk/lib/generated-client/models";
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
import { Platform } from "react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { PLAYBACK_BITRATES } from "@/utils/bitrate";
import { ORIGINAL_LANGUAGE } from "@/utils/jellyfin/serverVersion";
import { storage } from "@/utils/mmkv";
import { rowsOf } from "@/utils/settings/layout";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type {
  PageId,
  PlatformFamily,
  SettingKey,
} from "@/utils/settings/types";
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

// Android's menus open a sheet through the global modal: each one opened is kept.
const mockSheets: React.ReactElement[] = [];
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: (content: React.ReactElement) => mockSheets.push(content),
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
let mockSyncPlay = false;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay }),
}));

// The Jellyfin profile writer has its own spec: here it stands for the server.
const mockUpdateMedia = jest.fn();
const FRENCH: CultureDto = {
  DisplayName: "French",
  ThreeLetterISOLanguageName: "fre",
};
const ENGLISH: CultureDto = {
  DisplayName: "English",
  ThreeLetterISOLanguageName: "eng",
};
const mockMedia = {
  cultures: [ENGLISH, FRENCH],
  isReady: true,
  serverVersion: "10.11.5" as string | null,
};
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({
    ...mockMedia,
    updateMediaSettings: mockUpdateMedia,
    supportsOriginalAudioLanguage: false,
  }),
}));

// Auto's measure: none made elsewhere while the page is open.
const mockDetectBitrate = jest.fn();
const mockLast: { bitrate?: number; at?: number; failure?: string } = {};
let mockNetworkKnown = true;
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: (...args: unknown[]) => mockDetectBitrate(...args),
  lastDetection: () => (mockNetworkKnown ? mockLast : {}),
  ensureNetworkKnown: async () => {
    mockNetworkKnown = true;
  },
  onDetectionChanged: () => () => {},
}));

// Pieces kept as they are, with specs of their own: mpv draws the preview.
jest.mock("@/components/settings/SubtitlePreview", () => ({
  SubtitlePreview: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>subtitle preview</Text>;
  },
}));
jest.mock("@/components/settings/RemotePlaybackQualitySettings", () => ({
  RemotePlaybackQualitySettings: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>remote quality</Text>;
  },
}));
jest.mock("@/components/settings/CastReceiverSettings", () => ({
  CastReceiverSettings: () => {
    const { Text } = jest.requireActual("react-native");
    return <Text>cast receiver</Text>;
  },
}));

// An iPhone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const pages =
  require("./VideoAudioPages") as typeof import("./VideoAudioPages");

const PAGES: Record<string, React.ComponentType> = {
  playback: pages.PlaybackSettingsPage,
  gestures: pages.GesturesSettingsPage,
  quality: pages.QualitySettingsPage,
  "audio-subtitles": pages.AudioSubtitlesSettingsPage,
  music: pages.MusicSettingsPage,
  "video-player": pages.VideoPlayerSettingsPage,
};
const store = getDefaultStore();

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: {
      en: { translation: en },
      // A Crowdin catalogue: a label written in English in the code reads the same in both.
      fr: {
        translation: {
          home: {
            settings: {
              music: {
                lookahead_songs_one: "{{count}} chanson",
                lookahead_songs_other: "{{count}} chansons",
              },
            },
          },
        },
      },
    },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  mockSheets.length = 0;
  mockSyncPlay = false;
  mockUpdateMedia.mockClear();
  Object.assign(mockMedia, {
    cultures: [ENGLISH, FRENCH],
    isReady: true,
    serverVersion: "10.11.5",
  });
  mockNetworkKnown = true;
  mockDetectBitrate.mockReset();
  for (const key of Object.keys(mockLast)) {
    delete mockLast[key as keyof typeof mockLast];
  }
});

afterEach(async () => {
  jest.restoreAllMocks();
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
  await act(() => i18n.changeLanguage("en"));
});

const renderPage = (page: PageId) => {
  const Page = PAGES[page];
  return render(<Page />);
};
const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const titleOf = (key: SettingKey) =>
  i18n.t((SETTINGS_REGISTRY[key] as { titleKey: string }).titleKey);
const lockAll = (keys: readonly SettingKey[]) =>
  store.set(
    pluginSettingsAtom,
    Object.fromEntries(
      keys.map((key) => [key, { locked: true, value: defaultValues[key] }]),
    ) as never,
  );
const storeSettings = (update: Partial<Settings>) =>
  store.set(settingsAtom, { ...defaultValues, ...update });
const rowOf = (key: SettingKey) =>
  within(screen.getByTestId(`setting-row-${key}`));
/**
 * The settings a page draws as rows. One that no condition hides is always in:
 * looking it up fails when the page lost it.
 */
const drawnKeys = (page: PageId, platform: PlatformFamily) =>
  rowsOf(page, platform).filter((row): row is SettingKey => {
    const entry = SETTINGS_REGISTRY[row as SettingKey];
    if (!entry || isInternal(entry)) return false;
    if (entry.control.kind === "custom" || entry.drawnBy) return false;
    return (
      entry.visibleWhen === undefined ||
      screen.queryByTestId(`setting-row-${row}`) !== null
    );
  });
const choicesIn = (key: SettingKey) =>
  rowOf(key)
    .getAllByRole("menuitem")
    .map((item) => item.props.accessibilityLabel ?? item.props.children);
const notices = () => screen.queryAllByText(en.home.settings.disabled_by_admin);

/** On a device a pointerEvents="none" ancestor drops every touch; the renderer's events do not. */
const touchBlockersOf = (key: SettingKey) => {
  const blocking: string[] = [];
  for (
    let node = screen.getByTestId(`setting-row-${key}`).parent;
    node;
    node = node.parent
  ) {
    if (node.props.pointerEvents === "none") blocking.push(String(node.type));
  }
  return blocking;
};

/** Which selects of the page open their sheet when pressed, on Android. */
const selectsThatOpen = async (keys: readonly SettingKey[]) => {
  const opened: SettingKey[] = [];
  for (const key of keys) {
    const before = mockSheets.length;
    await fireEvent.press(screen.getByLabelText(titleOf(key)));
    if (mockSheets.length > before) opened.push(key);
  }
  return opened;
};

describe("a lock, read row by row (S15)", () => {
  // The whole group used to grey out, its touches dropped and marked as
  // disabled by the admin, once a few of its rows were locked.
  it.each<[PageId, SettingKey[]]>([
    [
      "playback",
      ["autoPlayNextEpisode", "forwardSkipTime", "showResumeDialog"],
    ],
    ["playback", ["defaultVideoOrientation"]],
    ["gestures", ["disableHapticFeedback", "hideVolumeSlider"]],
  ])(
    "on the %s page, greys %j and leaves the rest to the viewer",
    async (page, locked) => {
      lockAll(locked);
      await renderPage(page);

      expect(notices()).toHaveLength(locked.length);
      for (const key of locked) {
        expect(
          rowOf(key).getByText(en.home.settings.disabled_by_admin),
        ).toBeTruthy();
      }
      const free = drawnKeys(page, "ios").filter(
        (key) => !locked.includes(key),
      );
      expect(free.length).toBeGreaterThan(0);
      for (const key of free) {
        expect([key, touchBlockersOf(key)]).toEqual([key, []]);
      }
    },
  );

  it("still writes a row its group shares with locked ones", async () => {
    lockAll(["autoPlayNextEpisode", "forwardSkipTime", "showResumeDialog"]);
    await renderPage("playback");

    await fireEvent.press(
      screen.getByTestId("setting-rewindSkipTime-increase"),
    );

    expect(stored().rewindSkipTime).toBe(15);
  });

  // A locked menu used to open all the same, and the value picked there was
  // dropped by updateSettings.
  it.each<[PageId, SettingKey]>([
    ["playback", "stillWatchingPreset"],
    ["playback", "defaultPlaybackSpeed"],
    ["playback", "defaultVideoOrientation"],
    ["gestures", "holdToSpeedRate"],
    ["quality", "defaultBitrate"],
    ["quality", "autoBitrateRatio"],
    ["quality", "autoBitrateTtlMinutes"],
    ["quality", "autoBitrateInNetworkMin"],
  ])(
    "on the %s page, keeps the locked %s menu closed and opens the others",
    async (page, locked) => {
      jest.replaceProperty(Platform, "OS", "android");
      lockAll([locked]);
      await renderPage(page);
      const selects = drawnKeys(page, "android").filter((key) => {
        const entry = SETTINGS_REGISTRY[key];
        return !isInternal(entry) && entry.control.kind === "select";
      });

      expect(selects).toContain(locked);
      expect(await selectsThatOpen(selects)).toEqual(
        selects.filter((key) => key !== locked),
      );
    },
  );
});

describe("the playback page", () => {
  // Moved from the settings home. Named after its setting: a screen reader
  // would otherwise announce a bare switch.
  it("offers to ignore the group's wait once the server has SyncPlay", async () => {
    mockSyncPlay = true;
    await renderPage("playback");

    await fireEvent.press(
      screen.getByRole("switch", { name: en.syncplay.ignore_wait }),
    );
    expect(stored().syncPlayIgnoreWait).toBe(true);
  });

  it("hides it on a server without SyncPlay", async () => {
    await renderPage("playback");

    expect(screen.queryByText(en.syncplay.ignore_wait)).toBeNull();
  });

  it("offers the playback speeds, the default one marked", async () => {
    await renderPage("playback");

    expect(choicesIn("defaultPlaybackSpeed")).toContain("1.25x");
    // The current choice, on the row and in its menu.
    expect(rowOf("defaultPlaybackSpeed").getAllByText("1x")).toHaveLength(2);
  });

  // The default quality moved to the quality page, with Auto's settings.
  it("no longer holds the default quality", async () => {
    await renderPage("playback");

    expect(
      screen.queryByText(en.home.settings.other.default_quality),
    ).toBeNull();
  });
});

describe("the quality page", () => {
  const MAX = PLAYBACK_BITRATES.find((bitrate) => bitrate.key === "Max");

  it("offers Auto first in the default quality, under its name in the app language", async () => {
    await renderPage("quality");

    expect(choicesIn("defaultBitrate")).toEqual([
      en.item_card.quality_auto,
      "Max",
      "120 Mb/s",
      "80 Mb/s",
      "40 Mb/s",
      "20 Mb/s",
      "8 Mb/s",
      "4 Mb/s",
      "2 Mb/s",
      "1 Mb/s",
      "500 Kb/s",
      "250 Kb/s",
    ]);
  });

  it("stores Auto when it is picked", async () => {
    storeSettings({ defaultBitrate: MAX });
    await renderPage("quality");

    await fireEvent.press(
      rowOf("defaultBitrate").getByRole("menuitem", {
        name: en.item_card.quality_auto,
      }),
    );

    expect(store.get(settingsAtom)?.defaultBitrate?.key).toBe("Auto");
  });

  it("puts the default quality first on the page", async () => {
    await renderPage("quality");

    expect(screen.getAllByTestId(/^setting-row-/)[0].props.testID).toBe(
      "setting-row-defaultBitrate",
    );
  });

  // Its text says "the rows below the first switch": the place is part of it.
  it("says what never transcoding at Max does, once, under the default quality", async () => {
    await renderPage("quality");

    expect(
      screen
        .getAllByTestId(/^setting-row-/)
        .slice(0, 3)
        .map((row) => row.props.testID),
    ).toEqual([
      "setting-row-defaultBitrate",
      "setting-row-neverTranscodeAtMax",
      "setting-row-autoBitrateRatio",
    ]);
    expect(
      screen.getAllByText(en.home.settings.quality.never_transcode_at_max),
    ).toHaveLength(1);
    expect(
      rowOf("neverTranscodeAtMax").getByText(
        en.home.settings.quality.never_transcode_at_max_hint,
      ),
    ).toBeTruthy();
  });

  describe.each<[SettingKey, boolean]>([
    ["neverTranscodeAtMax", false],
    ["autoBitrateAdapt", true],
  ])("the %s switch", (key, initial) => {
    const toggle = () => screen.getByRole("switch", { name: titleOf(key) });

    it("stores what it is turned to", async () => {
      await renderPage("quality");
      expect(toggle().props.accessibilityState.checked).toBe(initial);

      await fireEvent.press(toggle());

      expect(stored()[key]).toBe(!initial);
      expect(toggle().props.accessibilityState.checked).toBe(!initial);
    });

    it("is the only one locked when the admin locked it", async () => {
      lockAll([key]);
      await renderPage("quality");

      expect(notices()).toHaveLength(1);
      expect(
        rowOf(key).getByText(en.home.settings.disabled_by_admin),
      ).toBeTruthy();
      await fireEvent.press(toggle());
      expect(stored()[key]).toBeUndefined();
    });
  });

  it.each<[SettingKey, string[], string, unknown]>([
    ["autoBitrateRatio", ["50%", "60%", "70%", "80%", "90%"], "50%", 0.5],
    [
      "autoBitrateTtlMinutes",
      ["15 minutes", "30 minutes", "1 hour", "4 hours", "24 hours"],
      "15 minutes",
      15,
    ],
    [
      "autoBitrateInNetworkMin",
      ["None", "40 Mb/s", "80 Mb/s", "140 Mb/s", "200 Mb/s"],
      "None",
      0,
    ],
  ])(
    "offers the choices of %s and stores the one picked",
    async (key, labels, pick, value) => {
      await renderPage("quality");

      expect(choicesIn(key)).toEqual(labels);
      await fireEvent.press(rowOf(key).getByRole("menuitem", { name: pick }));
      expect(stored()[key]).toBe(value);
    },
  );

  it.each<[string, string | undefined, string]>([
    [
      "nothing was measured yet",
      undefined,
      en.home.settings.quality.last_measure_none,
    ],
    [
      "why the last measure failed",
      "The bitrate test answered 403",
      en.home.settings.quality.last_measure_failed.replace(
        "{{cause}}",
        "The bitrate test answered 403",
      ),
    ],
  ])("says %s", async (_label, failure, text) => {
    mockLast.failure = failure;
    await renderPage("quality");

    expect(rowOf("last-measure" as SettingKey).getByText(text)).toBeTruthy();
  });

  // Kept from an earlier launch, it is the network's: it shows once NetInfo
  // has said which network the device is on.
  it("shows the measure kept for the network once it is known", async () => {
    mockNetworkKnown = false;
    mockLast.bitrate = 46_500_000;
    await renderPage("quality");

    await waitFor(() => expect(screen.getByText("46.5 Mb/s")).toBeTruthy());
  });

  // The measure the page shows is the server's, with the options set.
  it("measures the server again on demand, and shows what it gives", async () => {
    mockDetectBitrate.mockImplementation(async () => {
      mockLast.bitrate = 36_400_000;
      mockLast.at = Date.now();
      return 36_400_000;
    });
    await renderPage("quality");

    await fireEvent.press(screen.getByTestId("setting-measure-now"));

    await waitFor(() => expect(screen.getByText("36.4 Mb/s")).toBeTruthy());
    expect(mockDetectBitrate).toHaveBeenCalledWith(expect.anything(), true, {
      ratio: 0.7,
      ttlMs: 60 * 60_000,
      inNetworkMinBitrate: 140_000_000,
    });
  });

  // The Cast's piece brings its own group: not a card in a card.
  it("draws the quality sent to another screen as its own group", async () => {
    await renderPage("quality");

    expect(screen.getByText("remote quality")).toBeTruthy();
    expect(screen.queryByTestId("settings-group-remote")).toBeNull();
  });

  // Its own component, not the select of its choices: with nothing chosen it shows
  // the build's channel, and a build without Cast shows nothing.
  it("draws the Cast receiver as its own group, after that quality", async () => {
    await renderPage("quality");

    expect(
      screen
        .getAllByText(/^(remote quality|cast receiver)$/)
        .map((node) => node.props.children),
    ).toEqual(["remote quality", "cast receiver"]);
    expect(screen.queryByTestId("settings-group-cast-receiver")).toBeNull();
    expect(screen.queryByTestId("setting-row-castReceiverChannel")).toBeNull();
  });
});

describe("the audio and subtitles page", () => {
  it("writes the subtitle mode through the Jellyfin profile", async () => {
    await renderPage("audio-subtitles");

    await fireEvent.press(
      rowOf("subtitleMode").getByRole("menuitem", {
        name: en.home.settings.subtitles.modes.Smart,
      }),
    );

    expect(mockUpdateMedia).toHaveBeenCalledWith({ subtitleMode: "Smart" });
    expect(stored().subtitleMode).toBeUndefined();
  });

  it("writes the subtitle style to the app alone", async () => {
    await renderPage("audio-subtitles");

    await fireEvent.press(
      screen.getByTestId("setting-subtitleMarginY-increase"),
    );

    expect(stored().subtitleMarginY).toBe(30);
    expect(mockUpdateMedia).not.toHaveBeenCalled();
  });

  it.each<[string, string | null, SettingKey, string[]]>([
    [
      "the audio languages, the original one on Jellyfin 12",
      "12.0.0",
      "defaultAudioLanguage",
      ["None", en.home.settings.audio.original_language, "English", "French"],
    ],
    [
      "the audio languages, without the original one before",
      "10.11.5",
      "defaultAudioLanguage",
      ["None", "English", "French"],
    ],
    [
      "the subtitle languages",
      "12.0.0",
      "defaultSubtitleLanguage",
      ["None", "English", "French"],
    ],
  ])("offers %s", async (_label, version, key, choices) => {
    mockMedia.serverVersion = version;
    await renderPage("audio-subtitles");

    expect(choicesIn(key)).toEqual(choices);
  });

  // Seeded from the profile or sent by the plugin, a language carries other
  // fields than the server's list: it is the same language by its code.
  it("names the language set, wherever it came from", async () => {
    storeSettings({
      defaultSubtitleLanguage: { ThreeLetterISOLanguageName: "fre" },
      defaultAudioLanguage: { ThreeLetterISOLanguageName: ORIGINAL_LANGUAGE },
    });
    mockMedia.serverVersion = "12.0.0";
    await renderPage("audio-subtitles");

    expect(rowOf("defaultSubtitleLanguage").getAllByText("French")).not.toEqual(
      [],
    );
    expect(
      rowOf("defaultAudioLanguage").getAllByText(
        en.home.settings.audio.original_language,
      ),
    ).not.toEqual([]);
  });

  // S26: picking a language can turn playDefaultAudioTrack off, which its lock
  // forbids; the profile writer refuses every language then.
  it("locks the audio language with the default track", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    lockAll(["playDefaultAudioTrack"]);
    await renderPage("audio-subtitles");

    for (const key of [
      "playDefaultAudioTrack",
      "defaultAudioLanguage",
    ] as const) {
      expect(
        rowOf(key).getByText(en.home.settings.disabled_by_admin),
      ).toBeTruthy();
    }
    expect(notices()).toHaveLength(2);
    expect(
      await selectsThatOpen([
        "defaultAudioLanguage",
        "defaultSubtitleLanguage",
      ]),
    ).toEqual(["defaultSubtitleLanguage"]);
  });

  // The writer drops a language picked before the server's list and version answered.
  it("keeps the audio language closed until the server answered", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    mockMedia.isReady = false;
    await renderPage("audio-subtitles");

    expect(
      await selectsThatOpen([
        "defaultAudioLanguage",
        "defaultSubtitleLanguage",
      ]),
    ).toEqual(["defaultSubtitleLanguage"]);
  });

  it("draws the subtitle preview with the subtitle style", async () => {
    await renderPage("audio-subtitles");

    expect(
      within(screen.getByTestId("settings-group-subtitle-style")).getByText(
        "subtitle preview",
      ),
    ).toBeTruthy();
  });

  // Moved from the plugins page, next to its key. The old screen said where
  // to get a key under the field; the group's footer says it now.
  it("holds the OpenSubtitles switch and says where to get a key", async () => {
    await renderPage("audio-subtitles");

    const group = within(screen.getByTestId("settings-group-opensubtitles"));
    expect(
      group.getByText(en.home.settings.plugins.opensubtitles_enabled),
    ).toBeTruthy();
    expect(
      group.getByText(en.home.settings.subtitles.opensubtitles_get_key),
    ).toBeTruthy();
  });
});

describe("the music page", () => {
  it.each<[string, string, string]>([
    ["en", "1 song", "3 songs"],
    ["fr", "1 chanson", "3 chansons"],
  ])(
    "counts the songs to pre-cache in %s, one song and more",
    async (language, one, three) => {
      await act(() => i18n.changeLanguage(language));
      storeSettings({ audioLookaheadCount: 3 });
      await renderPage("music");

      expect(choicesIn("audioLookaheadCount")).toContain(one);
      // The current choice, on the row and in its menu.
      expect(rowOf("audioLookaheadCount").getAllByText(three)).toHaveLength(2);
    },
  );

  it("offers the cache sizes in megabytes and gigabytes", async () => {
    await renderPage("music");

    expect(choicesIn("audioMaxCacheSizeMB")).toEqual([
      "100 MB",
      "250 MB",
      "500 MB",
      "1 GB",
      "2 GB",
    ]);
  });
});

describe("the video player page", () => {
  // Unset on an iPhone, the native player plays: the old picker said so too.
  it("names the player that plays when none was picked", async () => {
    await renderPage("video-player");

    expect(
      rowOf("videoPlayer").getAllByText(en.home.settings.video_player.native),
    ).toHaveLength(2);
  });

  it("draws mpv's buffer for the mpv engine", async () => {
    await renderPage("video-player");

    expect(
      within(screen.getByTestId("settings-group-buffer")).getByText(
        en.home.settings.buffer.cache_mode,
      ),
    ).toBeTruthy();
  });

  describe("the frame transfer of an Android phone", () => {
    const { auto, copy, direct, hint } = en.home.settings.video_decoding;
    /** Opens its sheet, which holds the choices on Android. */
    const openChoices = async () => {
      await fireEvent.press(screen.getByLabelText(titleOf("mpvHwdecMode")));
      const sheet = mockSheets.at(-1);
      if (!sheet) throw new Error("the menu did not open");
      await render(sheet);
    };
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", "android");
    });

    it("starts on Copy and says what the choices do", async () => {
      await renderPage("video-player");

      expect(rowOf("mpvHwdecMode").getByText(copy)).toBeTruthy();
      expect(rowOf("mpvHwdecMode").getByText(hint)).toBeTruthy();
    });

    it("offers three choices and stores the one picked", async () => {
      await renderPage("video-player");
      await openChoices();

      for (const label of [auto, copy, direct]) {
        expect(screen.getByText(label)).toBeTruthy();
      }
      await fireEvent.press(screen.getByText(direct));

      expect(stored().mpvHwdecMode).toBe("direct");
    });

    it("does not open when the admin locked it", async () => {
      lockAll(["mpvHwdecMode"]);
      await renderPage("video-player");

      expect(await selectsThatOpen(["mpvHwdecMode", "mpvVoDriver"])).toEqual([
        "mpvVoDriver",
      ]);
      expect(notices()).toHaveLength(1);
    });
  });

  it("has no frame transfer on an iPhone", async () => {
    await renderPage("video-player");

    expect(screen.queryByTestId("setting-row-mpvHwdecMode")).toBeNull();
  });
});

describe("each page", () => {
  it.each(Object.keys(PAGES))(
    "%s draws its title rows from the layout",
    async (page) => {
      await renderPage(page as PageId);

      expect(screen.getAllByTestId(/^setting-row-/).length).toBeGreaterThan(0);
    },
  );
});

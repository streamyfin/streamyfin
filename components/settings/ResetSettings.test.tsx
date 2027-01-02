import { QueryClient } from "@tanstack/react-query";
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
import { type ReactElement, useState } from "react";
import { initReactI18next } from "react-i18next";
import { Alert } from "react-native";
import { toast } from "sonner-native";
import "@/augmentations/api";
import "@/augmentations/number";
import { showActionSheetWithOptions } from "@/test-utils/actionSheet";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  clearSecureStore,
  refuseSecureStoreDeletes,
} from "@/test-utils/secureStore";
import { settingsOnDisk } from "@/test-utils/storedSettings";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { PLUGIN_APPLIED_DEFAULTS_KEY } from "@/utils/storedSettings";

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
jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: () => undefined, isVisible: false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
jest.mock("@/hooks/useNotificationsOffered", () => ({
  useNotificationsOffered: () => false,
}));
// The results of the search have a spec of their own (SettingsSearch.test.tsx).
jest.mock("@/components/settings/SettingsSearch", () => ({
  SettingsSearchField: () => null,
}));
jest.mock("@/components/settings/SubtitlePreview", () => ({
  SubtitlePreview: () => null,
}));
jest.mock("@/components/settings/CastReceiverSettings", () => ({
  CastReceiverSettings: () => null,
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  lastDetection: () => ({}),
  ensureNetworkKnown: async () => undefined,
  onDetectionChanged: () => () => undefined,
}));

stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom, useSettings } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { apiAtom, userAtom } =
  require("@/utils/atoms/api") as typeof import("@/utils/atoms/api");
const { useSeerr } =
  require("@/hooks/useSeerr") as typeof import("@/hooks/useSeerr");
const { getSeerrPassword, saveSeerrPassword } =
  require("@/utils/seerrPassword") as typeof import("@/utils/seerrPassword");
const { SettingsHome } =
  require("./SettingsHome") as typeof import("./SettingsHome");
const { SettingsPage } =
  require("./SettingsPage") as typeof import("./SettingsPage");
const { IntegrationsSettingsPage } =
  require("./ConnectionPages") as typeof import("./ConnectionPages");
const { AudioSubtitlesSettingsPage, QualitySettingsPage } =
  require("./VideoAudioPages") as typeof import("./VideoAudioPages");

const store = getDefaultStore();
const { mock } = store.get(apiAtom) as unknown as {
  mock: import("axios-mock-adapter");
};
const TEXTS = en.home.settings.reset;
const JELLYFIN = "https://jellyfin.example";
const PROFILE = {
  AudioLanguagePreference: "fre",
  SubtitleLanguagePreference: "",
  PlayDefaultAudioTrack: false,
  RememberAudioSelections: true,
  RememberSubtitleSelections: false,
  SubtitleMode: "Always",
  // The user's own, set in jellyfin-web: no setting here holds it.
  HidePlayedInLatest: true,
};

const stored = () => settingsOnDisk(store.get(userAtom));
const set = (values: Partial<Record<keyof Settings, unknown>>) =>
  store.set(settingsAtom, { ...defaultValues, ...values } as Settings);
const serve = (
  values: Record<string, { locked: boolean; value: unknown }> | undefined,
) => store.set(pluginSettingsAtom, values as never);
// The Seerr session, as the rest of the app sees it.
let seerr: ReturnType<typeof useSeerr>;
const SeerrProbe = () => {
  seerr = useSeerr();
  return null;
};
const show = (page: ReactElement) =>
  render(
    <>
      <SeerrProbe />
      {page}
    </>,
    { wrapper: QueryWrapper },
  );
const link = () => screen.getByTestId("settings-reset-page");
const dotted = () =>
  screen
    .queryAllByTestId(/^setting-row-/)
    .filter((row) =>
      within(row).queryByTestId("setting-changed", {
        includeHiddenElements: true,
      }),
    )
    .map((row) => row.props.testID.replace("setting-row-", ""));
const profileWrites = () =>
  mock.history.post
    .filter(({ url }) => url?.includes("/Configuration"))
    .map(({ data }) => JSON.parse(data));
const signInToSeerr = async () => {
  storage.set("serverUrl", JELLYFIN);
  storage.setAny("SEERR_COOKIES", ["connect.sid=1"]);
  await saveSeerrPassword(JELLYFIN, "user-1", "hunter2");
  await act(async () => seerr.setSeerrUser({ id: 7 } as never));
};

const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
const answer = (text: string) =>
  act(async () =>
    alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === text)
      ?.onPress?.(),
  );

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
  jest.clearAllMocks();
  set({});
  serve(undefined);
  mock.reset();
  mock
    .onGet(/\/Users\/Me$/)
    .reply(() => [200, { Id: "user-1", Configuration: PROFILE }]);
  mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "10.11.5" });
  mock
    .onGet(/\/Localization\/Cultures/)
    .reply(200, [{ ThreeLetterISOLanguageName: "fre", DisplayName: "French" }]);
  mock.onPost(/\/Configuration/).reply(204);
  mock.onGet(/\/Streamyfin\/v1\/config\/resolved$/).reply(404);
  mock.onAny().reply(404);
});

afterEach(async () => {
  await act(async () => seerr.setSeerrUser(undefined));
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

describe("a page's reset", () => {
  it("brings back what was changed, to the server's default or the app's, and stores it", async () => {
    set({
      skipIntro: "none",
      skipOutro: "none",
      skipRecap: "none",
      forwardSkipTime: 60,
    });
    serve({
      skipOutro: { locked: false, value: "auto" },
      skipRecap: { locked: true, value: "auto" },
    });
    await show(<SettingsPage page='segment-skip' />);
    expect(dotted()).toEqual(["skipIntro", "skipOutro"]);

    await fireEvent.press(link());

    expect(stored()).toMatchObject({
      skipIntro: "ask",
      skipOutro: "auto",
      // The user's own under the lock, and another page's.
      skipRecap: "none",
      forwardSkipTime: 60,
    });
    expect(stored()).not.toHaveProperty("home");
    expect(storage.get(PLUGIN_APPLIED_DEFAULTS_KEY)).toEqual({
      skipOutro: "auto",
    });
    expect(dotted()).toEqual([]);
    expect(link()).toBeDisabled();
  });

  it("has nothing to press while nothing was changed", async () => {
    set({ forwardSkipTime: 60 });
    await show(<SettingsPage page='segment-skip' />);

    expect(link()).toBeDisabled();
  });

  it("is not on a page without a setting it can bring back", async () => {
    set({ sentryEnabled: false });
    await show(<SettingsPage page='logs' pieces={{ logs: null }} />);

    expect(screen.queryByTestId("settings-reset-page")).toBeNull();
    expect(
      screen.queryByTestId("setting-changed", { includeHiddenElements: true }),
    ).toBeNull();
  });

  it("says a changed setting to a screen reader", async () => {
    set({ enablePinchToZoom: false });
    await show(
      <SettingsPage page='gestures' sources={{ playbackSpeeds: [] }} />,
    );

    const row = screen.getByTestId("setting-enablePinchToZoom");
    expect(row.props.accessibilityHint).toContain(TEXTS.changed);
    expect(
      screen.getByTestId("setting-disableHapticFeedback").props
        .accessibilityHint ?? "",
    ).not.toContain(TEXTS.changed);
  });

  it("marks a piece drawn by hand, and keeps the receivers met", async () => {
    const known = [{ id: "tv", name: "Living room", kind: "cast" as const }];
    set({
      remotePlaybackQuality: {
        byKind: { cast: "4 Mbps" },
        byTarget: {},
        known,
      },
    });
    await show(<QualitySettingsPage />);
    expect(screen.getByTestId("setting-changed")).toBeTruthy();

    await fireEvent.press(link());

    expect(stored().remotePlaybackQuality).toEqual({
      byKind: {},
      byTarget: {},
      known,
    });
    expect(screen.queryByTestId("setting-changed")).toBeNull();
    expect(screen.getByText("Living room")).toBeTruthy();
  });

  // One write, over the server's own copy: two would undo each other.
  it("writes the Jellyfin profile's settings to the server, at once", async () => {
    await show(<AudioSubtitlesSettingsPage />);
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));

    await fireEvent.press(link());

    await waitFor(() => expect(profileWrites()).toHaveLength(1));
    expect(profileWrites()[0]).toEqual({
      ...PROFILE,
      AudioLanguagePreference: "",
      PlayDefaultAudioTrack: true,
      RememberSubtitleSelections: true,
      SubtitleMode: "Default",
    });
    expect(stored()).toMatchObject({
      defaultAudioLanguage: null,
      playDefaultAudioTrack: true,
      subtitleMode: "Default",
    });
  });
});

// Noted as the one before, it would be applied again at the next refresh, over
// what the user picked since.
it("notes the default received while the server was answering", async () => {
  serve({ subtitleMode: { locked: false, value: "Smart" } });
  let refresh: ReturnType<
    typeof useSettings
  >["refreshStreamyfinPluginSettings"];
  const RefreshProbe = () => {
    refresh = useSettings().refreshStreamyfinPluginSettings;
    return null;
  };
  await show(
    <>
      <RefreshProbe />
      <AudioSubtitlesSettingsPage />
    </>,
  );
  await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
  mock.onGet(/\/Streamyfin\/v1\/config\/resolved$/).reply(200, {
    subtitleMode: { locked: false, value: "None" },
  });
  mock.onPost(/\/Configuration/).reply(async () => {
    await refresh();
    return [204];
  });

  await fireEvent.press(link());

  await waitFor(() => expect(profileWrites()).toHaveLength(1));
  await waitFor(() =>
    expect(storage.get(PLUGIN_APPLIED_DEFAULTS_KEY)).toEqual({
      subtitleMode: "None",
    }),
  );
  // The refresh applied it as it noted it: the two still agree.
  expect(stored().subtitleMode).toBe("None");
});

describe("a reset the server refuses", () => {
  const defaults = () => storage.get(PLUGIN_APPLIED_DEFAULTS_KEY);
  const refuse = async () => {
    storage.setAny(PLUGIN_APPLIED_DEFAULTS_KEY, { subtitleMode: "Smart" });
    set({ subtitleSize: 2 });
    await show(<AudioSubtitlesSettingsPage />);
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    mock.onPost(/\/Configuration/).reply(500);
  };

  it("brings the profile's settings back, to be reset again", async () => {
    await refuse();
    await fireEvent.press(link());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );

    expect(stored()).toMatchObject({
      subtitleMode: "Always",
      defaultAudioLanguage: { ThreeLetterISOLanguageName: "fre" },
      playDefaultAudioTrack: false,
      rememberSubtitleSelections: false,
      // The app's own went through.
      subtitleSize: defaultValues.subtitleSize,
    });
    expect(defaults()).toEqual({ subtitleMode: "Smart" });

    mock.onPost(/\/Configuration/).reply(204);
    await fireEvent.press(link());

    await waitFor(() => expect(defaults()).toEqual({}));
    expect(profileWrites().at(-1)).toMatchObject({ SubtitleMode: "Default" });
    expect(stored().subtitleMode).toBe("Default");
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  // Left at its default on the device, there was nothing to send: the reset said
  // done over a server that still held the other value.
  it("still has a setting to send after its default, set by hand, was refused", async () => {
    mock.onGet(/\/Users\/Me$/).reply(200, {
      Id: "user-1",
      Configuration: { RememberSubtitleSelections: false },
    });
    await show(
      <>
        <SettingsHome />
        <AudioSubtitlesSettingsPage />
      </>,
    );
    await waitFor(() =>
      expect(stored().rememberSubtitleSelections).toBe(false),
    );
    mock.onPost(/\/Configuration/).reply(403);
    await fireEvent.press(
      screen.getByTestId("setting-rememberSubtitleSelections"),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        en.home.settings.profile_not_saved,
        expect.anything(),
      ),
    );
    expect(stored().rememberSubtitleSelections).toBe(false);

    await fireEvent.press(screen.getByTestId("setting-reset-all"));
    await answer("Reset");
    await waitFor(() => expect(profileWrites()).toHaveLength(2));
    expect(profileWrites()[1]).toMatchObject({
      RememberSubtitleSelections: true,
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps what the user picked before the answer", async () => {
    await refuse();
    mock.onPost(/\/Configuration/).reply(() => {
      store.set(settingsAtom, (now) => ({
        ...now,
        subtitleMode: "Smart" as never,
      }));
      return [500];
    });
    await fireEvent.press(link());

    await waitFor(() =>
      expect(store.get(settingsAtom)).toMatchObject({
        subtitleMode: "Smart",
        rememberSubtitleSelections: false,
      }),
    );
  });

  it.each([
    ["another account", "user-2"],
    // Its settings were read from the server again.
    ["the same user", "user-1"],
  ])(
    "writes nothing over the session of %s signed in since",
    async (_who, id) => {
      await refuse();
      const user = store.get(userAtom);
      const api = store.get(apiAtom);
      mock.onPost(/\/Configuration/).reply(() => {
        store.set(
          apiAtom,
          Object.create(api, { accessToken: { value: "NEW_TOKEN" } }),
        );
        store.set(userAtom, { Id: id });
        return [500];
      });
      await fireEvent.press(link());
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      const after = stored().subtitleMode;
      await act(async () => {
        store.set(apiAtom, api);
        store.set(userAtom, user);
      });

      expect(after).toBe("Default");
    },
  );
});

describe("Seerr, in the integrations' reset", () => {
  const MINE = {
    seerrServerUrl: "https://mine.example",
    seerrApiKey: "my-key",
  };

  it("ends the session and forgets the password with the address and the key", async () => {
    set(MINE);
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();

    await fireEvent.press(link());
    await answer("Reset");

    expect(seerr.seerrUser).toBeUndefined();
    expect(storage.getString("SEERR_COOKIES")).toBeUndefined();
    expect(stored().seerrServerUrl).toBeUndefined();
    expect(stored().seerrApiKey).toBeUndefined();
    await waitFor(async () =>
      expect(await getSeerrPassword(JELLYFIN, "user-1")).toBeNull(),
    );
  });

  it("forgets the password when the server's default turns the automatic sign-in off", async () => {
    serve({ autoLoginSeerr: { locked: false, value: false } });
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();

    await fireEvent.press(link());

    expect(stored().autoLoginSeerr).toBe(false);
    await waitFor(async () =>
      expect(await getSeerrPassword(JELLYFIN, "user-1")).toBeNull(),
    );
    // The address did not change: the session on it stays.
    expect(seerr.seerrUser).toEqual({ id: 7 });
  });

  it("says when the password could not be erased", async () => {
    set(MINE);
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();
    refuseSecureStoreDeletes();

    await fireEvent.press(link());
    await answer("Reset");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.seerr_password_left),
    );
  });

  it("stays signed in when only another integration was changed", async () => {
    set({
      streamyStatsServerUrl: "https://stats.example",
      searchEngine: "Streamystats",
    });
    serve({
      seerrServerUrl: { locked: false, value: "https://seerr.example" },
    });
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();

    await fireEvent.press(link());
    await answer("Reset");

    expect(stored()).toMatchObject({
      streamyStatsServerUrl: "",
      searchEngine: "Jellyfin",
    });
    expect(seerr.seerrUser).toEqual({ id: 7 });
    expect(await getSeerrPassword(JELLYFIN, "user-1")).toBe("hunter2");
  });

  it("leaves the settings the administrator locked, and the session on them", async () => {
    set({ ...MINE, autoLoginSeerr: false, useKefinTweaks: true });
    serve({
      seerrServerUrl: { locked: true, value: "https://seerr.example" },
      seerrApiKey: { locked: true, value: "admin-key" },
      autoLoginSeerr: { locked: true, value: true },
    });
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();

    await fireEvent.press(link());

    expect(stored()).toMatchObject({ ...MINE, autoLoginSeerr: false });
    expect(seerr.seerrUser).toEqual({ id: 7 });
    expect(await getSeerrPassword(JELLYFIN, "user-1")).toBe("hunter2");
  });
});

describe("the password, in Seerr's own form", () => {
  const SEERR_TEXTS = en.home.settings.plugins.seerr;
  const showSignedIn = async () => {
    serve({
      seerrServerUrl: { locked: true, value: "https://seerr.example" },
    });
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();
  };
  // The form is above the page's rows, and its one switch has no label.
  const turnAutoLoginOff = () =>
    fireEvent(screen.getAllByRole("switch")[0], "valueChange", false);

  // It cleared the session alone: the next launch signed in again.
  it("goes with the form's reset", async () => {
    await showSignedIn();

    await fireEvent.press(
      screen.getByText(SEERR_TEXTS.reset_seerr_config_button),
    );

    await waitFor(async () =>
      expect(await getSeerrPassword(JELLYFIN, "user-1")).toBeNull(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the form's reset",
      () =>
        fireEvent.press(
          screen.getByText(SEERR_TEXTS.reset_seerr_config_button),
        ),
    ],
    ["turning the automatic sign-in off", turnAutoLoginOff],
  ])("is said to have stayed after %s", async (_what, press) => {
    await showSignedIn();
    refuseSecureStoreDeletes();

    await press();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.seerr_password_left),
    );
  });
});

describe("the question before an address or a key is erased", () => {
  const MINE = {
    seerrServerUrl: "https://seerr.example",
    seerrApiKey: "my-key",
    streamyStatsServerUrl: "https://stats.example",
  };

  it("names the one address typed, and nothing else", async () => {
    set({ streamyStatsServerUrl: MINE.streamyStatsServerUrl });
    await show(<IntegrationsSettingsPage />);

    await fireEvent.press(link());

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0].slice(0, 2)).toEqual([
      TEXTS.page_confirm_title,
      TEXTS.erases_streamystats_address,
    ]);
    expect(stored().streamyStatsServerUrl).not.toBe("");
  });

  it("names each one, and the sign-in to Seerr once", async () => {
    set(MINE);
    await show(<IntegrationsSettingsPage />);

    await fireEvent.press(link());

    expect(alert.mock.calls[0][1]?.split("\n\n").sort()).toEqual(
      [
        TEXTS.erases_seerr_address,
        TEXTS.erases_seerr_key,
        TEXTS.erases_streamystats_address,
        TEXTS.seerr_sign_in_again,
      ].sort(),
    );
  });

  it("changes nothing when cancelled", async () => {
    set({ ...MINE, useKefinTweaks: true });
    await show(<IntegrationsSettingsPage />);
    await signInToSeerr();

    await fireEvent.press(link());
    await answer("Cancel");

    expect(store.get(settingsAtom)).toMatchObject({
      ...MINE,
      useKefinTweaks: true,
    });
    expect(seerr.seerrUser).toEqual({ id: 7 });
    expect(await getSeerrPassword(JELLYFIN, "user-1")).toBe("hunter2");
    expect(link()).toBeEnabled();
  });

  it("resets the whole page once confirmed", async () => {
    set({ ...MINE, useKefinTweaks: true });
    await show(<IntegrationsSettingsPage />);

    await fireEvent.press(link());
    await answer("Reset");

    expect(stored()).toMatchObject({
      streamyStatsServerUrl: "",
      useKefinTweaks: false,
    });
    expect(stored().seerrServerUrl).toBeUndefined();
    expect(stored().seerrApiKey).toBeUndefined();
    expect(link()).toBeDisabled();
  });

  // An address still being looked for is saved when its server answers.
  it("is asked again when what goes changed while it was open", async () => {
    set({ seerrServerUrl: MINE.seerrServerUrl });
    await show(<IntegrationsSettingsPage />);
    await fireEvent.press(link());
    const both = {
      seerrServerUrl: MINE.seerrServerUrl,
      streamyStatsServerUrl: MINE.streamyStatsServerUrl,
    };
    await act(async () => set(both));

    await answer("Reset");

    expect(store.get(settingsAtom)).toMatchObject(both);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert.mock.calls[1][1]?.split("\n\n").sort()).toEqual(
      [
        TEXTS.erases_seerr_address,
        TEXTS.erases_streamystats_address,
        TEXTS.seerr_sign_in_again,
      ].sort(),
    );

    await answer("Reset");

    expect(alert).toHaveBeenCalledTimes(2);
    expect(stored().streamyStatsServerUrl).toBe("");
    expect(stored().seerrServerUrl).toBeUndefined();
  });

  it("is not asked again when nothing typed is left to lose", async () => {
    set({
      streamyStatsServerUrl: MINE.streamyStatsServerUrl,
      useKefinTweaks: true,
    });
    await show(<IntegrationsSettingsPage />);
    await fireEvent.press(link());
    await act(async () =>
      serve({
        streamyStatsServerUrl: {
          locked: true,
          value: "https://theirs.example",
        },
      }),
    );

    await answer("Reset");

    expect(alert).toHaveBeenCalledTimes(1);
    expect(stored().useKefinTweaks).toBe(false);
  });

  it("is asked for the OpenSubtitles key, on its page", async () => {
    set({ openSubtitlesApiKey: "my-key", subtitleSize: 2 });
    await show(<AudioSubtitlesSettingsPage />);
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));

    await fireEvent.press(link());
    expect(alert.mock.calls[0]?.[1]).toBe(TEXTS.erases_opensubtitles_key);
    expect(stored().openSubtitlesApiKey).toBe("my-key");
    await answer("Reset");

    expect(stored().openSubtitlesApiKey).toBeUndefined();
    expect(stored().subtitleSize).toBe(defaultValues.subtitleSize);
    await waitFor(() => expect(profileWrites()).toHaveLength(1));
  });

  // The page was still waiting for the profile when the question opened.
  it("resets the profile that answered while it was open", async () => {
    let respond = () => {};
    const answered = new Promise<void>((resolve) => {
      respond = resolve;
    });
    mock.onGet(/\/Users\/Me$/).reply(async () => {
      await answered;
      return [200, { Id: "user-1", Configuration: PROFILE }];
    });
    set({ openSubtitlesApiKey: "my-key" });
    await show(<AudioSubtitlesSettingsPage />);

    await fireEvent.press(link());
    await act(async () => respond());
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    await answer("Reset");

    await waitFor(() => expect(stored().subtitleMode).toBe("Default"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ["only switches changed", { useKefinTweaks: true }, undefined],
    [
      "the administrator locked the address",
      {
        useKefinTweaks: true,
        streamyStatsServerUrl: MINE.streamyStatsServerUrl,
      },
      {
        streamyStatsServerUrl: {
          locked: true,
          value: "https://theirs.example",
        },
      },
    ],
  ])("is not asked when %s", async (_label, own, plugin) => {
    set(own);
    serve(plugin);
    await show(<IntegrationsSettingsPage />);

    await fireEvent.press(link());

    expect(alert).not.toHaveBeenCalled();
    expect(stored().useKefinTweaks).toBe(false);
  });

  it("is not asked on a page without an address or a key", async () => {
    set({ ...MINE, skipIntro: "none" });
    await show(<SettingsPage page='segment-skip' />);

    await fireEvent.press(link());

    expect(alert).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ ...MINE, skipIntro: "ask" });
  });
});

describe("the reset of every setting", () => {
  const ask = async () => {
    await show(<SettingsHome />);
    await fireEvent.press(screen.getByTestId("setting-reset-all"));
  };

  // The sheet does not scroll its text: on a small phone, with large text, the
  // title and the first sentence were off the screen.
  it("says what it touches before it does, in a dialog that scrolls", async () => {
    set({ forwardSkipTime: 60 });
    await ask();

    expect(showActionSheetWithOptions).not.toHaveBeenCalled();
    const [title, message] = alert.mock.calls[0];
    expect(title).toBe(TEXTS.all_confirm_title);
    for (const sentence of [
      TEXTS.all_confirm_changes,
      TEXTS.all_confirm_integrations,
      TEXTS.all_confirm_kept,
    ]) {
      expect(message).toContain(sentence);
    }
    await answer("Cancel");
    expect(store.get(settingsAtom)?.forwardSkipTime).toBe(60);
  });

  it("resets the app's settings, the profile's and Seerr's together", async () => {
    set({
      forwardSkipTime: 60,
      sentryEnabled: false,
      seerrServerUrl: "https://mine.example",
      openSubtitlesApiKey: "key",
      playbackSpeedPerMedia: { film: 1.5 },
    });
    await ask();
    await signInToSeerr();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));

    await answer("Reset");

    expect(stored()).toMatchObject({
      forwardSkipTime: 30,
      subtitleMode: "Default",
      // Turned off by the user, and what no row shows.
      sentryEnabled: false,
      playbackSpeedPerMedia: { film: 1.5 },
    });
    expect(stored().openSubtitlesApiKey).toBeUndefined();
    expect(seerr.seerrUser).toBeUndefined();
    await waitFor(() => expect(profileWrites()).toHaveLength(1));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(TEXTS.all_done),
    );
  });

  it("does not say it is done over a Seerr password still there", async () => {
    set({ seerrServerUrl: "https://mine.example" });
    await ask();
    await signInToSeerr();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    refuseSecureStoreDeletes();

    await answer("Reset");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.seerr_password_left),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  // The first reset brought the settings back: nothing of Seerr's is left to
  // change, and the password is still there.
  it("tries the Seerr password again at the next reset", async () => {
    set({ seerrServerUrl: "https://mine.example" });
    await ask();
    await signInToSeerr();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    refuseSecureStoreDeletes();
    await answer("Reset");
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

    await fireEvent.press(screen.getByTestId("setting-reset-all"));
    await answer("Reset");
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(toast.success).not.toHaveBeenCalled();
  });

  // The search tab stays mounted, and its queries do not name their engine.
  it("asks the searches again, away from the integrations' page", async () => {
    set({
      streamyStatsServerUrl: "https://stats.example",
      searchEngine: "Streamystats",
    });
    const invalidate = jest.spyOn(QueryClient.prototype, "invalidateQueries");
    await ask();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));

    await answer("Reset");

    await waitFor(() =>
      expect(invalidate.mock.calls.map(([filters]) => filters)).toContainEqual({
        queryKey: ["search"],
      }),
    );
    invalidate.mockRestore();
  });

  // With the profile's settings written here already, a second reset had
  // nothing left to send, and said it was done over a write still refused.
  it("waits for the server's answer before it can be asked again", async () => {
    let refuse = () => {};
    const answered = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    await ask();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    // Asked twice, as two quick presses do.
    await fireEvent.press(screen.getByTestId("setting-reset-all"));
    mock.onPost(/\/Configuration/).reply(async () => {
      await answered;
      return [500];
    });

    // Each dialog's yes, without waiting for what it starts.
    const yes = (dialog: number) =>
      act(async () => {
        void alert.mock.calls[dialog][2]?.at(-1)?.onPress?.();
      });
    await yes(0);
    await waitFor(() => expect(profileWrites()).toHaveLength(1));
    await yes(1);

    expect(screen.getByTestId("setting-reset-all")).toBeDisabled();
    expect(toast.success).not.toHaveBeenCalled();

    await act(async () => refuse());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("setting-reset-all")).toBeEnabled();
  });

  // The same over the reset of one page, still waiting for its answer.
  it("waits for a page's reset too", async () => {
    let refuse = () => {};
    const answered = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    await show(
      <>
        <SettingsHome />
        <AudioSubtitlesSettingsPage />
      </>,
    );
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    // Its question open already when the page's reset starts.
    await fireEvent.press(screen.getByTestId("setting-reset-all"));
    mock.onPost(/\/Configuration/).reply(async () => {
      await answered;
      return [403];
    });
    await act(async () => {
      fireEvent.press(link());
    });
    await waitFor(() => expect(profileWrites()).toHaveLength(1));

    expect(screen.getByTestId("setting-reset-all")).toBeDisabled();
    await answer("Reset");
    expect(toast.success).not.toHaveBeenCalled();

    await act(async () => refuse());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("setting-reset-all")).toBeEnabled();
  });

  // A screen opened meanwhile reads the profile with the reset in it, and
  // writes "no language" its own way: undefined where the reset wrote null.
  it.each([
    ["brings the languages back", undefined, "fre"],
    ["keeps the language picked there", "English", "eng"],
  ])(
    "%s when the server refuses after another screen opened",
    async (_what, picked, subtitles) => {
      mock.onGet(/\/Users\/Me$/).reply(200, {
        Id: "user-1",
        Configuration: { ...PROFILE, SubtitleLanguagePreference: "fre" },
      });
      mock.onGet(/\/Localization\/Cultures/).reply(200, [
        { ThreeLetterISOLanguageName: "fre", DisplayName: "French" },
        { ThreeLetterISOLanguageName: "eng", DisplayName: "English" },
      ]);
      let refuse = () => {};
      const answered = new Promise<void>((resolve) => {
        refuse = resolve;
      });
      mock.onPost(/\/Configuration/).reply(async () => {
        const status = profileWrites().length > 1 ? 204 : 500;
        await answered;
        return [status];
      });
      let openAudio = () => {};
      const Screens = () => {
        const [opened, setOpened] = useState(false);
        openAudio = () => setOpened(true);
        return (
          <>
            <SettingsHome />
            {opened ? <AudioSubtitlesSettingsPage /> : null}
          </>
        );
      };
      const languages = () => {
        const now = store.get(settingsAtom);
        return [now?.defaultAudioLanguage, now?.defaultSubtitleLanguage];
      };
      const language = (code: string) =>
        expect.objectContaining({ ThreeLetterISOLanguageName: code });
      await show(<Screens />);
      await fireEvent.press(screen.getByTestId("setting-reset-all"));
      await waitFor(() =>
        expect(languages()).toEqual([language("fre"), language("fre")]),
      );

      await act(async () => {
        void alert.mock.calls[0][2]?.at(-1)?.onPress?.();
      });
      await waitFor(() => expect(profileWrites()).toHaveLength(1));
      expect(languages()).toEqual([null, null]);
      await act(async () => openAudio());
      await waitFor(() => expect(languages()).toEqual([undefined, undefined]));
      if (picked) {
        await fireEvent.press(
          within(
            screen.getByTestId("setting-row-defaultSubtitleLanguage"),
          ).getByRole("menuitem", { name: picked }),
        );
        await waitFor(() => expect(profileWrites()).toHaveLength(2));
      }
      await act(async () => refuse());

      await waitFor(() =>
        picked
          ? expect(toast.success).toHaveBeenCalledWith(TEXTS.all_done)
          : expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
      );
      expect(jest.mocked(toast.error)).toHaveBeenCalledTimes(picked ? 0 : 1);
      expect(languages()).toEqual([
        // The accepted write carried the reset along: the server has none.
        picked ? undefined : language("fre"),
        language(subtitles),
      ]);
    },
  );

  it("says when the server refused the profile's settings", async () => {
    await ask();
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    mock.onPost(/\/Configuration/).reply(500);

    await answer("Reset");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says when the profile's settings could not be reset", async () => {
    set({ forwardSkipTime: 60, subtitleMode: "Always" as never });
    mock.reset();
    mock.onAny().networkError();
    await ask();

    await answer("Reset");

    expect(stored()).toMatchObject({
      forwardSkipTime: 30,
      subtitleMode: "Always",
    });
    expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

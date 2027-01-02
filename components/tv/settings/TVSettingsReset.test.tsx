import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore, useAtomValue } from "jotai";
import { createContext, type ReactElement } from "react";
import { initReactI18next } from "react-i18next";
import { Alert } from "react-native";
import { toast } from "sonner-native";
import "@/augmentations/number";
import { TVSheetTiming } from "@/constants/TVSheet";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { settingsOnDisk } from "@/test-utils/storedSettings";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import {
  getIntegrationHeaderConfig,
  getIntegrationHeaders,
  updateIntegrationHeaderConfig,
} from "@/utils/customHeaders";

/**
 * The resets of the TV, of a page and of everything, and the question they and
 * "Clear all cache" ask on a page of its own. What a reset writes is covered by
 * utils/settings/reset.test.ts, and how by the phone's ResetSettings.test.tsx.
 */

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
  cacheVersionAtom: jest.requireActual("jotai").atom(0),
  useJellyfin: () => ({}),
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
jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
// It loads the native download module.
const mockClearAll = jest.fn();
jest.mock("@/utils/clearAllCache", () => ({
  clearAllCache: () => mockClearAll(),
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  lastDetection: () => ({}),
  ensureNetworkKnown: async () => undefined,
  onDetectionChanged: () => () => undefined,
}));
// A screen is focused until another one covers it.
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
const mockProbe = jest.fn();
jest.mock("@/utils/serverUrl/probes/reachability", () => ({
  reachabilityProbe: async (
    url: string,
    _signal: AbortSignal,
    headers: object,
  ) => {
    mockProbe(url, headers);
    return { status: "ok" };
  },
}));
// The screens are drawn without a provider: one store for them and the app.
jest.mock("@/utils/store", () => ({
  store: jest.requireActual("jotai").getDefaultStore(),
}));
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));

stubReactNative({ OS: "ios", isTV: true });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const { apiAtom, userAtom } =
  require("@/utils/atoms/api") as typeof import("@/utils/atoms/api");
const { tvConfirmAtom } =
  require("@/utils/atoms/tvConfirm") as typeof import("@/utils/atoms/tvConfirm");
const { View } = require("react-native") as typeof import("react-native");

const TAB = "@/app/(auth)/(tabs)/(tv-settings)";
const SCREENS = {
  root: require(`${TAB}/index`).default,
  "segment-skip": require(`${TAB}/segment-skip`).default,
  "audio-subtitles": require(`${TAB}/audio-subtitles`).default,
  integrations: require(`${TAB}/integrations`).default,
  account: require(`${TAB}/account`).default,
  network: require(`${TAB}/network`).default,
  storage: require(`${TAB}/storage`).default,
  logs: require(`${TAB}/logs`).default,
  about: require(`${TAB}/about`).default,
};
const Confirm = require(`${TAB}/confirm`).default;
const ROUTE = "/(auth)/(tabs)/(tv-settings)/confirm";

const store = getDefaultStore();
const { mock } = store.get(apiAtom) as unknown as {
  mock: import("axios-mock-adapter");
};
const TEXTS = en.home.settings.reset;
const MINE = {
  streamyStatsServerUrl: "https://stats.mine.example",
};

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

const stored = () => settingsOnDisk(store.get(userAtom));
const set = (values: Partial<Record<keyof Settings, unknown>>) =>
  store.set(settingsAtom, { ...defaultValues, ...values } as Settings);
const serve = (
  values: Record<string, { locked: boolean; value: unknown }> | undefined,
) => store.set(pluginSettingsAtom, values as never);

const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});

beforeEach(() => {
  clearMmkv();
  jest.clearAllMocks();
  set({});
  serve(undefined);
  store.set(tvConfirmAtom, null);
  // Going back unmounts the question, which lets go of the page that asked.
  appRouter.back.mockImplementation(() => store.set(tvConfirmAtom, null));
  mock.reset();
  // A server that keeps what it is sent: the root reads the profile again when
  // the question closes.
  let profile: object = { SubtitleMode: "Always" };
  mock
    .onGet(/\/Users\/Me$/)
    .reply(() => [200, { Id: "user-1", Configuration: profile }]);
  mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "10.11.5" });
  mock.onGet(/\/Localization\/Cultures/).reply(200, []);
  mock.onPost(/\/Configuration/).reply(({ data }) => {
    profile = JSON.parse(data);
    return [204];
  });
  mock.onAny().reply(404);
});
afterEach(() => {
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

/** A screen of the tab, and over it the question once a row asked it. */
const Screens = ({ of }: { of: keyof typeof SCREENS }) => {
  const asking = useAtomValue(tvConfirmAtom) !== null;
  const Under = SCREENS[of];
  return (
    <>
      <mockScreenFocus.Provider value={!asking}>
        <Under />
      </mockScreenFocus.Provider>
      {asking ? (
        <View testID='question'>
          <Confirm />
        </View>
      ) : null}
    </>
  );
};
const show = async (of: keyof typeof SCREENS) => {
  await render((<Screens of={of} />) as ReactElement, {
    wrapper: QueryWrapper,
  });
  // The profile's answer, when the screen asks for it.
  await act(() => new Promise<void>((done) => setTimeout(done, 0)));
};
const row = (id: string) => screen.queryByTestId(`setting-${id}`);
const press = (id: string) => fireEvent.press(row(id)!);
const rows = () =>
  screen
    .getAllByTestId(/^setting-row-/)
    .map((node) => node.props.testID.replace("setting-row-", ""));
/** What the question says, on the left. */
const question = () =>
  within(
    within(screen.getByTestId("question")).getByTestId("tv-settings-panel"),
  );
const nextFrame = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const focusedLast = () =>
  mockRequestTVFocus.mock.calls.at(-1)?.[0]?.props?.testID;

describe("the reset of a TV page", () => {
  it("is its last row, and brings back what was changed", async () => {
    set({ skipIntro: "none", skipOutro: "auto", forwardSkipTime: 60 });
    serve({ skipOutro: { locked: false, value: "none" } });
    await show("segment-skip");
    expect(rows().at(-1)).toBe("reset-page");

    await press("reset-page");

    expect(stored()).toMatchObject({
      skipIntro: defaultValues.skipIntro,
      skipOutro: "none",
      forwardSkipTime: 60,
    });
    expect(appRouter.push).not.toHaveBeenCalled();
    expect(row("reset-page")).toBeOnTheScreen();
  });

  it("leaves a setting the administrator locked", async () => {
    set({ skipIntro: "none", skipOutro: "auto" });
    serve({ skipIntro: { locked: true, value: "auto" } });
    await show("segment-skip");
    await press("reset-page");
    expect(stored()).toMatchObject({
      skipIntro: "none",
      skipOutro: defaultValues.skipOutro,
    });
  });

  it("stays reachable with nothing changed, and says so", async () => {
    await show("segment-skip");
    const reset = row("reset-page")!;
    expect(reset.props.focusable).not.toBe(false);
    await fireEvent(reset, "focus");
    expect(
      within(screen.getByTestId("tv-settings-panel")).getByText(
        TEXTS.nothing_changed,
      ),
    ).toBeOnTheScreen();

    await press("reset-page");
    expect(stored()).toEqual({});
  });

  it.each<[keyof typeof SCREENS, boolean]>([
    ["audio-subtitles", true],
    ["integrations", true],
    ["account", true],
    ["network", false],
    // Its one setting is the user's consent.
    ["logs", false],
    ["about", false],
  ])("on %s: %s", async (page, offered) => {
    await show(page);
    expect(row("reset-page") !== null).toBe(offered);
  });

  it("writes the Jellyfin profile's settings to the server", async () => {
    await show("audio-subtitles");
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    await press("reset-page");

    await waitFor(() =>
      expect(
        mock.history.post
          .filter(({ url }) => url?.includes("/Configuration"))
          .map(({ data }) => JSON.parse(data).SubtitleMode),
      ).toEqual(["Default"]),
    );
  });

  it("says when the server refused the profile's settings", async () => {
    mock.onPost(/\/Configuration/).reply(500);
    await show("audio-subtitles");
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    await press("reset-page");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );
  });
});

describe("the question before an address or a key is erased", () => {
  it("is a page, on Cancel, that names what goes", async () => {
    set(MINE);
    await show("integrations");
    await press("reset-page");

    expect(alert).not.toHaveBeenCalled();
    expect(appRouter.push).toHaveBeenCalledTimes(1);
    expect(appRouter.push).toHaveBeenCalledWith(ROUTE);
    expect(question().getByText(TEXTS.page_confirm_title)).toBeOnTheScreen();
    expect(
      question().getByText(TEXTS.erases_streamystats_address),
    ).toBeOnTheScreen();
    expect(question().getByText("Settings › Integrations")).toBeOnTheScreen();
    expect(
      screen
        .getByTestId("question")
        .queryAll(
          (node) =>
            typeof node.type === "string" &&
            node.props.hasTVPreferredFocus === true,
        )
        .map((node) => node.props.testID),
    ).toEqual(["setting-confirm-cancel"]);
    expect(stored()).toEqual({});
  });

  it("changes nothing when cancelled, and gives the focus back to its row", async () => {
    set(MINE);
    await show("integrations");
    await press("reset-page");
    await press("confirm-cancel");
    await nextFrame();

    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(store.get(settingsAtom)).toMatchObject(MINE);
    expect(focusedLast()).toBe("setting-reset-page");
  });

  // The remote's Back pops the route without a word to the page.
  it("gives the focus back to its row from Back too", async () => {
    set(MINE);
    await show("integrations");
    await press("reset-page");
    await act(async () => store.set(tvConfirmAtom, null));
    await nextFrame();
    expect(focusedLast()).toBe("setting-reset-page");
  });

  it("resets the page at the yes, and closes once however many times it comes", async () => {
    set({ ...MINE, useKefinTweaks: true });
    await show("integrations");
    await press("reset-page");
    const yes = row("confirm-accept")!;
    await act(async () => {
      void fireEvent.press(yes);
      void fireEvent.press(yes);
    });
    await nextFrame();

    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(stored().streamyStatsServerUrl).toBeFalsy();
    expect(stored().useKefinTweaks).toBe(false);
    expect(focusedLast()).toBe("setting-reset-page");
  });

  it("is asked again when what goes changed under it", async () => {
    const onConfirm = jest.fn();
    let goes = [TEXTS.erases_streamystats_address];
    await show("integrations");
    await act(async () =>
      store.set(tvConfirmAtom, {
        title: TEXTS.page_confirm_title,
        sentences: () => goes,
        confirmLabel: "Reset",
        place: "Settings",
        onConfirm,
      }),
    );
    goes = [...goes, TEXTS.erases_opensubtitles_key];

    // Twice in a batch, as Android can send it: no answer to what is not shown.
    const yes = row("confirm-accept")!;
    await act(async () => {
      void fireEvent.press(yes);
      void fireEvent.press(yes);
    });
    expect(appRouter.back).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(
      question().getByText(new RegExp(TEXTS.erases_opensubtitles_key)),
    ).toBeOnTheScreen();
    expect(focusedLast()).toBe("setting-confirm-cancel");

    await press("confirm-accept");
    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("is not asked again when nothing typed is left to lose", async () => {
    set({ ...MINE, useKefinTweaks: true });
    await show("integrations");
    await press("reset-page");
    await act(async () =>
      serve({
        streamyStatsServerUrl: { locked: true, value: "https://b.example" },
      }),
    );
    await press("confirm-accept");
    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(stored().useKefinTweaks).toBe(false);
    expect(store.get(settingsAtom)).toMatchObject(MINE);
  });
});

describe("the reset of every setting", () => {
  it("is the last row of the root, under Advanced", async () => {
    await show("root");
    expect(rows().slice(-2)).toEqual(["page-about", "reset-all"]);
  });

  it("asks on a page, on Cancel, what it touches and what it keeps", async () => {
    set({ forwardSkipTime: 60 });
    await show("root");
    await press("reset-all");

    expect(alert).not.toHaveBeenCalled();
    expect(appRouter.push).toHaveBeenCalledWith(ROUTE);
    expect(question().getByText(TEXTS.all_confirm_title)).toBeOnTheScreen();
    for (const sentence of [
      TEXTS.all_confirm_changes,
      TEXTS.all_confirm_integrations_tv,
      TEXTS.all_confirm_kept,
    ]) {
      expect(
        question().getByText(sentence, { exact: false }),
      ).toBeOnTheScreen();
    }
    // The TV has no way to sign in to Seerr: it must not send the user there.
    expect(question().queryByText(/sign in to Seerr again/)).toBeNull();

    await press("confirm-cancel");
    await nextFrame();
    expect(stored().forwardSkipTime ?? 60).toBe(60);
    expect(focusedLast()).toBe("setting-reset-all");
  });

  it("resets the app's settings and the profile's, those of a phone too", async () => {
    set({
      ...MINE,
      forwardSkipTime: 60,
      skipIntro: "none",
      sentryEnabled: false,
      disableHapticFeedback: true,
    });
    await show("root");
    await press("reset-all");
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    await press("confirm-accept");
    await nextFrame();

    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(stored()).toMatchObject({
      forwardSkipTime: defaultValues.forwardSkipTime,
      skipIntro: defaultValues.skipIntro,
      disableHapticFeedback: defaultValues.disableHapticFeedback,
      subtitleMode: "Default",
      // The user's own consent.
      sentryEnabled: false,
    });
    expect(stored().streamyStatsServerUrl).toBeFalsy();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(TEXTS.all_done),
    );
    expect(focusedLast()).toBe("setting-reset-all");
  });

  it("asks nothing more until the server has answered, and keeps the focus", async () => {
    let refuse = () => {};
    const answered = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    mock.onPost(/\/Configuration/).reply(async () => {
      await answered;
      return [500];
    });
    await show("root");
    await press("reset-all");
    await waitFor(() => expect(stored().subtitleMode).toBe("Always"));
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    // Not waited for: it ends with the server's answer.
    const yes = row("confirm-accept")!;
    await act(async () => void fireEvent.press(yes));
    await nextFrame();
    expect(focusedLast()).toBe("setting-reset-all");

    await press("reset-all");
    expect(appRouter.push).toHaveBeenCalledTimes(1);
    expect(row("reset-all")!.props.focusable).not.toBe(false);
    expect(toast.success).not.toHaveBeenCalled();

    await act(async () => refuse());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(TEXTS.profile_left),
    );
    await press("reset-all");
    expect(appRouter.push).toHaveBeenCalledTimes(2);
  });

  it("keeps the private headers", async () => {
    updateIntegrationHeaderConfig(
      "streamystats",
      {
        source: "custom",
        customHeaders: [{ key: "X-A", value: "b", enabled: true }],
      },
      undefined,
    );
    const before = getIntegrationHeaderConfig("streamystats");
    set({ skipIntro: "none" });
    await show("root");
    await press("reset-all");
    await press("confirm-accept");
    await nextFrame();
    expect(stored().skipIntro).toBe(defaultValues.skipIntro);
    expect(before.customHeaders).toHaveLength(1);
    expect(getIntegrationHeaderConfig("streamystats")).toEqual(before);
  });
});

describe("the question before the headers go to another address", () => {
  const KEY = "streamyStatsServerUrl";
  const HEADERS = { "X-Gate": "s3cret" };
  const NEW = "https://stats.new.example";
  const typeAddress = async (address: string) => {
    await press(KEY);
    const field = row(`${KEY}-field`)!;
    await fireEvent.changeText(field, address);
    await fireEvent(field, "endEditing");
    // The row takes the focus as its field goes: only what comes after counts.
    mockRequestTVFocus.mockClear();
  };

  beforeEach(() => {
    set(MINE);
    updateIntegrationHeaderConfig(
      "streamystats",
      {
        source: "custom",
        customHeaders: [{ key: "X-Gate", value: "s3cret", enabled: true }],
      },
      MINE.streamyStatsServerUrl,
    );
  });

  it("is a page that names it, and sends them there at the yes", async () => {
    await show("integrations");
    await typeAddress(NEW);

    expect(alert).not.toHaveBeenCalled();
    expect(mockProbe).not.toHaveBeenCalled();
    expect(
      question().getByText(
        i18n.t("custom_headers.send_question", {
          service: "Streamystats",
          address: NEW,
        }),
      ),
    ).toBeOnTheScreen();
    expect(question().getByText("Settings › Integrations")).toBeOnTheScreen();

    await press("confirm-accept");
    await nextFrame();
    expect(mockProbe).toHaveBeenCalledWith(NEW, HEADERS);
    expect(stored()[KEY]).toBe(NEW);
    expect(focusedLast()).toBe(`setting-${KEY}`);
  });

  // Apple TV drops what is asked while the keyboard closes, and leaves the
  // focus in the tab bar.
  it("asks for the focus of Cancel until a row has it", async () => {
    await show("integrations");
    await typeAddress(NEW);
    await waitFor(() => expect(focusedLast()).toBe("setting-confirm-cancel"));
    const asked = mockRequestTVFocus.mock.calls.length;
    await waitFor(() =>
      expect(mockRequestTVFocus.mock.calls.length).toBeGreaterThan(asked),
    );

    await fireEvent(row("confirm-cancel")!, "focus");
    mockRequestTVFocus.mockClear();
    await act(
      () =>
        new Promise<void>((done) => {
          setTimeout(done, 3 * TVSheetTiming.focusRetryMs);
        }),
    );
    expect(mockRequestTVFocus).not.toHaveBeenCalled();
  });

  it("sends nothing and keeps the old address on a no", async () => {
    await show("integrations");
    await typeAddress(NEW);
    await press("confirm-cancel");
    await nextFrame();

    expect(mockProbe).not.toHaveBeenCalled();
    expect(store.get(settingsAtom)).toMatchObject(MINE);
    expect(focusedLast()).toBe(`setting-${KEY}`);
  });

  it("sends nothing on a yes given once another account is in", async () => {
    const signedIn = store.get(userAtom);
    await show("integrations");
    await typeAddress(NEW);
    await act(async () => store.set(userAtom, { Id: "user-2" } as never));
    await press("confirm-accept");
    expect(mockProbe).not.toHaveBeenCalled();
    await act(async () => store.set(userAtom, signedIn));
  });

  it("is a row by the headers when the address came from elsewhere", async () => {
    set({ ...MINE, [KEY]: NEW });
    await show("integrations");
    const send = "streamystats-send-headers";
    expect(
      within(screen.getByTestId(`setting-row-${send}`)).getByText(
        i18n.t("custom_headers.send_to", { address: NEW }),
      ),
    ).toBeOnTheScreen();
    expect(getIntegrationHeaders("streamystats", NEW)).toEqual({});

    mockRequestTVFocus.mockClear();
    await press(send);
    expect(getIntegrationHeaders("streamystats", NEW)).toEqual(HEADERS);
    expect(row(send)).toBeNull();
    expect(focusedLast()).toBe("setting-streamystats-headers");
    expect(row("seerr-send-headers")).toBeNull();
  });
});

describe("the question before the cache is cleared", () => {
  const STORAGE = en.home.settings.storage;

  it("is a page, on Cancel, and changes nothing when cancelled", async () => {
    await show("storage");
    await press("clear-cache");

    expect(alert).not.toHaveBeenCalled();
    expect(appRouter.push).toHaveBeenCalledWith(ROUTE);
    expect(
      question().getByText(STORAGE.clear_all_cache_confirm),
    ).toBeOnTheScreen();
    expect(
      question().getByText(STORAGE.clear_all_cache_confirm_desc),
    ).toBeOnTheScreen();
    expect(
      question().getByText("Settings › Storage and cache"),
    ).toBeOnTheScreen();
    expect(row("confirm-cancel")!.props.hasTVPreferredFocus).toBe(true);

    await press("confirm-cancel");
    await nextFrame();
    expect(appRouter.back).toHaveBeenCalledTimes(1);
    expect(mockClearAll).not.toHaveBeenCalled();
    expect(focusedLast()).toBe("setting-clear-cache");
  });

  it("clears it at the yes", async () => {
    await show("storage");
    await press("clear-cache");
    expect(mockClearAll).not.toHaveBeenCalled();
    await press("confirm-accept");
    expect(mockClearAll).toHaveBeenCalledTimes(1);
    expect(appRouter.back).toHaveBeenCalledTimes(1);
  });
});

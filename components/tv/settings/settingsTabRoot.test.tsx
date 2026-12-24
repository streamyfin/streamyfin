import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { Platform } from "react-native";
import { TVSheetTiming } from "@/constants/TVSheet";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { appRouter } from "@/test-utils/stubModules";
import { apiAtom } from "@/utils/atoms/api";
import { tvUserSwitchModalAtom } from "@/utils/atoms/tvUserSwitchModal";
import type { SavedServer } from "@/utils/secureCredentials";
import { store } from "@/utils/store";

/**
 * Covers `app/(auth)/(tabs)/(more)/settings.tv.tsx`, the TV settings tab root.
 * Expo Router would turn a spec under `app/` into a route.
 */

jest.mock("@/components/tv", () => ({
  TVBelowTabBar: ({ children }: { children: React.ReactNode }) => children,
  TVCustomHeadersSection: () => null,
  TVLogoutButton: () => null,
  TVSectionHeader: () => null,
  // The rows render for real: a mock that returns null hides the native prop
  // `hasTVPreferredFocus` lands on, which is the whole point of the spec below.
  // Why that prop matters on a tab root: docs/conventions/tv.md.
  TVSettingsOptionButton: jest.requireActual(
    "@/components/tv/settings/TVSettingsOptionButton",
  ).TVSettingsOptionButton,
  TVSettingsRow: jest.requireActual("@/components/tv/settings/TVSettingsRow")
    .TVSettingsRow,
  TVSettingsStepper: jest.requireActual(
    "@/components/tv/settings/TVSettingsStepper",
  ).TVSettingsStepper,
  TVSettingsTextInput: jest.requireActual(
    "@/components/tv/settings/TVSettingsTextInput",
  ).TVSettingsTextInput,
  TVSettingsToggle: jest.requireActual(
    "@/components/tv/settings/TVSettingsToggle",
  ).TVSettingsToggle,
  useTVBelowTabBarContentTop: () => 0,
}));
/** Saved servers the screen reads; the current one lists other accounts. */
let mockServers: SavedServer[] = [];
let mockSyncPlayAvailable = true;
let mockFocused = true;
const mockRequestTVFocus = jest.fn();
const mockSavedLogin = jest.fn();
const mockPasswordLogin = jest.fn();
const mockUpdateSettings = jest.fn();

jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    useIsFocused: () => mockFocused,
    useFocusEffect: (effect: React.EffectCallback) => {
      const focused = mockFocused;
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
jest.mock(
  "react-native-mmkv",
  () => jest.requireActual("@/test-utils/mmkv").mmkvModule,
);
// The settings only read its table of bitrates. The component pulls in the
// bottom sheet, which needs the native worklets.
jest.mock("@/components/BitrateSelector", () => ({
  BITRATES: [{ key: "Max", value: undefined }],
}));
jest.mock("@/utils/atoms/settings", () => ({
  ...jest.requireActual("@/utils/atoms/settings"),
  ...jest.requireActual("@/test-utils/settings").makeSettingsModule(),
  useSettings: () => ({
    settings: jest.requireActual("@/utils/atoms/settings").defaultValues,
    updateSettings: mockUpdateSettings,
    pluginSettings: undefined,
  }),
}));
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    ...jest.requireActual("@/test-utils/jellyfinProvider")
      .jellyfinProviderModule,
    cacheVersionAtom: atom(0),
    useJellyfin: () => ({
      loginWithSavedCredential: mockSavedLogin,
      loginWithPassword: mockPasswordLogin,
    }),
  };
});
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlayAvailable }),
}));
jest.mock("@/providers/AudioStorage", () => ({ clearCache: jest.fn() }));
jest.mock("@/hooks/useTVOptionModal", () => ({
  useTVOptionModal: () => ({ showOptions: jest.fn() }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/i18n", () => ({ APP_LANGUAGES: [] }));
jest.mock("@/utils/secureCredentials", () => ({
  getPreviousServers: () => mockServers,
}));
jest.mock("@/utils/topshelf/cache", () => ({
  clearTopShelfCacheSafely: jest.fn(),
}));
// The Auto quality rows format their labels with the language.
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const SettingsTV = jest.requireActual(
  "@/app/(auth)/(tabs)/(more)/settings.tv",
).default;

/** The test api's server, with the signed-in user and a second, PIN protected account. */
const serverWithTwoAccounts = (): SavedServer => ({
  address: "https://jellyfin.example.com",
  accounts: [
    { userId: "user-1", username: "me", securityType: "none", savedAt: 1 },
    { userId: "user-2", username: "kid", securityType: "pin", savedAt: 2 },
  ],
});

const preferredFocusNodes = (container: {
  queryAll: (
    predicate: (node: {
      type: unknown;
      props: Record<string, unknown>;
    }) => boolean,
  ) => unknown[];
}) =>
  container.queryAll(
    (node) =>
      typeof node.type === "string" && node.props.hasTVPreferredFocus === true,
  );

/** Every string a rendered element holds, its children's included. */
const textsOf = (node: unknown): string[] => {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  const children = (node as { props?: { children?: unknown } } | null)?.props
    ?.children;
  return children === undefined ? [] : textsOf(children);
};

beforeEach(() => {
  mockServers = [];
  mockSyncPlayAvailable = true;
  mockFocused = true;
  mockRequestTVFocus.mockReset();
  mockUpdateSettings.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("TV settings tab", () => {
  // Swiping across the tvOS tab bar landed on the first settings row. The row
  // rendered with `isFirst` set hasTVPreferredFocus, and a tab root that sets
  // it pulls the focus off the bar as the tab first mounts. The rule is in
  // docs/conventions/tv.md.
  test("leaves the initial focus on the tab bar", async () => {
    const { container, getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });

    getByText("syncplay.ignore_wait");
    getByText("home.settings.security.inactivity_timeout.title");

    expect(preferredFocusNodes(container)).toHaveLength(0);
  });

  // Each of the first rows set it in its own configuration: Switch user with a
  // second account, inactivity without SyncPlay. One configuration only
  // guarded the SyncPlay row.
  test("leaves it there with another account and without SyncPlay", async () => {
    mockServers = [serverWithTwoAccounts()];
    mockSyncPlayAvailable = false;
    const { container, getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });

    getByText("home.settings.switch_user.switch_user");
    getByText("home.settings.security.inactivity_timeout.title");

    expect(preferredFocusNodes(container)).toHaveLength(0);
  });

  test("opens the audio and subtitles page, and takes the focus back from it", async () => {
    const page = () => <SettingsTV />;
    const { getByText, queryByText, rerender } = await render(page(), {
      wrapper: QueryWrapper,
    });
    expect(queryByText("home.settings.subtitles.subtitle_size")).toBeNull();

    await fireEvent.press(getByText("home.settings.audio_subtitles.title"));
    expect(appRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(tv-settings)/audio-subtitles",
    );

    mockFocused = false;
    await rerender(page());
    mockFocused = true;
    await rerender(page());
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(
      textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
    ).toContain("home.settings.audio_subtitles.title");
  });

  // Another client may have changed it, and playback reads the app's copy.
  test("takes the languages of the Jellyfin profile as it opens", async () => {
    const french = { ThreeLetterISOLanguageName: "fra" };
    const jotai = createStore();
    const { mock } = jotai.get(apiAtom) as unknown as ReturnType<
      typeof makeApi
    >;
    mock.onGet(/\/Users\/Me$/).reply(200, {
      Id: "user-1",
      Configuration: { SubtitleLanguagePreference: "fra" },
    });
    mock.onGet(/\/System\/Info\/Public$/).reply(200, { Version: "10.11.0" });
    mock.onGet(/\/Localization\/Cultures$/).reply(200, [french]);
    await render(
      <Provider store={jotai}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );

    await waitFor(() =>
      expect(mockUpdateSettings).toHaveBeenCalledWith({
        defaultSubtitleLanguage: french,
      }),
    );
    mock.reset();
  });

  test("blocks Settings behind the picker and restores the Switch user row only after the pop", async () => {
    mockServers = [serverWithTwoAccounts()];
    const page = () => (
      <Provider store={store}>
        <SettingsTV />
      </Provider>
    );
    const { getByText, rerender, container } = await render(page(), {
      wrapper: QueryWrapper,
    });

    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    const picker = store.get(tvUserSwitchModalAtom);
    expect(picker).not.toBeNull();
    expect(
      container.queryAll((node) => node.props.tvFocusable === false),
    ).toHaveLength(1);

    mockFocused = false;
    await act(async () => {
      picker?.onAccountSelect(mockServers[0].accounts[1]);
      store.set(tvUserSwitchModalAtom, null);
    });
    expect(mockSavedLogin).toHaveBeenCalledWith(
      mockServers[0].address,
      "user-2",
    );
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await act(nextFrame);
    expect(mockRequestTVFocus).not.toHaveBeenCalled();
    mockFocused = true;
    await rerender(page());
    await act(nextFrame);
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    // The row that opened the picker, not just any view.
    expect(
      textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
    ).toContain("home.settings.switch_user.switch_user");
  });

  // The test above runs as Apple TV, which keeps the next frame. Android TV
  // still blocks the page for a moment after the pop and drops a request made
  // that early: nothing had the focus.
  test("Android TV waits for the picker's route to leave before restoring the row", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    mockServers = [serverWithTwoAccounts()];
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );
    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));

    jest.useFakeTimers();
    await act(async () => store.set(tvUserSwitchModalAtom, null));
    await act(async () =>
      jest.advanceTimersByTime(TVSheetTiming.focusReturnDelayMs - 1),
    );
    expect(mockRequestTVFocus).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(1));
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(
      textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
    ).toContain("home.settings.switch_user.switch_user");
  });

  test("tvOS accepts Select again after Menu dismisses the user picker", async () => {
    mockServers = [serverWithTwoAccounts()];
    const page = () => (
      <Provider store={store}>
        <SettingsTV />
      </Provider>
    );
    const { getByText, rerender, container } = await render(page(), {
      wrapper: QueryWrapper,
    });
    const row = () => getByText("home.settings.switch_user.switch_user");
    const guide = () =>
      container.queryAll((node) => node.props.tvFocusable !== undefined)[0];

    await fireEvent.press(row());
    mockFocused = false;
    await rerender(page());
    expect(guide().props.isTVSelectable).toBe(false);

    // Menu pops natively. Only the picker's unmount clears the atom.
    mockFocused = true;
    await rerender(page());
    await act(async () => {
      store.set(tvUserSwitchModalAtom, null);
    });
    // The native guide installed while blocked survives a prop-only update.
    // tvOS gates interaction with every row on the guide's isTVSelectable.
    expect(guide().props.isTVSelectable).toBe(true);
    await fireEvent.press(row());
    expect(appRouter.push).toHaveBeenCalledTimes(2);
    await act(async () => {
      store.set(tvUserSwitchModalAtom, null);
    });
  });

  test("submits the password for the selected user on the current server", async () => {
    const server = serverWithTwoAccounts();
    server.accounts[1].securityType = "password";
    mockServers = [server];
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      {
        wrapper: QueryWrapper,
      },
    );
    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    const picker = store.get(tvUserSwitchModalAtom);
    await act(async () => {
      await picker?.onPasswordSubmit("kid", "secret");
      store.set(tvUserSwitchModalAtom, null);
    });
    expect(mockPasswordLogin).toHaveBeenCalledWith(
      server.address,
      "kid",
      "secret",
    );
    expect(mockSavedLogin).not.toHaveBeenCalled();
  });
});

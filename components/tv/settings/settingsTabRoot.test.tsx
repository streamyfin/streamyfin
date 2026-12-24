import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Provider } from "jotai";
import { Alert, Platform } from "react-native";
import { ANDROID_FOCUS_RESTORE_DELAY_MS } from "@/constants/TVSheet";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { appRouter } from "@/test-utils/stubModules";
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
const mockRemoveSaved = jest.fn(async (_server: string, userId: string) => {
  mockServers = mockServers.map((server) => ({
    ...server,
    accounts: server.accounts.filter((account) => account.userId !== userId),
  }));
});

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
      removeSavedCredential: mockRemoveSaved,
    }),
  };
});
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlayAvailable }),
}));
jest.mock("@/providers/AudioStorage", () => ({ clearCache: jest.fn() }));
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({ cultures: [] }),
}));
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

  // Android TV refuses the focus until the picker has faded out, and nothing
  // asks a second time.
  test("Android TV asks for the Switch user row once the picker has faded out", async () => {
    const originalOS = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      value: "android",
      configurable: true,
    });
    try {
      mockServers = [serverWithTwoAccounts()];
      const page = () => (
        <Provider store={store}>
          <SettingsTV />
        </Provider>
      );
      const { getByText, rerender } = await render(page(), {
        wrapper: QueryWrapper,
      });
      await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
      mockFocused = false;
      await act(async () => {
        store.set(tvUserSwitchModalAtom, null);
      });

      jest.useFakeTimers();
      mockFocused = true;
      await rerender(page());
      await act(async () =>
        jest.advanceTimersByTime(ANDROID_FOCUS_RESTORE_DELAY_MS - 1),
      );
      expect(mockRequestTVFocus).not.toHaveBeenCalled();
      await act(async () => jest.advanceTimersByTime(1));
      expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
      expect(
        textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
      ).toContain("home.settings.switch_user.switch_user");
    } finally {
      jest.useRealTimers();
      Object.defineProperty(Platform, "OS", {
        value: originalOS,
        configurable: true,
      });
    }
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

  // Switch user has nobody left to offer then, and a row that is disabled
  // drops the focus request.
  test("forgets an account for good and gives the focus to a row that takes it", async () => {
    mockServers = [serverWithTwoAccounts()];
    const [server] = mockServers;
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );
    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    await act(async () => {
      await store
        .get(tvUserSwitchModalAtom)
        ?.onAccountRemove(server.accounts[1]);
      store.set(tvUserSwitchModalAtom, null);
    });
    expect(mockRemoveSaved.mock.calls).toEqual([[server.address, "user-2"]]);

    await waitFor(() => expect(mockRequestTVFocus).toHaveBeenCalledTimes(1));
    expect(
      textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
    ).toContain("home.settings.security.inactivity_timeout.title");
    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  test("does not offer a forgotten account again", async () => {
    const server = serverWithTwoAccounts();
    server.accounts.push({
      userId: "user-3",
      username: "guest",
      securityType: "pin",
      savedAt: 3,
    });
    mockServers = [server];
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );
    const row = "home.settings.switch_user.switch_user";
    await fireEvent.press(getByText(row));
    await act(async () => {
      await store
        .get(tvUserSwitchModalAtom)
        ?.onAccountRemove(server.accounts[1]);
      store.set(tvUserSwitchModalAtom, null);
    });
    await fireEvent.press(getByText(row));
    expect(
      store.get(tvUserSwitchModalAtom)?.accounts.map(({ userId }) => userId),
    ).toEqual(["user-1", "user-3"]);
    await act(async () => store.set(tvUserSwitchModalAtom, null));
  });

  // A slow keychain: the sheet is closed before the account is gone.
  test("does not offer an account forgotten after the sheet closed", async () => {
    mockServers = [serverWithTwoAccounts()];
    const [server] = mockServers;
    const removal = Promise.withResolvers<void>();
    const remove = mockRemoveSaved.getMockImplementation();
    mockRemoveSaved.mockImplementationOnce(async (...account) => {
      await removal.promise;
      await remove?.(...account);
    });
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );
    const row = "home.settings.switch_user.switch_user";
    await fireEvent.press(getByText(row));
    const removed = store
      .get(tvUserSwitchModalAtom)
      ?.onAccountRemove(server.accounts[1]);
    await act(async () => store.set(tvUserSwitchModalAtom, null));
    await act(async () => {
      removal.resolve();
      await removed;
    });

    await fireEvent.press(getByText(row));
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  describe("the focus on Switch user once its last account is gone", () => {
    const row = "home.settings.switch_user.switch_user";
    const nextRow = "home.settings.security.inactivity_timeout.title";
    const focusedRows = () =>
      mockRequestTVFocus.mock.calls.map(([view]) =>
        [row, nextRow].find((label) =>
          textsOf(view?.props?.children).includes(label),
        ),
      );

    /** Settings with the sheet up and the removal of the last account waiting. */
    const forgetLastAccount = async () => {
      mockServers = [serverWithTwoAccounts()];
      const [server] = mockServers;
      const removal = Promise.withResolvers<void>();
      const remove = mockRemoveSaved.getMockImplementation();
      mockRemoveSaved.mockImplementationOnce(async (...account) => {
        await removal.promise;
        await remove?.(...account);
      });
      const { getByText } = await render(
        <Provider store={store}>
          <SettingsTV />
        </Provider>,
        { wrapper: QueryWrapper },
      );
      await fireEvent.press(getByText(row));
      const removed = store
        .get(tvUserSwitchModalAtom)
        ?.onAccountRemove(server.accounts[1]);
      return {
        closeSheet: () =>
          act(async () => store.set(tvUserSwitchModalAtom, null)),
        endRemoval: () =>
          act(async () => {
            removal.resolve();
            await removed;
          }),
        /** Natively: fireEvent skips a disabled row, the focus engine does not. */
        row: (event: "onFocus" | "onBlur") => {
          let node = getByText(row).parent;
          while (node && !node.props[event]) node = node.parent;
          return act(async () => node?.props[event]({}));
        },
      };
    };

    test("moves on when the removal ends after the sheet closed", async () => {
      const settings = await forgetLastAccount();
      await settings.closeSheet();
      await waitFor(() => expect(focusedRows()).toEqual([row]));
      await settings.row("onFocus");
      expect(focusedRows()).toEqual([row]);

      await settings.endRemoval();
      expect(focusedRows()).toEqual([row, nextRow]);
    });

    test("does not take it from a user who already left the row", async () => {
      const settings = await forgetLastAccount();
      await settings.closeSheet();
      await waitFor(() => expect(focusedRows()).toEqual([row]));
      await settings.row("onFocus");
      await settings.row("onBlur");

      await settings.endRemoval();
      expect(focusedRows()).toEqual([row]);
    });

    // Apple TV did this when the sheet closed by itself, its PIN step still on
    // its way out: the request for the next row was lost.
    test("moves on when the removal ended first and tvOS still returns to the row", async () => {
      const settings = await forgetLastAccount();
      await settings.endRemoval();
      await settings.closeSheet();
      await waitFor(() => expect(focusedRows()).toEqual([nextRow]));

      await settings.row("onFocus");
      expect(focusedRows()).toEqual([nextRow, nextRow]);
    });

    test("asks for the next row alone when the removal ends as the sheet closes", async () => {
      const frames = new Map<number, FrameRequestCallback>();
      const request = jest
        .spyOn(globalThis, "requestAnimationFrame")
        .mockImplementation((callback) => {
          frames.set(frames.size + 1, callback);
          return frames.size;
        });
      const cancel = jest
        .spyOn(globalThis, "cancelAnimationFrame")
        .mockImplementation((id) => {
          frames.set(id ?? 0, () => {});
        });
      const settings = await forgetLastAccount();
      await settings.closeSheet();
      await settings.endRemoval();
      await act(async () => {
        for (const callback of frames.values()) callback(0);
      });
      request.mockRestore();
      cancel.mockRestore();
      expect(focusedRows()).toEqual([nextRow]);
    });
  });

  // A sign-in the server refuses forgets the account too.
  test("does not offer an account its refused sign-in forgot", async () => {
    mockServers = [serverWithTwoAccounts()];
    const [server] = mockServers;
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockSavedLogin.mockImplementationOnce(async () => {
      await mockRemoveSaved(server.address, "user-2");
      throw new Error("server.session_expired");
    });
    const { getByText } = await render(
      <Provider store={store}>
        <SettingsTV />
      </Provider>,
      { wrapper: QueryWrapper },
    );
    const row = "home.settings.switch_user.switch_user";
    await fireEvent.press(getByText(row));
    await act(async () => {
      store.get(tvUserSwitchModalAtom)?.onAccountSelect(server.accounts[1]);
      store.set(tvUserSwitchModalAtom, null);
    });
    expect(alert).toHaveBeenCalledTimes(1);
    alert.mockRestore();

    await fireEvent.press(getByText(row));
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });
});

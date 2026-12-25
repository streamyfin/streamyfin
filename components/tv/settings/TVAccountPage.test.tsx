import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { Provider } from "jotai";
import { initReactI18next } from "react-i18next";
import { Alert } from "react-native";
import AccountRoute from "@/app/(auth)/(tabs)/(tv-settings)/account";
import { TVSheetTiming } from "@/constants/TVSheet";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import en from "@/translations/en.json";
import { defaultValues, settingsAtom } from "@/utils/atoms/settings";
import {
  leaveTVUserSwitchEntry,
  tvUserSwitchEntryAtom,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import type { SavedServer } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";

/** The TV's account page, through its route: a spec under `app/` would become one. */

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
let mockFocused = true;
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useIsFocused: () => mockFocused,
    useFocusEffect: (effect: React.EffectCallback) => {
      const focused = mockFocused;
      useEffect(() => (focused ? effect() : undefined), [effect, focused]);
    },
  };
});
const mockRequestTVFocus = jest.fn();
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
const mockSavedLogin = jest.fn();
const mockPasswordLogin = jest.fn();
const mockLogout = jest.fn();
const mockRemoveSaved = jest.fn(async (_server: string, userId: string) => {
  mockServers = mockServers.map((server) => ({
    ...server,
    accounts: server.accounts.filter((account) => account.userId !== userId),
  }));
});
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
  useJellyfin: () => ({
    loginWithSavedCredential: mockSavedLogin,
    loginWithPassword: mockPasswordLogin,
    logout: mockLogout,
    removeSavedCredential: mockRemoveSaved,
  }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
let mockServers: SavedServer[] = [];
jest.mock("@/utils/secureCredentials", () => ({
  ...jest.requireActual("@/utils/secureCredentials"),
  getPreviousServers: () => mockServers,
}));

// Jest's stand-in for the native view has no commands, and a guide that is not
// focusable sends one on a TV.
jest.requireMock(
  "react-native/Libraries/Components/View/ViewNativeComponent",
).Commands = { setDestinations: jest.fn() };

const SERVER = "https://jellyfin.example.com";
/** The signed-in user, and a second account behind a PIN. */
const twoAccounts = (): SavedServer => ({
  address: SERVER,
  accounts: [
    { userId: "user-1", username: "me", securityType: "none", savedAt: 1 },
    { userId: "user-2", username: "kid", securityType: "pin", savedAt: 2 },
  ],
});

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
  stubReactNative({ OS: "ios", isTV: true });
  mockServers = [twoAccounts()];
  mockFocused = true;
  store.set(settingsAtom, { ...defaultValues });
});
afterEach(async () => {
  jest.useRealTimers();
  await act(async () => {
    leaveTVUserSwitchEntry();
    store.set(tvUserSwitchModalAtom, null);
  });
  store.set(settingsAtom, null);
});

const page = () => (
  <Provider store={store}>
    <AccountRoute />
  </Provider>
);
const control = (id: string) => screen.getByTestId(`setting-${id}`);
const press = (id: string) => fireEvent.press(control(id));
const picker = () => store.get(tvUserSwitchModalAtom);
const closePicker = () =>
  act(async () => store.set(tvUserSwitchModalAtom, null));
const nextFrame = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const guide = () =>
  screen.container.queryAll(
    (node) => node.props.testID === "tv-account-guide",
  )[0];

describe("the account page of a TV", () => {
  it("shows the user, the server, and what an account can do", async () => {
    await render(page());
    expect(
      screen
        .queryAllByTestId(/^setting-row-(?!reset-page$)/)
        .map((node) => node.props.testID.replace("setting-row-", "")),
    ).toEqual([
      "user",
      "server",
      "switch-user",
      "inactivityTimeout",
      "log-out",
    ]);
    expect(
      within(screen.getByTestId("setting-row-server")).getByText(SERVER),
    ).toBeOnTheScreen();
  });

  it("logs out", async () => {
    await render(page());
    await press("log-out");
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it("has nobody to switch to without another account, and says so", async () => {
    mockServers = [{ ...twoAccounts(), accounts: [twoAccounts().accounts[0]] }];
    await render(page());
    await fireEvent(control("switch-user"), "focus");
    expect(
      within(screen.getByTestId("tv-settings-panel")).getByText(
        en.home.settings.switch_user.no_other_account,
      ),
    ).toBeOnTheScreen();
    await press("switch-user");
    expect(picker()).toBeNull();
    expect(appRouter.push).not.toHaveBeenCalled();
  });

  it("blocks the page behind the picker and gives the row the focus back only after the pop", async () => {
    await render(page());
    await press("switch-user");
    expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-user-switch-modal");
    expect(guide().props.tvFocusable).toBe(false);

    mockFocused = false;
    await act(async () => {
      picker()?.onAccountSelect(mockServers[0].accounts[1]);
      store.set(tvUserSwitchModalAtom, null);
    });
    expect(mockSavedLogin).toHaveBeenCalledWith(SERVER, "user-2");
    await nextFrame();
    expect(mockRequestTVFocus).not.toHaveBeenCalled();

    mockFocused = true;
    await screen.rerender(page());
    await nextFrame();
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(mockRequestTVFocus.mock.calls[0][0]?.props?.testID).toBe(
      "setting-switch-user",
    );
  });

  // The test above runs as Apple TV, which keeps the next frame. Android TV
  // still blocks the page for a moment after the pop and drops a request made
  // that early: nothing had the focus.
  it("waits on Android TV for the picker's route to leave before giving the row the focus back", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await render(page());
    await press("switch-user");

    jest.useFakeTimers();
    await closePicker();
    await act(async () =>
      jest.advanceTimersByTime(TVSheetTiming.focusReturnDelayMs - 1),
    );
    expect(mockRequestTVFocus).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(1));
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    expect(mockRequestTVFocus.mock.calls[0][0]?.props?.testID).toBe(
      "setting-switch-user",
    );
  });

  // On Apple TV the PIN and the password have a route of their own, over the
  // picker's: Menu closes that one alone, and the picker is still up.
  it("stays blocked when the PIN's route closes over the picker", async () => {
    await render(page());
    await press("switch-user");
    mockFocused = false;
    await act(async () =>
      store.set(tvUserSwitchEntryAtom, {
        account: mockServers[0].accounts[1],
        submission: createSubmission(),
        onDone: () => {},
      }),
    );
    await act(async () => leaveTVUserSwitchEntry());
    await screen.rerender(page());
    await nextFrame();
    expect(guide().props.tvFocusable).toBe(false);
    expect(mockRequestTVFocus).not.toHaveBeenCalled();

    mockFocused = true;
    await closePicker();
    await screen.rerender(page());
    await nextFrame();
    expect(guide().props.tvFocusable).not.toBe(false);
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
  });

  // Menu pops natively: only the picker's unmount clears its atom, and tvOS
  // keeps the native guide installed while the page was blocked.
  it("takes a press again after Menu closes the picker on Apple TV", async () => {
    await render(page());
    await press("switch-user");
    mockFocused = false;
    await screen.rerender(page());
    expect(guide().props.isTVSelectable).toBe(false);

    mockFocused = true;
    await screen.rerender(page());
    await closePicker();
    expect(guide().props.isTVSelectable).toBe(true);
    await press("switch-user");
    expect(appRouter.push).toHaveBeenCalledTimes(2);
  });

  it("signs the picked user in with the password typed, on the current server", async () => {
    await render(page());
    await press("switch-user");
    await act(async () => picker()?.onPasswordSubmit("kid", "secret"));
    expect(mockPasswordLogin).toHaveBeenCalledWith(SERVER, "kid", "secret");
    expect(mockSavedLogin).not.toHaveBeenCalled();
  });

  it.each([
    [en.server.session_expired, en.server.please_login_again],
    ["Network Error", "Network Error"],
  ])(
    "says so when the saved account cannot sign in: %s",
    async (error, said) => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockSavedLogin.mockRejectedValueOnce(new Error(error));
      await render(page());
      await press("switch-user");
      await act(async () =>
        picker()?.onAccountSelect(mockServers[0].accounts[1]),
      );
      expect(alert.mock.lastCall?.[1]).toBe(said);
      alert.mockRestore();
    },
  );

  describe("once the picker forgot an account", () => {
    const forget = (userId: string) => {
      const account = mockServers[0].accounts.find(
        (saved) => saved.userId === userId,
      );
      if (!account) throw new Error(`No saved account ${userId}`);
      return picker()?.onAccountRemove(account);
    };
    const expectNobodyToSwitchTo = async () => {
      jest.mocked(appRouter.push).mockClear();
      await press("switch-user");
      expect(picker()).toBeNull();
      expect(appRouter.push).not.toHaveBeenCalled();
    };

    // The row is greyed then, and still takes the focus: it says why.
    it("forgets it for good, and the row takes the focus back and says nobody is left", async () => {
      await render(page());
      await press("switch-user");
      await act(async () => forget("user-2"));
      await closePicker();
      expect(mockRemoveSaved.mock.calls).toEqual([[SERVER, "user-2"]]);

      await nextFrame();
      expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
      expect(mockRequestTVFocus.mock.calls[0][0]?.props?.testID).toBe(
        "setting-switch-user",
      );
      await fireEvent(control("switch-user"), "focus");
      expect(
        within(screen.getByTestId("tv-settings-panel")).getByText(
          en.home.settings.switch_user.no_other_account,
        ),
      ).toBeOnTheScreen();
      await expectNobodyToSwitchTo();
    });

    it("offers the accounts that are left", async () => {
      mockServers[0].accounts.push({
        userId: "user-3",
        username: "guest",
        securityType: "pin",
        savedAt: 3,
      });
      await render(page());
      await press("switch-user");
      await act(async () => forget("user-2"));
      await closePicker();
      await press("switch-user");
      expect(picker()?.accounts.map(({ userId }) => userId)).toEqual([
        "user-1",
        "user-3",
      ]);
    });

    // A slow keychain: the picker is closed before the account is gone.
    it("does not offer one gone only after the picker closed", async () => {
      const removal = Promise.withResolvers<void>();
      const remove = mockRemoveSaved.getMockImplementation();
      mockRemoveSaved.mockImplementationOnce(async (...account) => {
        await removal.promise;
        await remove?.(...account);
      });
      await render(page());
      await press("switch-user");
      const removed = forget("user-2");
      await closePicker();
      await act(async () => {
        removal.resolve();
        await removed;
      });
      await expectNobodyToSwitchTo();
    });

    // A sign-in the server refuses forgets the account too.
    it("does not offer one its refused sign-in forgot", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockSavedLogin.mockImplementationOnce(async () => {
        await mockRemoveSaved(SERVER, "user-2");
        throw new Error(en.server.session_expired);
      });
      await render(page());
      await press("switch-user");
      await act(async () =>
        picker()?.onAccountSelect(mockServers[0].accounts[1]),
      );
      await closePicker();
      alert.mockRestore();
      await expectNobodyToSwitchTo();
    });
  });
});

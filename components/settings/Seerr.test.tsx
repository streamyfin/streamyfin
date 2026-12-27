import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import { toast } from "sonner-native";
import { SeerrApi } from "@/hooks/useSeerr";
import { userAtom } from "@/providers/JellyfinProvider";
import { store } from "@/utils/store";
import { SeerrSettings } from "./Seerr";

const mockQuickConnectEnabled = jest.fn<Promise<boolean>, []>();
const mockSignInWithQuickConnect = jest.fn();
const mockLogin = jest.fn();
const mockLoginWithApiKey = jest.fn();
let mockAutoLogin = true;
const PINNED = {
  seerrServerUrl: { locked: true, value: "https://seerr.example.com" },
};
let mockPlugin: Record<string, { locked: boolean; value: string }> = PINNED;
let mockStored: { seerrServerUrl: string; seerrApiKey?: string } = {
  seerrServerUrl: "https://seerr.example.com",
};
const mockUpdateSettings = jest.fn();
const mockSetSeerrUser = jest.fn();
const mockToastError = jest.mocked(toast.error);

// Input reads the TV font scale through the settings atom, whose module graph
// reaches native modules a spec cannot load. Nothing here renders on TV.
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
// The provider's module graph is the whole app. The form only reads who is
// signed in to Jellyfin, and through which client.
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "https://jellyfin.example.com" }),
    userAtom: atom({ Id: "user-1", Name: "alice" }),
  };
});
// A Seerr address the plugin pins, so that signing in does not start by
// resolving one.
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: { ...mockStored, autoLoginSeerr: mockAutoLogin },
    updateSettings: (update: unknown) => mockUpdateSettings(update),
    pluginSettings: mockPlugin,
  }),
}));
jest.mock("@/hooks/useIntegrationHeaders", () => ({
  useIntegrationHeaders: () => ({
    resolveOptions: {},
    askBeforeTrial: ({ proceed }: { proceed: () => void }) => proceed(),
  }),
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);
jest.mock("@/hooks/useSeerr", () => ({
  SeerrApi: jest.fn().mockImplementation(() => ({
    test: async () => ({ isValid: true, requiresPass: true }),
    login: (username: string, password: string) =>
      mockLogin(username, password),
    loginWithApiKey: (userId: string) => mockLoginWithApiKey(userId),
  })),
  useSeerr: () => ({
    seerrUser: undefined,
    setSeerrUser: mockSetSeerrUser,
    clearAllSeerrData: async () => undefined,
  }),
}));
// The two calls that reach a server. What the form does with their answers
// is the module's own.
jest.mock("@/utils/seerrQuickConnect", () => ({
  ...jest.requireActual("@/utils/seerrQuickConnect"),
  isQuickConnectEnabled: () => mockQuickConnectEnabled(),
  signInWithQuickConnect: () => mockSignInWithQuickConnect(),
}));
jest.mock("@/utils/seerrPassword", () => ({
  forgetSeerrPassword: async () => true,
}));
jest.mock("../common/ServerUrlField", () => ({ ServerUrlField: () => null }));
jest.mock("./CustomHeaderSelector", () => ({
  CustomHeaderSelector: () => null,
}));

const LOGIN = "home.settings.plugins.seerr.login_button";
const CONNECT = "home.settings.plugins.seerr.connect_button";
const API_KEY = "home.settings.plugins.seerr.api_key_placeholder";
const PASSWORD = "home.settings.plugins.seerr.password_placeholder";
const NO_PASSWORD_NEEDED = "home.settings.plugins.seerr.credentials_not_needed";
const FAILED = "seerr.failed_to_login";
const COLD_START_TIMEOUT_MS = 60_000;

// No cache timers: a pending one keeps Jest from exiting.
let client: QueryClient;
const formTree = () => (
  <JotaiProvider store={store}>
    <QueryClientProvider client={client}>
      <SeerrSettings />
    </QueryClientProvider>
  </JotaiProvider>
);
const renderForm = () => {
  client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      mutations: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  return render(formTree());
};

describe("SeerrSettings — the password sign-in behind Quick Connect", () => {
  // The first render of a spec loads and transforms what the component tree
  // requires lazily, which on a cold Jest cache has gone past the 5 s a test
  // gets (see LocalNetworkSettings.test.tsx). One pass pays for it up front.
  beforeAll(async () => {
    mockQuickConnectEnabled.mockResolvedValue(false);
    const view = await renderForm();
    await screen.findByPlaceholderText(PASSWORD);
    await view.unmount();
  }, COLD_START_TIMEOUT_MS);

  beforeEach(() => {
    mockAutoLogin = true;
    mockPlugin = PINNED;
    mockStored = { seerrServerUrl: "https://seerr.example.com" };
    mockLoginWithApiKey.mockReset();
    mockLoginWithApiKey.mockResolvedValue({ id: 7 });
    store.set(userAtom, { Id: "user-1", Name: "alice" } as never);
    mockQuickConnectEnabled.mockReset();
    mockQuickConnectEnabled.mockResolvedValue(false);
    mockSignInWithQuickConnect.mockReset();
    mockLogin.mockReset();
    mockSetSeerrUser.mockReset();
    mockToastError.mockReset();
    // A Seerr older than 3.4.0, or one whose Quick Connect failed: no
    // session, and nothing thrown.
    mockSignInWithQuickConnect.mockResolvedValue(undefined);
    mockLogin.mockResolvedValue({ id: 7 });
  });

  // Off stops the sign-ins nobody asked for, not this one.
  test("signs in by hand with the automatic sign-in off", async () => {
    mockAutoLogin = false;
    await renderForm();

    await fireEvent.changeText(
      await screen.findByPlaceholderText(PASSWORD),
      "secret",
    );
    await fireEvent.press(screen.getByText(LOGIN));

    await waitFor(() =>
      expect(mockSetSeerrUser).toHaveBeenCalledWith({ id: 7 }),
    );
  });

  // The app would otherwise act in Seerr as the previous account.
  test("does not hand the session over when the account changes meanwhile", async () => {
    mockLogin.mockImplementation(async () => {
      store.set(userAtom, { Id: "user-2", Name: "bob" } as never);
      return { id: 7 };
    });
    await renderForm();

    await fireEvent.changeText(
      await screen.findByPlaceholderText(PASSWORD),
      "secret",
    );
    await fireEvent.press(screen.getByText(LOGIN));

    await waitFor(() => expect(mockLogin).toHaveBeenCalled());
    await act(async () => {});
    expect(mockSetSeerrUser).not.toHaveBeenCalled();
    // Nor is the next account told of a sign-in it did not ask for.
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("does not hand the session over when the plugin pins another Seerr meanwhile", async () => {
    const { promise, resolve } = Promise.withResolvers<{ id: number }>();
    mockLogin.mockReturnValue(promise);
    const view = await renderForm();
    await fireEvent.changeText(
      await screen.findByPlaceholderText(PASSWORD),
      "secret",
    );
    await fireEvent.press(screen.getByText(LOGIN));
    await waitFor(() => expect(mockLogin).toHaveBeenCalled());

    mockStored = { seerrServerUrl: "https://moved.example.com" };
    mockPlugin = {
      seerrServerUrl: { locked: true, value: "https://moved.example.com" },
    };
    await view.rerender(formTree());
    await act(async () => resolve({ id: 7 }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(FAILED));
    expect(mockSetSeerrUser).not.toHaveBeenCalled();
  });

  // With Quick Connect on, the form says no password is needed and shows no
  // field for one. When Quick Connect then did not sign in, it posted the
  // empty field all the same: Seerr hands that to Jellyfin as a login for
  // the user's account, which fails and counts towards the account's
  // lockout. Four of the events in REACT-NATIVE-78 and -79 are that post,
  // from a Seerr older than 3.4.0; why Seerr answered it with a 500 and not
  // Jellyfin's 401 is not known.
  test("does not post a password the form never asked for", async () => {
    mockQuickConnectEnabled.mockResolvedValue(true);
    await renderForm();
    await screen.findByText(NO_PASSWORD_NEEDED);
    expect(screen.queryByPlaceholderText(PASSWORD)).toBeNull();

    await fireEvent.press(screen.getByText(LOGIN));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(FAILED));
    expect(mockSignInWithQuickConnect).toHaveBeenCalledTimes(1);
    expect(mockLogin).not.toHaveBeenCalled();
    // The way in that is left: the field, now that it is known to be needed.
    await screen.findByPlaceholderText(PASSWORD);
  });

  // A Jellyfin account can have no password, and for it the empty field is
  // the only sign-in a Seerr without Quick Connect has.
  test("posts the field once it is on screen, even empty", async () => {
    mockQuickConnectEnabled.mockResolvedValue(true);
    await renderForm();
    await screen.findByText(NO_PASSWORD_NEEDED);
    await fireEvent.press(screen.getByText(LOGIN));
    await screen.findByPlaceholderText(PASSWORD);

    await fireEvent.press(screen.getByText(LOGIN));

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith("alice", ""));
    await waitFor(() =>
      expect(mockSetSeerrUser).toHaveBeenCalledWith({ id: 7 }),
    );
  });

  test("posts what was typed where Quick Connect is off", async () => {
    mockQuickConnectEnabled.mockResolvedValue(false);
    await renderForm();
    await fireEvent.changeText(
      await screen.findByPlaceholderText(PASSWORD),
      "hunter2",
    );

    await fireEvent.press(screen.getByText(LOGIN));

    await waitFor(() =>
      expect(mockLogin).toHaveBeenCalledWith("alice", "hunter2"),
    );
  });

  // The key the plugin gives opens the whole of the admin's Seerr.
  describe("with a key from the plugin", () => {
    const OWN = "https://own-seerr.example.com";
    const keysGiven = () =>
      jest.mocked(SeerrApi).mock.calls.map(([url, , key]) => [url, key]);
    const pluginGives = (locked: boolean) => {
      mockPlugin = {
        seerrServerUrl: { locked: false, value: "https://seerr.example.com" },
        seerrApiKey: { locked, value: "admin-key" },
      };
    };

    test.each([true, false])(
      "connects to the plugin's Seerr with it (locked: %p)",
      async (locked) => {
        pluginGives(locked);
        mockStored = {
          seerrServerUrl: "https://seerr.example.com/",
          seerrApiKey: "admin-key",
        };
        await renderForm();

        await fireEvent.press(await screen.findByText(CONNECT));

        await waitFor(() =>
          expect(mockLoginWithApiKey).toHaveBeenCalledWith("user-1"),
        );
        expect(keysGiven()).toEqual([
          ["https://seerr.example.com/", "admin-key"],
        ]);
        // Applied from the plugin at each read. A copy among the user's
        // settings would outlive it there, and pass for a key of their own.
        await waitFor(() =>
          expect(mockUpdateSettings).toHaveBeenCalledWith({
            seerrServerUrl: "https://seerr.example.com/",
            seerrApiKey: undefined,
          }),
        );
      },
    );

    // The password, asked for and typed, is the way in there. A locked key hid
    // its field.
    test.each([true, false])(
      "signs in to the user's own Seerr without it (locked: %p)",
      async (locked) => {
        pluginGives(locked);
        mockStored = { seerrServerUrl: OWN, seerrApiKey: "admin-key" };
        await renderForm();

        await fireEvent.changeText(
          await screen.findByPlaceholderText(PASSWORD),
          "secret",
        );
        await fireEvent.press(screen.getByText(LOGIN));

        await waitFor(() =>
          expect(mockLogin).toHaveBeenCalledWith("alice", "secret"),
        );
        expect(keysGiven()).toEqual([[OWN, undefined]]);
        await waitFor(() =>
          expect(mockUpdateSettings).toHaveBeenCalledWith({
            seerrServerUrl: OWN,
            seerrApiKey: undefined,
          }),
        );
      },
    );

    // It comes up while the address is being typed: taking the focus then would
    // send the rest of the address into the password.
    test("leaves the focus alone when the password field comes up for a locked key", async () => {
      pluginGives(true);
      mockStored = { seerrServerUrl: OWN, seerrApiKey: "admin-key" };
      await renderForm();

      const field = await screen.findByPlaceholderText(PASSWORD);
      expect(field.props.autoFocus).not.toBe(true);
    });

    test("does not fill the key field in with it for the user's own Seerr", async () => {
      pluginGives(false);
      mockStored = { seerrServerUrl: OWN, seerrApiKey: "admin-key" };
      await renderForm();

      expect((await screen.findByPlaceholderText(API_KEY)).props.value).toBe(
        "",
      );
    });

    test("connects to the user's own Seerr with the key they type", async () => {
      pluginGives(false);
      mockStored = { seerrServerUrl: OWN, seerrApiKey: "admin-key" };
      await renderForm();

      await fireEvent.changeText(
        await screen.findByPlaceholderText(API_KEY),
        "my-key",
      );
      await fireEvent.press(await screen.findByText(CONNECT));

      await waitFor(() =>
        expect(mockLoginWithApiKey).toHaveBeenCalledWith("user-1"),
      );
      expect(keysGiven()).toEqual([[OWN, "my-key"]]);
      await waitFor(() =>
        expect(mockUpdateSettings).toHaveBeenCalledWith({
          seerrServerUrl: OWN,
          seerrApiKey: "my-key",
        }),
      );
    });
  });
});

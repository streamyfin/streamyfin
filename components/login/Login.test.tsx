import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AxiosError, type AxiosResponse } from "axios";
import { getDefaultStore } from "jotai";
import type React from "react";
import { Alert } from "react-native";
import { type ToastAction, toast } from "sonner-native";
import { QUICK_CONNECT_BROWSER_REOPEN_DELAY_MS } from "@/constants/QuickConnect";
import type { QuickConnectStatus } from "@/hooks/useQuickConnect";
import {
  apiAtom,
  pendingAccountSaveAtom,
  userAtom,
} from "@/providers/JellyfinProvider";
import {
  appStateRemovalCount,
  emitAppState,
  stubReactNative,
} from "@/test-utils/reactNative";
import { markExpectedError } from "@/utils/errors";
import {
  checkJellyfinServer,
  HttpNotTriedError,
  RedirectedElsewhereError,
} from "@/utils/jellyfin/checkServer";
import { Login } from "./Login";

const mockStopPolling = jest.fn();
const mockJellyfin = {
  setServer: jest.fn(),
  login: jest.fn(),
  removeServer: jest.fn(),
  initiateQuickConnect: jest.fn(async () => "123456"),
  isQuickConnectApproved: jest.fn<Promise<boolean | undefined>, []>(),
  // As the provider does: stopping resets the status.
  stopQuickConnectPolling: () => {
    mockJellyfin.quickConnectStatus = "idle";
    mockStopPolling();
  },
  quickConnectStatus: "waiting" as QuickConnectStatus,
  loginWithSavedCredential: jest.fn(),
  loginWithPassword: jest.fn(),
};
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "https://media.example.com" }),
    userAtom: atom(null),
    pendingAccountSaveAtom: atom(null),
    useJellyfin: () => mockJellyfin,
  };
});
jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: (props: { name: string }) => MockIcon(props),
}));
const MockIcon = ({ name }: { name: string }) => {
  const { Text } = jest.requireActual("react-native");
  return <Text>{name}</Text>;
};
type CodeModalProps = {
  code: string | null;
  onClose: () => void;
  onNewCode: () => void;
};
jest.mock("@/components/login/QuickConnectCodeModal", () => ({
  QuickConnectCodeModal: (props: CodeModalProps) => MockCodeModal(props),
}));
/** The sheet's latest props, to call a handler without waiting for it. */
let mockCodeModalProps: CodeModalProps | null = null;
const MockCodeModal = (props: CodeModalProps) => {
  mockCodeModalProps = props;
  const { code, onClose, onNewCode } = props;
  const { Pressable, Text } = jest.requireActual("react-native");
  return code ? (
    <>
      <Pressable onPress={onClose}>
        <Text>close code</Text>
      </Pressable>
      <Pressable onPress={onNewCode}>
        <Text>new code</Text>
      </Pressable>
    </>
  ) : null;
};
type ButtonProps = {
  children: React.ReactNode;
  testID?: string;
  onPress?: () => void;
  disabled?: boolean;
  loading?: boolean;
};
jest.mock("@/components/Button", () => ({
  // Presses are dropped while disabled or loading, as the real Button does.
  Button: ({ children, onPress, disabled, loading, testID }: ButtonProps) => {
    const { Pressable, Text } = jest.requireActual("react-native");
    return (
      <Pressable
        testID={testID}
        onPress={() => !disabled && !loading && onPress?.()}
      >
        <Text>{children}</Text>
      </Pressable>
    );
  },
}));
jest.mock("@/components/common/Input", () => ({
  Input: (props: object) => {
    const { TextInput } = jest.requireActual("react-native");
    return <TextInput {...props} />;
  },
}));
jest.mock("@/components/JellyfinServerDiscovery", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/PreviousServersList", () => ({
  // One saved server to pick, or to add an account on, as from the list.
  PreviousServersList: ({
    onServerSelect,
    onAddAccount,
    onQuickLogin,
  }: {
    onServerSelect: (server: { address: string }) => void;
    onAddAccount: (server: { address: string }) => void;
    onQuickLogin: (serverUrl: string, userId: string) => void;
  }) => {
    const { Pressable, Text } = jest.requireActual("react-native");
    const server = { address: "https://other.example.com" };
    return (
      <>
        <Pressable onPress={() => onServerSelect(server)}>
          <Text>saved server</Text>
        </Pressable>
        <Pressable onPress={() => onAddAccount(server)}>
          <Text>add account</Text>
        </Pressable>
        <Pressable onPress={() => onQuickLogin(server.address, "bob")}>
          <Text>saved account</Text>
        </Pressable>
      </>
    );
  },
}));
jest.mock("@/components/settings/CustomHeaderSheet", () => ({
  CustomHeaderSheet: () => null,
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: () => {}, hideModal: () => {} }),
}));
jest.mock("@/utils/jellyfin/checkServer", () => ({
  checkJellyfinServer: jest.fn(),
  ServerTooOldError: class extends Error {},
  HttpNotTriedError: class extends Error {},
  HeaderNotSentError: class extends Error {},
  RedirectedElsewhereError: class extends Error {},
}));
/** The params of the link the login screen was opened with, none by default. */
let mockLinkParams: Record<string, string | string[]> = {};
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useLocalSearchParams: () => mockLinkParams,
}));
const mockOpenBrowser = jest.fn(
  async (_url: string): Promise<{ type: string }> => ({ type: "cancel" }),
);
const mockDismissBrowser = jest.fn(async () => ({ type: "dismiss" }));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: (url: string) => mockOpenBrowser(url),
  dismissBrowser: () => mockDismissBrowser(),
}));

describe("Login Quick Connect", () => {
  beforeEach(() => {
    mockJellyfin.quickConnectStatus = "waiting";
    getDefaultStore().set(userAtom as never, null as never);
    getDefaultStore().set(pendingAccountSaveAtom as never, null as never);
  });

  test("keeps polling after the code sheet is closed", async () => {
    await render(<Login />);
    await fireEvent.press(screen.getByText("save_account.save_for_later"));
    await act(async () => {
      await fireEvent.press(screen.getByText("cellphone-lock"));
    });
    mockStopPolling.mockClear();

    await fireEvent.press(screen.getByText("close code"));

    expect(mockStopPolling).not.toHaveBeenCalled();
    expect(screen.queryByText("close code")).toBeNull();
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });
    expect(getDefaultStore().get(pendingAccountSaveAtom)).toEqual({
      serverName: "",
    });
  });

  test.each(["expired", "disabled"] as const)(
    "forgets the Quick Connect save intent when the request is %s",
    async (status) => {
      const view = await render(<Login />);
      await fireEvent.press(screen.getByText("save_account.save_for_later"));
      await act(async () => {
        await fireEvent.press(screen.getByText("cellphone-lock"));
      });
      mockJellyfin.quickConnectStatus = status;
      await view.rerender(<Login />);

      // A later password login must follow its own save-account flow.
      await act(async () => {
        getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
      });
      expect(getDefaultStore().get(pendingAccountSaveAtom)).toBeNull();
    },
  );

  // The user walked away from that code: it must not reopen the sheet, keep
  // polling, or carry the save intent into a later sign-in.
  test("drops a new code asked for from a sheet closed before it arrived", async () => {
    await render(<Login />);
    await act(async () => {
      await fireEvent.press(screen.getByText("cellphone-lock"));
    });
    let resolveCode: (code: string) => void = () => {};
    mockJellyfin.initiateQuickConnect.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveCode = resolve;
        }),
    );

    // The handler waits for the new code, so it is not awaited here; it sets
    // no state before the code arrives.
    const asked = mockCodeModalProps?.onNewCode() as unknown as Promise<void>;
    // A second press while the first is on its way asks for nothing more.
    await act(async () => {
      await (mockCodeModalProps?.onNewCode() as unknown as Promise<void>);
    });
    mockStopPolling.mockClear();
    await fireEvent.press(screen.getByText("close code"));
    await act(async () => {
      resolveCode("654321");
      await asked;
    });

    expect(screen.queryByText("close code")).toBeNull();
    expect(mockStopPolling).toHaveBeenCalled();
    expect(mockJellyfin.initiateQuickConnect).toHaveBeenCalledTimes(2);
  });

  test("says which header was not sent rather than that Quick Connect is off", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockJellyfin.initiateQuickConnect.mockRejectedValueOnce(
      markExpectedError(new Error("X-Gateway was not sent")),
    );
    await render(<Login />);

    await act(async () => {
      await fireEvent.press(screen.getByText("cellphone-lock"));
    });

    expect(alert).toHaveBeenCalledWith(
      "login.error_title",
      "X-Gateway was not sent",
    );
    alert.mockRestore();
  });

  // As the TV does: Jellyfin refuses to start one with a 401 while it is off.
  test("says Quick Connect is off when the server will not start it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockJellyfin.initiateQuickConnect.mockRejectedValueOnce(
      new AxiosError(
        "Request failed with status code 401",
        "ERR_BAD_REQUEST",
        undefined,
        undefined,
        { status: 401 } as AxiosResponse,
      ),
    );
    await render(<Login />);

    await act(async () => {
      await fireEvent.press(screen.getByText("cellphone-lock"));
    });

    expect(alert).toHaveBeenCalledWith(
      "login.error_title",
      "companion_login.error_quick_connect_disabled",
    );
    alert.mockRestore();
  });
});

describe("Login with browser", () => {
  const codePage = "https://media.example.com/web/#/quickconnect?code=123456";
  const pressLoginWithBrowser = () =>
    act(async () => {
      fireEvent.press(screen.getByText("login.login_with_browser"));
    });
  const waitBeforeReopening = () =>
    act(async () => {
      jest.advanceTimersByTime(QUICK_CONNECT_BROWSER_REOPEN_DELAY_MS);
    });

  beforeEach(() => {
    jest.useFakeTimers();
    mockJellyfin.quickConnectStatus = "waiting";
    mockJellyfin.isQuickConnectApproved.mockResolvedValue(false);
    mockOpenBrowser.mockResolvedValue({ type: "cancel" });
    getDefaultStore().set(userAtom as never, null as never);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("opens the server's Quick Connect page with the code filled in", async () => {
    mockOpenBrowser.mockResolvedValueOnce({ type: "dismiss" });
    await render(<Login />);

    await pressLoginWithBrowser();

    expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
    expect(mockOpenBrowser).toHaveBeenCalledWith(codePage);
    // The code is approved in the browser, so no sheet shows it.
    expect(screen.queryByText("close code")).toBeNull();
  });

  // SSO plugins land on Jellyfin's home page after signing in, so the code
  // page is gone by the time the browser is closed.
  test("opens the code page once more when it is closed before the approval", async () => {
    mockOpenBrowser
      .mockResolvedValueOnce({ type: "cancel" })
      .mockResolvedValueOnce({ type: "dismiss" });
    await render(<Login />);
    await pressLoginWithBrowser();

    // Not right away: iOS reports the close while the browser is still
    // animating away, and one presented then never shows.
    expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
    await waitBeforeReopening();

    expect(mockOpenBrowser).toHaveBeenCalledTimes(2);
    expect(mockOpenBrowser).toHaveBeenLastCalledWith(codePage);
  });

  // Closed again, the user may have given up, so it must not loop.
  test("asks before opening it again a second time", async () => {
    await render(<Login />);
    await pressLoginWithBrowser();
    await waitBeforeReopening();
    await waitBeforeReopening();

    expect(mockOpenBrowser).toHaveBeenCalledTimes(2);
    const [message, options] = jest.mocked(toast.info).mock.calls[0];
    expect(message).toBe("login.browser_not_finished");
    const action = options?.action as ToastAction;

    await act(async () => {
      action.onClick();
    });

    expect(mockOpenBrowser).toHaveBeenCalledTimes(3);
    expect(mockOpenBrowser).toHaveBeenLastCalledWith(codePage);
  });

  test("does not open it again when the code goes through during the wait", async () => {
    const view = await render(<Login />);
    await pressLoginWithBrowser();

    mockJellyfin.quickConnectStatus = "signed-in";
    await view.rerender(<Login />);
    await waitBeforeReopening();

    expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
  });

  test("does not open it again after leaving the login screen", async () => {
    const view = await render(<Login />);
    await pressLoginWithBrowser();

    await view.unmount();
    await waitBeforeReopening();

    expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
  });

  test("does not continue with a code that is no longer waiting", async () => {
    const view = await render(<Login />);
    await pressLoginWithBrowser();
    await waitBeforeReopening();
    await waitBeforeReopening();
    const [, options] = jest.mocked(toast.info).mock.calls[0];
    const action = options?.action as ToastAction;

    mockJellyfin.quickConnectStatus = "expired";
    await view.rerender(<Login />);
    await act(async () => {
      action.onClick();
    });

    expect(mockOpenBrowser).toHaveBeenCalledTimes(2);
  });

  test("closes the browser once the code signed the user in", async () => {
    mockOpenBrowser.mockReturnValueOnce(new Promise(() => {}));
    await render(<Login />);
    await pressLoginWithBrowser();

    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });

    expect(mockDismissBrowser).toHaveBeenCalledTimes(1);
  });

  // Android's browser call returns right away, so the app coming back to the
  // front stands in for the browser closing.
  describe("on Android", () => {
    const leaveAndComeBack = () =>
      act(async () => {
        emitAppState("background");
        emitAppState("active");
      });

    beforeEach(() => {
      stubReactNative({ OS: "android" });
      mockOpenBrowser.mockResolvedValue({ type: "opened" });
    });

    afterEach(() => {
      stubReactNative();
    });

    test("opens the code page again when the app comes back before the approval", async () => {
      await render(<Login />);
      await pressLoginWithBrowser();

      await leaveAndComeBack();
      await waitBeforeReopening();

      expect(mockOpenBrowser).toHaveBeenCalledTimes(2);
      expect(mockOpenBrowser).toHaveBeenLastCalledWith(codePage);
    });

    // A poll can take far longer than the wait, so its answer may still be on
    // its way: the server is asked again, and a late approval keeps it closed.
    test("does not open it again when the server approves late", async () => {
      let answer!: (approved: boolean) => void;
      mockJellyfin.isQuickConnectApproved.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await render(<Login />);
      await pressLoginWithBrowser();

      await leaveAndComeBack();
      await waitBeforeReopening();
      await act(async () => answer(true));

      expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
    });

    test("reports a browser that fails to open from Continue", async () => {
      await render(<Login />);
      await pressLoginWithBrowser();
      await leaveAndComeBack();
      await waitBeforeReopening();
      await leaveAndComeBack();
      await waitBeforeReopening();
      const [, options] = jest.mocked(toast.info).mock.calls[0];
      const action = options?.action as ToastAction;

      mockOpenBrowser.mockRejectedValueOnce(new Error("No browser"));
      await act(async () => {
        action.onClick();
      });

      expect(toast.error).toHaveBeenCalledWith(
        "custom_links.could_not_open_link",
      );
      // Each of the three opens let go of its wait for the app to come back.
      expect(appStateRemovalCount()).toBe(3);
    });

    test("stops waiting for the app to come back once login is left", async () => {
      const view = await render(<Login />);
      await pressLoginWithBrowser();

      await view.unmount();

      expect(appStateRemovalCount()).toBe(1);
    });

    // Timers pause while the app is in the background, so the approval is
    // seen only after coming back, during the wait.
    test("does not open it again when the app comes back after the approval", async () => {
      const view = await render(<Login />);
      await pressLoginWithBrowser();

      await leaveAndComeBack();
      mockJellyfin.quickConnectStatus = "authenticating";
      await view.rerender(<Login />);
      await waitBeforeReopening();

      expect(mockOpenBrowser).toHaveBeenCalledTimes(1);
    });
  });
});

describe("Login with a password", () => {
  beforeEach(() => {
    getDefaultStore().set(userAtom as never, null as never);
  });

  test("signs in only once a username is typed", async () => {
    await render(<Login />);

    await fireEvent.press(screen.getByText("login.login_button"));
    expect(mockJellyfin.login).not.toHaveBeenCalled();

    await fireEvent.changeText(
      screen.getByPlaceholderText("login.username_placeholder"),
      "alice",
    );
    await fireEvent.changeText(
      screen.getByPlaceholderText("login.password_placeholder"),
      "secret",
    );
    await act(async () => {
      await fireEvent.press(screen.getByText("login.login_button"));
    });

    expect(mockJellyfin.login).toHaveBeenCalledTimes(1);
    expect(mockJellyfin.login.mock.calls[0].slice(0, 2)).toEqual([
      "alice",
      "secret",
    ]);
  });

  test("does not sign in with a username made of spaces", async () => {
    await render(<Login />);

    await fireEvent.changeText(
      screen.getByPlaceholderText("login.username_placeholder"),
      "   ",
    );
    await fireEvent.press(screen.getByText("login.login_button"));

    expect(mockJellyfin.login).not.toHaveBeenCalled();
  });
});

describe("Login server address", () => {
  const store = getDefaultStore();
  const connected = store.get(apiAtom);
  beforeEach(() => {
    store.set(userAtom as never, null as never);
    store.set(apiAtom as never, null as never);
  });
  afterEach(() => {
    store.set(apiAtom as never, connected as never);
    jest.restoreAllMocks();
  });

  test("says how to use http when it was left out to protect the headers", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest
      .mocked(checkJellyfinServer)
      .mockRejectedValueOnce(new HttpNotTriedError());
    await render(<Login />);

    await fireEvent.changeText(
      screen.getByPlaceholderText("server.server_url_placeholder"),
      "media.example.com",
    );
    await act(async () => {
      await fireEvent.press(screen.getByText("server.connect_button"));
    });

    expect(alert.mock.calls).toEqual([
      ["login.connection_failed", "login.https_answered_http_not_tried"],
    ]);
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("says where the address redirects when no server answers there", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest
      .mocked(checkJellyfinServer)
      .mockRejectedValueOnce(
        new RedirectedElsewhereError("https://www.media.example.com"),
      );
    await render(<Login />);

    await fireEvent.changeText(
      screen.getByPlaceholderText("server.server_url_placeholder"),
      "media.example.com",
    );
    await act(async () => {
      await fireEvent.press(screen.getByText("server.connect_button"));
    });

    expect(alert.mock.calls).toEqual([
      ["login.connection_failed", "login.address_redirects_elsewhere"],
    ]);
  });
});

// #2494: an admin sends streamyfin://login?server=… so a new user does not
// type the address. The link connects as the Connect button does, through the
// server check, which also adds the protocol a bare domain lacks.
describe("Login link", () => {
  const checkServer = jest.requireMock("@/utils/jellyfin/checkServer")
    .checkJellyfinServer as jest.Mock;

  beforeEach(() => {
    mockLinkParams = {};
    checkServer.mockReset();
    mockJellyfin.setServer.mockReset();
    mockJellyfin.login.mockReset();
    mockJellyfin.removeServer.mockClear();
    getDefaultStore().set(userAtom as never, null as never);
    getDefaultStore().set(
      apiAtom as never,
      { basePath: "https://media.example.com" } as never,
    );
  });

  test("connects to the server the link names", async () => {
    mockLinkParams = { server: "jellyfin.example.com" };
    checkServer.mockResolvedValue({
      url: "https://jellyfin.example.com",
      name: "Home",
    });

    await act(async () => {
      await render(<Login />);
    });

    expect(checkServer).toHaveBeenCalledWith(
      "jellyfin.example.com",
      undefined,
      undefined,
      { isWanted: expect.any(Function), typedFirst: true },
    );
    expect(mockJellyfin.setServer).toHaveBeenCalledWith({
      address: "https://jellyfin.example.com",
    });
  });

  test("takes apiUrl, the older name, the same way", async () => {
    mockLinkParams = { apiUrl: "jellyfin.example.com/" };
    checkServer.mockResolvedValue({
      url: "https://jellyfin.example.com",
      name: "Home",
    });

    await act(async () => {
      await render(<Login />);
    });

    expect(checkServer).toHaveBeenCalledWith(
      "jellyfin.example.com",
      undefined,
      undefined,
      { isWanted: expect.any(Function), typedFirst: true },
    );
    expect(mockJellyfin.setServer).toHaveBeenCalledWith({
      address: "https://jellyfin.example.com",
    });
  });

  test("prefers server when the link holds both", async () => {
    mockLinkParams = { server: "new.example.com", apiUrl: "old.example.com" };
    checkServer.mockResolvedValue({ url: "https://new.example.com", name: "" });

    await act(async () => {
      await render(<Login />);
    });

    expect(checkServer).toHaveBeenCalledTimes(1);
    expect(checkServer).toHaveBeenCalledWith(
      "new.example.com",
      undefined,
      undefined,
      { isWanted: expect.any(Function), typedFirst: true },
    );
  });

  test("says it could not connect, and keeps the server it had", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockLinkParams = { server: "typo.example.com" };
    checkServer.mockResolvedValue(undefined);

    await act(async () => {
      await render(<Login />);
    });

    expect(alert).toHaveBeenCalledWith(
      "login.connection_failed",
      "login.could_not_connect_to_server",
    );
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  // A link opened while the app runs reaches a screen already on, whose field
  // started empty. The address goes in it, to correct when nothing answered.
  test("writes the server of a link that arrives later in the field", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    checkServer.mockResolvedValue(undefined);

    const view = await render(<Login />);
    mockLinkParams = { server: "typo.example.com" };
    await act(async () => {
      await view.rerender(<Login />);
    });

    expect(screen.getByTestId("login-server-url").props.value).toBe(
      "typo.example.com",
    );
    alert.mockRestore();
  });

  // What was typed for one server must not wait in another one's form.
  test("empties the sign-in fields when the link holds no credentials", async () => {
    checkServer.mockResolvedValue({
      url: "https://jellyfin.example.com",
      name: "Home",
    });

    const view = await render(<Login />);
    await fireEvent.changeText(
      screen.getByPlaceholderText("login.password_placeholder"),
      "secret",
    );
    mockLinkParams = { server: "jellyfin.example.com" };
    await act(async () => {
      await view.rerender(<Login />);
    });

    expect(
      screen.getByPlaceholderText("login.password_placeholder").props.value,
    ).toBe("");
  });

  // The link only onboards: a user who is signed in keeps the server they
  // are on, the app takes them Home.
  test("leaves a signed-in user's server alone", async () => {
    getDefaultStore().set(userAtom as never, { Id: "alice" } as never);
    mockLinkParams = { server: "jellyfin.example.com" };
    checkServer.mockResolvedValue({
      url: "https://jellyfin.example.com",
      name: "Home",
    });

    await act(async () => {
      await render(<Login />);
    });

    expect(checkServer).not.toHaveBeenCalled();
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("connects nowhere without a link", async () => {
    await act(async () => {
      await render(<Login />);
    });

    expect(checkServer).not.toHaveBeenCalled();
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("still signs in with the username and password the link holds", async () => {
    mockLinkParams = {
      apiUrl: "jellyfin.example.com",
      username: "alice",
      password: "secret",
    };
    checkServer.mockResolvedValue({
      url: "https://jellyfin.example.com",
      name: "Home",
    });
    selectServerOnSet();

    await act(async () => {
      await render(<Login />);
    });

    expect(mockJellyfin.login).toHaveBeenCalledWith("alice", "secret", "Home");
  });

  // The credentials are for the server the link names. Another one may be
  // selected while its check runs: they must not go there.
  test("signs in only once the server the link names is connected", async () => {
    mockLinkParams = {
      server: "jellyfin.example.com",
      username: "alice",
      password: "secret",
    };
    const check = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValue(check.promise);
    selectServerOnSet();

    await act(async () => {
      await render(<Login />);
    });
    expect(mockJellyfin.login).not.toHaveBeenCalled();

    await act(async () => {
      check.resolve({ url: "https://jellyfin.example.com", name: "Home" });
    });
    expect(mockJellyfin.login).toHaveBeenCalledWith("alice", "secret", "Home");
  });

  test("sends the credentials nowhere when the server does not answer", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockLinkParams = {
      server: "typo.example.com",
      username: "alice",
      password: "secret",
    };
    checkServer.mockResolvedValue(undefined);

    await act(async () => {
      await render(<Login />);
    });

    expect(mockJellyfin.login).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  // A server selected before the link stays selected when the link fails,
  // and its sign-in form hides the field with the address to correct.
  test("leaves the server selected before a link that fails", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockLinkParams = { server: "typo.example.com" };
    checkServer.mockResolvedValue(undefined);

    await act(async () => {
      await render(<Login />);
    });

    expect(mockJellyfin.removeServer).toHaveBeenCalled();
    alert.mockRestore();
  });

  // The user may pick another server while the link's check runs: the
  // later choice counts.
  test("drops a link's check the user connected past", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValueOnce(linkCheck.promise).mockResolvedValueOnce({
      url: "https://other.example.com",
      name: "Other",
    });

    await act(async () => {
      await render(<Login />);
    });
    await act(async () => {
      await fireEvent.press(screen.getByText("saved server"));
    });
    await act(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
    });

    expect(mockJellyfin.setServer).toHaveBeenCalledTimes(1);
    expect(mockJellyfin.setServer).toHaveBeenCalledWith({
      address: "https://other.example.com",
    });
  });

  // Leaving a check behind leaves its spinner too, or Connect stays dead.
  test("frees Connect when the user leaves a link's check behind", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer
      .mockReturnValueOnce(linkCheck.promise)
      .mockResolvedValue(undefined);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});

    await act(async () => {
      await render(<Login />);
    });
    await act(async () => {
      await fireEvent.press(screen.getByText("add account"));
    });
    await act(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
    });
    await act(async () => {
      await fireEvent.press(screen.getByTestId("login-connect"));
    });

    expect(checkServer).toHaveBeenCalledTimes(2);
    alert.mockRestore();
  });

  // The server an earlier link settled on is still selected as the next
  // link arrives: its credentials wait for their own server's check.
  test("keeps a later link's credentials from the server of the one before", async () => {
    mockLinkParams = { server: "first.example.com" };
    checkServer.mockResolvedValueOnce({
      url: "https://first.example.com",
      name: "First",
    });
    selectServerOnSet();
    const serverAtLogin: (string | undefined)[] = [];
    mockJellyfin.login.mockImplementation(async () => {
      serverAtLogin.push(
        (getDefaultStore().get(apiAtom as never) as { basePath?: string })
          ?.basePath,
      );
    });

    const view = await render(<Login />);
    await act(async () => {});
    const secondCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValueOnce(secondCheck.promise);
    mockLinkParams = {
      server: "second.example.com",
      username: "alice",
      password: "secret",
    };
    await act(async () => {
      await view.rerender(<Login />);
    });
    await act(async () => {
      secondCheck.resolve({
        url: "https://second.example.com",
        name: "Second",
      });
    });

    expect(serverAtLogin).toEqual(["https://second.example.com"]);
  });

  // A sign-in another way while the link's check runs keeps its server.
  test("drops a link's check once the user is signed in", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValue(linkCheck.promise);

    await act(async () => {
      await render(<Login />);
    });
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "alice" } as never);
    });
    await act(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
    });

    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("drops a link's check once a password sign-in starts", async () => {
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValue(linkCheck.promise);
    // The link's server answers while the password is being checked.
    mockJellyfin.login.mockImplementation(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
      await Promise.resolve();
    });

    await act(async () => {
      await render(<Login />);
    });
    await fireEvent.changeText(
      screen.getByPlaceholderText("login.username_placeholder"),
      "alice",
    );
    await act(async () => {
      await fireEvent.press(screen.getByText("login.login_button"));
    });

    expect(mockJellyfin.login).toHaveBeenCalled();
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("drops a link's check once a saved account signs in", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValue(linkCheck.promise);
    // The link's server answers while the saved account signs in.
    mockJellyfin.loginWithSavedCredential.mockImplementation(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
      await Promise.resolve();
    });

    await act(async () => {
      await render(<Login />);
    });
    await act(async () => {
      await fireEvent.press(screen.getByText("saved account"));
    });

    expect(mockJellyfin.loginWithSavedCredential).toHaveBeenCalled();
    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });

  test("drops a link's check once the login screen is gone", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    mockLinkParams = { server: "slow.example.com" };
    const linkCheck = deferred<{ url: string; name: string } | undefined>();
    checkServer.mockReturnValue(linkCheck.promise);

    const view = await render(<Login />);
    await act(async () => {
      await view.unmount();
    });
    await act(async () => {
      linkCheck.resolve({ url: "https://slow.example.com", name: "Slow" });
    });

    expect(mockJellyfin.setServer).not.toHaveBeenCalled();
  });
});

/** setServer selects the server, as the provider's does. */
const selectServerOnSet = () =>
  mockJellyfin.setServer.mockImplementation(
    async ({ address }: { address: string }) => {
      getDefaultStore().set(apiAtom as never, { basePath: address } as never);
    },
  );

/** A promise the test settles when it chooses. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

// The row had no role: a screen reader found an unnamed switch inside it.
test("the save account row is a named switch that a press turns on", async () => {
  // The sign-in form shows for a server already set, which other tests change.
  getDefaultStore().set(
    apiAtom as never,
    { basePath: "https://media.example.com" } as never,
  );
  await render(<Login />);
  const row = () =>
    screen.getByRole("switch", { name: "save_account.save_for_later" });
  expect(row()).not.toBeChecked();

  await fireEvent.press(row());

  expect(row()).toBeChecked();
});

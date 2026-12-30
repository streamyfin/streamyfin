import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AxiosError, type AxiosResponse } from "axios";
import { getDefaultStore } from "jotai";
import { Alert, Pressable, StyleSheet, Text } from "react-native";
import { toast } from "sonner-native";
import { TVLogin } from "@/components/login/TVLogin";
import {
  QUICK_CONNECT_CODE_LIFETIME_MS,
  QUICK_CONNECT_REQUEST_TIMEOUT_MS,
} from "@/constants/QuickConnect";
import type { QuickConnectStatus } from "@/hooks/useQuickConnect";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { pressTVBack } from "@/test-utils/tvBackPress";
import type { CustomHeader } from "@/utils/customHeaders/types";
import { markExpectedError } from "@/utils/errors";
import type {
  SavedServer,
  SavedServerAccount,
} from "@/utils/secureCredentials";

const mockInitiateQuickConnect = jest.fn(async () => "123456");
const mockStopQuickConnectPolling = jest.fn();
const mockSaveCurrentAccount = jest.fn(async (_options: unknown) => {});
type PublicInfoResponse = { data: { Id?: string } | null };
const mockPublicInfo = jest.fn(
  async (_options?: unknown): Promise<PublicInfoResponse> => ({
    data: { Id: "server-1" },
  }),
);
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getSystemApi: () => ({
    getPublicSystemInfo: (options?: unknown) => mockPublicInfo(options),
  }),
}));
// Stable, like the provider's own callbacks: TVLogin's cleanup effect keys on
// stopQuickConnectPolling.
const mockJellyfin = {
  setServer: jest.fn(),
  login: jest.fn(),
  removeServer: jest.fn(),
  quickConnectStatus: "waiting" as QuickConnectStatus,
  initiateQuickConnect: async () => {
    const code = await mockInitiateQuickConnect();
    if (code) mockJellyfin.quickConnectStatus = "waiting";
    return code;
  },
  // As the provider does: stopping resets the status.
  stopQuickConnectPolling: () => {
    mockJellyfin.quickConnectStatus = "idle";
    mockStopQuickConnectPolling();
  },
  loginWithSavedCredential: jest.fn(),
  loginWithPassword: jest.fn(),
  saveCurrentAccount: (options: unknown) => mockSaveCurrentAccount(options),
};
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://jellyfin.local:8096" }),
    userAtom: atom(null),
    useJellyfin: () => mockJellyfin,
  };
});
// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, heading: 28 }),
}));
// The real button's focus animation pulls in the settings atom and, through
// it, Reanimated.
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: (props: { onPress: () => void; children: React.ReactNode }) =>
    MockTVButton(props),
}));
const MockTVButton = (props: {
  onPress: () => void;
  children: React.ReactNode;
}) => <Pressable onPress={props.onPress}>{props.children}</Pressable>;
// The QR code itself is native SVG; what matters is the address it carries.
jest.mock("react-native-qrcode-svg", () => ({
  __esModule: true,
  default: (props: { value: string }) => MockQRCode(props),
}));
const MockQRCode = (props: { value: string }) => <Text>{props.value}</Text>;
/** The form's "save account" switch, read when Quick Connect is pressed. */
let mockSaveAccount = false;
type AddUserFormProps = {
  onQuickConnect: (saveAccount: boolean) => void;
  onBack: () => void;
};
jest.mock("@/components/login/TVAddUserForm", () => ({
  TVAddUserForm: (props: AddUserFormProps) => MockAddUserForm(props),
}));
const MockAddUserForm = (props: AddUserFormProps) => (
  <>
    <Pressable onPress={() => props.onQuickConnect(mockSaveAccount)}>
      <Text>add user form</Text>
    </Pressable>
    <Pressable onPress={props.onBack}>
      <Text>leave the form</Text>
    </Pressable>
  </>
);
type SaveModalProps = {
  visible: boolean;
  username: string;
  allowPassword?: boolean;
  onSave: (securityType: string, pinCode?: string) => void;
};
const mockToastError = jest.mocked(toast.error);
jest.mock("@/components/login/TVSaveAccountModal", () => ({
  TVSaveAccountModal: (props: SaveModalProps) => MockSaveAccountModal(props),
}));
const MockSaveAccountModal = (props: SaveModalProps) =>
  props.visible ? (
    <>
      <Text>{props.username}</Text>
      {props.allowPassword === false && <Text>no password option</Text>}
      <Pressable onPress={() => props.onSave("pin", "1234")}>
        <Text>protect with a PIN</Text>
      </Pressable>
    </>
  ) : null;
jest.mock("@/components/login/TVPINEntryModal", () => ({
  TVPINEntryModal: () => null,
}));
type PasswordModalProps = {
  visible: boolean;
  onSubmit: (password: string) => Promise<void>;
};
jest.mock("@/components/login/TVPasswordEntryModal", () => ({
  TVPasswordEntryModal: (props: PasswordModalProps) => MockPasswordModal(props),
}));
const MockPasswordModal = (props: PasswordModalProps) =>
  props.visible ? (
    <Pressable onPress={() => props.onSubmit("secret")}>
      <Text>submit the password</Text>
    </Pressable>
  ) : null;
type ServerSelectionProps = {
  onAddServer: () => void;
  onServerSelect: (server: SavedServer) => void;
};
jest.mock("@/components/login/TVServerSelectionScreen", () => ({
  TVServerSelectionScreen: (props: ServerSelectionProps) =>
    MockServerSelection(props),
}));
const MockServerSelection = (props: ServerSelectionProps) => (
  <>
    <Pressable onPress={props.onAddServer}>
      <Text>add server</Text>
    </Pressable>
    <Pressable
      onPress={() =>
        props.onServerSelect({
          address: "https://media.example.com",
          accounts: [],
        })
      }
    >
      <Text>saved server</Text>
    </Pressable>
  </>
);
type UserSelectionProps = { onUserSelect: (user: SavedServerAccount) => void };
jest.mock("@/components/login/TVUserSelectionScreen", () => ({
  TVUserSelectionScreen: (props: UserSelectionProps) =>
    MockUserSelection(props),
}));
const MockUserSelection = (props: UserSelectionProps) => (
  <Pressable
    onPress={() =>
      props.onUserSelect({
        userId: "user-1",
        username: "someone",
        securityType: "password",
        savedAt: 1,
      })
    }
  >
    <Text>account with a password</Text>
  </Pressable>
);
type ConnectProps = {
  onConnect: (url: string, headers?: CustomHeader[]) => Promise<void>;
};
jest.mock("@/components/login/TVAddServerForm", () => ({
  TVAddServerForm: (props: ConnectProps) => MockAddServerForm(props),
}));
const MockAddServerForm = (props: ConnectProps) => (
  <Pressable
    onPress={() =>
      props.onConnect("media.example.com", [
        { key: "X-Proxy-Secret", value: "abc", enabled: true },
      ])
    }
  >
    <Text>connect</Text>
  </Pressable>
);

describe("TVLogin", () => {
  beforeEach(() => {
    mockInitiateQuickConnect.mockImplementation(async () => "123456");
    mockStopQuickConnectPolling.mockReset();
    mockSaveCurrentAccount.mockReset();
    mockSaveCurrentAccount.mockImplementation(async () => {});
    mockPublicInfo.mockReset();
    mockPublicInfo.mockImplementation(async () => ({
      data: { Id: "server-1" },
    }));
    mockToastError.mockClear();
    mockJellyfin.quickConnectStatus = "waiting";
    getDefaultStore().set(
      apiAtom as never,
      { basePath: "http://jellyfin.local:8096" } as never,
    );
    mockSaveAccount = false;
    getDefaultStore().set(userAtom as never, null as never);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const startQuickConnect = async () => {
    await act(async () => {
      await fireEvent.press(screen.getByText("add user form"));
    });
  };

  // With the real check: a proxy that refuses over https must not get the
  // headers again over http, and the user is told how to ask for http.
  test("says how to use http when it was left out to protect the headers", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const fetched = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => ({ ok: false, status: 403 }) as Response);
    await render(<TVLogin />);

    await fireEvent.press(screen.getByText("add server"));
    await act(async () => {
      await fireEvent.press(screen.getByText("connect"));
    });

    expect(fetched.mock.calls.map(([url]) => url)).toEqual([
      "https://media.example.com/System/Info/Public",
    ]);
    expect(alert.mock.calls).toEqual([
      ["login.connection_failed", "login.https_answered_http_not_tried"],
    ]);
  });

  // A gateway that wants a header the app cannot send refuses the password too.
  test.each([
    [
      "what the sign-in says went wrong",
      markExpectedError(new Error("the header X-Gateway was not sent")),
      "the header X-Gateway was not sent",
    ],
    [
      "a wrong password for any other failure",
      new Error("Request failed with status code 401"),
      "login.invalid_username_or_password",
    ],
  ])(
    "shows %s when a saved account's password is refused",
    async (_case, failure, shown) => {
      getDefaultStore().set(apiAtom as never, null as never);
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      mockJellyfin.loginWithPassword.mockRejectedValueOnce(failure);
      await render(<TVLogin />);

      await fireEvent.press(screen.getByText("saved server"));
      await fireEvent.press(screen.getByText("account with a password"));
      await fireEvent.press(screen.getByText("submit the password"));

      expect(
        alert.mock.calls.map(([title, message]) => [title, message]),
      ).toEqual([["login.connection_failed", shown]]);
    },
  );

  test("says where the address redirects when no server answers there", async () => {
    getDefaultStore().set(apiAtom as never, null as never);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        ({
          ok: false,
          status: 403,
          url: "https://www.media.example.com/System/Info/Public",
        }) as Response,
    );
    await render(<TVLogin />);

    await fireEvent.press(screen.getByText("add server"));
    await act(async () => {
      await fireEvent.press(screen.getByText("connect"));
    });

    expect(alert.mock.calls).toEqual([
      ["login.connection_failed", "login.address_redirects_elsewhere"],
    ]);
  });

  // The TV starts Quick Connect on its server and shows the code with a QR
  // code a phone approves it from. The TV then signs in by itself.
  test("shows the Quick Connect code and its QR code for the server", async () => {
    await render(<TVLogin />);
    await act(async () => {
      await fireEvent.press(screen.getByText("add user form"));
    });

    expect(mockInitiateQuickConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByText("123456")).toBeTruthy();
    // The server id lets the phone tell a TV on another server apart.
    expect(
      screen.getByText(
        "http://jellyfin.local:8096/web/#/quickconnect?code=123456&serverId=server-1",
      ),
    ).toBeTruthy();
  });

  test("bounds the server id lookup", async () => {
    await render(<TVLogin />);
    await startQuickConnect();

    expect(mockPublicInfo).toHaveBeenCalledWith({
      timeout: QUICK_CONNECT_REQUEST_TIMEOUT_MS,
    });
  });

  // The code goes up as soon as the server hands it out; the QR code encodes
  // the server id, so it spins until that answer is in.
  test("shows the code first and the QR code once the server id is in", async () => {
    let resolveInfo: (value: { data: { Id: string } }) => void = () => {};
    mockPublicInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInfo = resolve;
        }),
    );
    await render(<TVLogin />);
    await startQuickConnect();

    expect(screen.getByText("123456")).toBeTruthy();
    expect(screen.queryByText(/web\/#\/quickconnect/)).toBeNull();

    await act(async () => {
      resolveInfo({ data: { Id: "server-1" } });
    });
    expect(
      screen.getByText(
        "http://jellyfin.local:8096/web/#/quickconnect?code=123456&serverId=server-1",
      ),
    ).toBeTruthy();
  });

  test("still shows the code when the server id cannot be read", async () => {
    mockPublicInfo.mockImplementation(async () => {
      throw new Error("offline");
    });
    await render(<TVLogin />);
    await startQuickConnect();

    expect(
      screen.getByText(
        "http://jellyfin.local:8096/web/#/quickconnect?code=123456",
      ),
    ).toBeTruthy();
  });

  // Axios parses a `null` response body as null, which is an answer without
  // an id rather than a failure of the request itself.
  test("still shows the code when the server info answer is empty", async () => {
    mockPublicInfo.mockImplementation(async () => ({ data: null }));
    await render(<TVLogin />);
    await startQuickConnect();

    expect(
      screen.getByText(
        "http://jellyfin.local:8096/web/#/quickconnect?code=123456",
      ),
    ).toBeTruthy();
  });

  // Jellyfin drops a Quick Connect request after ten minutes. The TV says so
  // and offers a new code instead of showing one nobody can approve.
  test("offers a new code once the code has expired", async () => {
    jest.useFakeTimers();
    await render(<TVLogin />);
    await startQuickConnect();
    mockInitiateQuickConnect.mockImplementation(async () => "654321");

    await act(async () => {
      jest.advanceTimersByTime(QUICK_CONNECT_CODE_LIFETIME_MS);
    });
    expect(screen.getByText("pairing.code_expired")).toBeTruthy();
    expect(screen.queryByText("123456")).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    expect(mockStopQuickConnectPolling).toHaveBeenCalled();
    expect(mockInitiateQuickConnect).toHaveBeenCalledTimes(2);
    expect(screen.getByText("654321")).toBeTruthy();
  });

  // A restart can make the server forget a code before its local timeout.
  test("offers a new code as soon as the server expires it", async () => {
    const view = await render(<TVLogin />);
    await startQuickConnect();

    mockJellyfin.quickConnectStatus = "expired";
    await view.rerender(<TVLogin />);

    expect(screen.getByText("pairing.code_expired")).toBeTruthy();
    expect(screen.queryByText("123456")).toBeNull();
    expect(screen.queryByText(/web\/#\/quickconnect/)).toBeNull();

    mockInitiateQuickConnect.mockImplementation(async () => "654321");
    await act(async () => {
      await fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    expect(screen.getByText("654321")).toBeTruthy();
    expect(screen.queryByText("pairing.code_expired")).toBeNull();
  });

  // The provider stops a code when the server changes under it, and a stalled
  // request leaves the status where it was: the code must still run out.
  test("expires a code left up once its polling has stopped", async () => {
    jest.useFakeTimers();
    const view = await render(<TVLogin />);
    await startQuickConnect();

    mockJellyfin.quickConnectStatus = "idle";
    await view.rerender(<TVLogin />);
    expect(screen.getByText("123456")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(QUICK_CONNECT_CODE_LIFETIME_MS);
    });

    expect(screen.getByText("pairing.code_expired")).toBeTruthy();
    expect(screen.queryByText("123456")).toBeNull();
  });

  test("replaces a waiting code when Quick Connect is turned off", async () => {
    const view = await render(<TVLogin />);
    await startQuickConnect();

    mockJellyfin.quickConnectStatus = "disabled";
    await view.rerender(<TVLogin />);

    expect(
      screen.getByText("companion_login.error_quick_connect_disabled"),
    ).toBeTruthy();
    expect(screen.queryByText("123456")).toBeNull();
    expect(screen.queryByText("pairing.get_new_code")).toBeNull();
    await fireEvent.press(screen.getByText("common.back"));
    expect(screen.getByText("add user form")).toBeTruthy();
  });

  test.each(["authenticating", "signed-in"] as const)(
    "hides the code while Quick Connect is %s",
    async (status) => {
      jest.useFakeTimers();
      const view = await render(<TVLogin />);
      await startQuickConnect();

      await act(async () => {
        jest.advanceTimersByTime(QUICK_CONNECT_CODE_LIFETIME_MS);
      });

      mockJellyfin.quickConnectStatus = status;
      await view.rerender(<TVLogin />);

      expect(screen.queryByText("123456")).toBeNull();
      expect(screen.queryByText(/web\/#\/quickconnect/)).toBeNull();
      expect(screen.queryByText("pairing.code_expired")).toBeNull();
      expect(screen.getByText("common.loading")).toBeTruthy();
    },
  );

  // With "save account" on, the TV asks how to protect the account first, as
  // the password sign-in does, and saves it once the phone has approved.
  test("asks how to protect the account first, and saves it once signed in", async () => {
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    expect(mockInitiateQuickConnect).not.toHaveBeenCalled();

    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });
    expect(mockInitiateQuickConnect).toHaveBeenCalledTimes(1);
    expect(mockSaveCurrentAccount).not.toHaveBeenCalled();

    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });
    expect(mockSaveCurrentAccount).toHaveBeenCalledWith({
      securityType: "pin",
      pinCode: "1234",
      serverName: "",
    });
  });

  // Going back from the code drops the protection chosen for it: a password
  // sign-in afterwards follows its own "save account" switch.
  test("forgets the protection chosen for Quick Connect after going back", async () => {
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });

    await act(async () => {
      pressTVBack();
    });
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });
    expect(mockSaveCurrentAccount).not.toHaveBeenCalled();
  });

  test("forgets the protection chosen when Quick Connect cannot start", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockInitiateQuickConnect.mockImplementation(async () => {
      throw new Error("403");
    });
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });

    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });
    expect(mockSaveCurrentAccount).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  test("saves nothing after a start that brought no code", async () => {
    mockInitiateQuickConnect.mockImplementation(
      async () => undefined as unknown as string,
    );
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });

    expect(mockSaveCurrentAccount).not.toHaveBeenCalled();
  });

  // Getting a new code is the same sign-in: a failed attempt keeps the
  // protection chosen for it.
  test("keeps the protection when getting a new code fails once", async () => {
    jest.useFakeTimers();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });
    await act(async () => {
      jest.advanceTimersByTime(QUICK_CONNECT_CODE_LIFETIME_MS);
    });

    mockInitiateQuickConnect.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await act(async () => {
      await fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    mockInitiateQuickConnect.mockImplementationOnce(async () => "654321");
    await act(async () => {
      await fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    expect(screen.getByText("654321")).toBeTruthy();

    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });
    expect(mockSaveCurrentAccount).toHaveBeenCalledWith(
      expect.objectContaining({ securityType: "pin", pinCode: "1234" }),
    );
  });

  /**
   * Starts that stay on their way until answered. As in the provider, stopping
   * cancels the one under way, which then resolves without a code.
   */
  const holdStarts = () => {
    const answers: ((code: string | undefined) => void)[] = [];
    mockInitiateQuickConnect.mockImplementation(() => {
      let cancelled = false;
      mockStopQuickConnectPolling.mockImplementation(() => {
        cancelled = true;
      });
      return new Promise<string>((resolve) => {
        answers.push((code) =>
          resolve((cancelled ? undefined : code) as string),
        );
      });
    });
    return answers;
  };

  /** Presses Quick Connect without waiting for the start to be answered. */
  const pressQuickConnect = () =>
    act(async () => {
      fireEvent.press(screen.getByText("add user form"));
    });

  // A new code still on its way when the user goes back must not leave the
  // provider polling a code nobody sees, which would sign the TV in from the
  // form.
  test("drops a new code still on its way when going back", async () => {
    const view = await render(<TVLogin />);
    await startQuickConnect();
    mockJellyfin.quickConnectStatus = "expired";
    await view.rerender(<TVLogin />);
    const answers = holdStarts();
    await act(async () => {
      fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    mockStopQuickConnectPolling.mockClear();
    await act(async () => {
      pressTVBack();
    });
    expect(mockStopQuickConnectPolling).toHaveBeenCalledTimes(1);

    await act(async () => {
      answers[0]("654321");
    });
    expect(screen.queryByText("654321")).toBeNull();
    expect(screen.getByText("add user form")).toBeTruthy();
  });

  // On a slow server the start left behind is still waiting for its answer
  // when Quick Connect is pressed again. That press gets a code of its own,
  // and the late answer leaves it alone.
  test("starts again after going back from a new code on its way", async () => {
    const view = await render(<TVLogin />);
    await startQuickConnect();
    mockJellyfin.quickConnectStatus = "expired";
    await view.rerender(<TVLogin />);
    const answers = holdStarts();
    await act(async () => {
      fireEvent.press(screen.getByText("pairing.get_new_code"));
    });
    await act(async () => {
      pressTVBack();
    });

    await pressQuickConnect();
    expect(answers).toHaveLength(2);
    mockStopQuickConnectPolling.mockClear();
    await act(async () => {
      answers[0](undefined);
    });
    expect(mockStopQuickConnectPolling).not.toHaveBeenCalled();
    // The late answer does not let a second press start a third one either.
    await pressQuickConnect();
    expect(answers).toHaveLength(2);

    await act(async () => {
      answers[1]("222222");
    });
    expect(screen.getByText("222222")).toBeTruthy();
  });

  test("starts again after leaving the form with a code on its way", async () => {
    await render(<TVLogin />);
    const answers = holdStarts();
    await pressQuickConnect();
    await act(async () => {
      fireEvent.press(screen.getByText("leave the form"));
    });

    await pressQuickConnect();
    expect(answers).toHaveLength(2);
    await act(async () => {
      answers[0](undefined);
      answers[1]("222222");
    });
    expect(screen.getByText("222222")).toBeTruthy();
  });

  test("starts Quick Connect once for a press made twice", async () => {
    let answer: (code: string) => void = () => {};
    mockInitiateQuickConnect.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    await render(<TVLogin />);
    await act(async () => {
      fireEvent.press(screen.getByText("add user form"));
      fireEvent.press(screen.getByText("add user form"));
    });
    await act(async () => {
      answer("123456");
    });

    expect(mockInitiateQuickConnect).toHaveBeenCalledTimes(1);
  });

  test("keeps requesting the replacement code when pressed twice", async () => {
    const view = await render(<TVLogin />);
    await startQuickConnect();
    mockJellyfin.quickConnectStatus = "expired";
    await view.rerender(<TVLogin />);
    let answer: (code: string) => void = () => {};
    mockInitiateQuickConnect.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    // Stopping the provider also cancels an initiation still on its way.
    mockStopQuickConnectPolling.mockImplementation(() => {
      answer(undefined as unknown as string);
    });

    await fireEvent.press(screen.getByText("pairing.get_new_code"));
    await fireEvent.press(screen.getByText("pairing.get_new_code"));
    await act(async () => {
      answer("654321");
    });

    expect(mockInitiateQuickConnect).toHaveBeenCalledTimes(2);
    expect(screen.getByText("654321")).toBeTruthy();
  });

  // The default TV button turns white when focused, as the new code button is
  // from the start.
  test("writes Get a new code dark on its light button", async () => {
    jest.useFakeTimers();
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      jest.advanceTimersByTime(QUICK_CONNECT_CODE_LIFETIME_MS);
    });

    expect(
      StyleSheet.flatten(screen.getByText("pairing.get_new_code").props.style)
        .color,
    ).toBe("#000000");
  });

  // Nobody has approved the code yet, so the sheet says whose account it will
  // be, and a password protection would lock out an account that signs in
  // through single sign-on.
  test("names the account the save is for, without a password protection", async () => {
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();

    expect(screen.getByText("pairing.account_that_approves")).toBeTruthy();
    expect(screen.getByText("no password option")).toBeTruthy();
  });

  test("says the account was not saved when saving fails", async () => {
    mockSaveCurrentAccount.mockImplementation(async () => {
      throw new Error("keychain");
    });
    mockSaveAccount = true;
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      await fireEvent.press(screen.getByText("protect with a PIN"));
    });
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });

    expect(mockToastError).toHaveBeenCalledWith("save_account.not_saved");
  });

  // Jellyfin answers 401 to a start while Quick Connect is off.
  test("says Quick Connect is off when the server will not start it", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockInitiateQuickConnect.mockImplementation(async () => {
      throw new AxiosError("refused", "ERR_BAD_REQUEST", undefined, undefined, {
        status: 401,
      } as AxiosResponse);
    });
    await render(<TVLogin />);
    await startQuickConnect();

    expect(alert).toHaveBeenCalledWith(
      "login.error_title",
      "companion_login.error_quick_connect_disabled",
    );
  });

  test("says which header was not sent rather than that Quick Connect is off", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockInitiateQuickConnect.mockRejectedValueOnce(
      markExpectedError(new Error("X-Gateway was not sent")),
    );
    await render(<TVLogin />);
    await startQuickConnect();

    expect(alert).toHaveBeenCalledWith(
      "login.error_title",
      "X-Gateway was not sent",
    );
  });

  // Over http, the camera would open the web client and have the password
  // typed in clear on the local network: only the app is suggested then.
  test("suggests only the app for a server reached over http", async () => {
    await render(<TVLogin />);
    await startQuickConnect();

    expect(screen.getByText("pairing.scan_with_app")).toBeTruthy();
    expect(screen.queryByText("pairing.scan_quick_connect")).toBeNull();
  });

  test("suggests the app or the camera for a server reached over https", async () => {
    getDefaultStore().set(
      apiAtom as never,
      { basePath: "https://media.example.com" } as never,
    );
    await render(<TVLogin />);
    await startQuickConnect();

    expect(screen.getByText("pairing.scan_quick_connect")).toBeTruthy();
  });

  test("saves nothing when the account is not to be saved", async () => {
    await render(<TVLogin />);
    await startQuickConnect();
    await act(async () => {
      getDefaultStore().set(userAtom as never, { Id: "user-1" } as never);
    });

    expect(mockSaveCurrentAccount).not.toHaveBeenCalled();
  });

  test("stops waiting for approval and returns to the form on back", async () => {
    await render(<TVLogin />);
    await act(async () => {
      await fireEvent.press(screen.getByText("add user form"));
    });
    mockStopQuickConnectPolling.mockClear();

    await act(async () => {
      pressTVBack();
    });
    expect(mockStopQuickConnectPolling).toHaveBeenCalledTimes(1);
    expect(screen.getByText("add user form")).toBeTruthy();
  });

  // Quick Connect can be turned off on the server: the TV says so instead of
  // showing a code nobody can approve.
  test("says so when the server will not start Quick Connect", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockInitiateQuickConnect.mockImplementation(async () => {
      throw new Error("403");
    });
    await render(<TVLogin />);
    await act(async () => {
      await fireEvent.press(screen.getByText("add user form"));
    });

    expect(alert).toHaveBeenCalledWith(
      "login.error_title",
      "login.failed_to_initiate_quick_connect",
    );
    expect(screen.getByText("add user form")).toBeTruthy();
    alert.mockRestore();
  });
});

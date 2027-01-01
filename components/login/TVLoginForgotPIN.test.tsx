import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { Alert, Pressable, Text } from "react-native";
import { TVLogin } from "@/components/login/TVLogin";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  addServerToList,
  deleteAccountCredential,
  getAccountCredential,
  getPreviousServers,
  removeSavedAccount,
  renameSavedServer,
  type SavedServer,
  saveAccountCredential,
} from "@/utils/secureCredentials";

// "Forgot PIN?" on the TV sign-in page, over the real saved accounts: the alert
// says the account goes away, and the page only closed its PIN pad.

const SERVER = "https://jellyfin.example.com";

const mockJellyfin = {
  setServer: jest.fn(),
  removeServer: jest.fn(),
  stopQuickConnectPolling: jest.fn(),
  // What the provider does, without ending the session on the server.
  removeSavedCredential: (serverUrl: string, userId: string) =>
    deleteAccountCredential(serverUrl, userId),
};
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/realSessionAtoms"),
  useJellyfin: () => mockJellyfin,
}));
// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, heading: 28 }),
  useTVTextGrowth: () => 1,
}));
jest.mock("@/components/tv", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));
// Closed all along, but its back handler is the last one the double records.
jest.mock("@/components/login/TVPasswordEntryModal", () => ({
  TVPasswordEntryModal: () => null,
}));
// The list reads MMKV through its hook, which has no double; it only hands the
// saved server over.
jest.mock("@/components/login/TVServerSelectionScreen", () => ({
  TVServerSelectionScreen: (props: ServerListProps) => MockServerList(props),
}));
type ServerListProps = { onServerSelect: (server: SavedServer) => void };
const MockServerList = ({ onServerSelect }: ServerListProps) => (
  <Pressable onPress={() => onServerSelect(getPreviousServers()[0])}>
    <Text>saved server</Text>
  </Pressable>
);

const FORM_FIELD = "login.username_placeholder";

const save = (userId: string, username: string) =>
  saveAccountCredential({
    serverUrl: SERVER,
    serverName: "Home",
    token: `token-of-${userId}`,
    userId,
    username,
    savedAt: 0,
    securityType: "pin",
    pinHash: "hash",
  });

const savedNames = () =>
  getPreviousServers()[0].accounts.map(({ username }) => username);

/** Opens Bea's PIN pad, asks for "Forgot PIN?" and answers the alert. */
const forgetPIN = async (
  answer: "common.cancel" | "common.continue",
  onceSelected?: () => Promise<void>,
) => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await render(<TVLogin />);
  await fireEvent.press(screen.getByText("saved server"));
  await onceSelected?.();
  await fireEvent.press(screen.getByText("Bea"));
  await fireEvent.press(await screen.findByText("pin.forgot_pin"));
  const buttons = alert.mock.lastCall?.[2];
  await act(async () => {
    buttons?.find(({ text }) => text === answer)?.onPress?.();
  });
};

beforeEach(async () => {
  clearMmkv();
  clearSecureStore();
  await save("user-1", "Ada");
  await save("user-2", "Bea");
});

afterEach(() => {
  jest.restoreAllMocks();
});

test("Continue removes the account and opens the password sign-in", async () => {
  await forgetPIN("common.continue");

  expect(savedNames()).toEqual(["Ada"]);
  expect(await getAccountCredential(SERVER, "user-2")).toBeNull();
  expect(await getAccountCredential(SERVER, "user-1")).not.toBeNull();
  expect(screen.queryByText("pin.enter_pin")).toBeNull();
  expect(screen.getByPlaceholderText(FORM_FIELD)).toBeTruthy();
  // The form signs in to the server the account was on.
  expect(mockJellyfin.setServer).toHaveBeenCalledWith({ address: SERVER });
});

test("the account is gone from the users too, going back", async () => {
  await forgetPIN("common.continue");
  await act(async () => {
    pressTVBack();
  });

  expect(screen.getByText("Ada")).toBeTruthy();
  expect(screen.queryByText("Bea")).toBeNull();
});

// The server moves to its root on its own, and the page keeps the address it
// was opened with.
test("the account is gone from the users of a server that moved meanwhile", async () => {
  await renameSavedServer(SERVER, `${SERVER}/emby`);
  jest
    .spyOn(mockJellyfin, "removeSavedCredential")
    .mockImplementationOnce(async (serverUrl, userId) => {
      await renameSavedServer(serverUrl, SERVER);
      await removeSavedAccount(serverUrl, userId);
    });
  await forgetPIN("common.continue");
  await act(async () => {
    pressTVBack();
  });

  expect(savedNames()).toEqual(["Ada"]);
  expect(screen.getByText("Ada")).toBeTruthy();
  expect(screen.queryByText("Bea")).toBeNull();
});

// A sign-in moves the server even when it then fails, and the page goes on with
// the old address: saved again, it had no accounts and hid those at the root.
test("the other accounts are still there when the server moved before", async () => {
  const LEFT = "https://moved.example.com/emby";
  const ROOT = "https://moved.example.com";
  await renameSavedServer(SERVER, LEFT);
  jest
    .spyOn(mockJellyfin, "setServer")
    .mockImplementation(({ address }) => addServerToList(address));
  jest
    .spyOn(mockJellyfin, "removeSavedCredential")
    .mockImplementation(async (serverUrl, userId) => {
      await removeSavedAccount(serverUrl, userId);
    });
  await forgetPIN("common.continue", () => renameSavedServer(LEFT, ROOT));
  await act(async () => {
    pressTVBack();
  });

  expect(screen.getByText("Ada")).toBeTruthy();
  expect(screen.queryByText("Bea")).toBeNull();
  expect(getPreviousServers().map(({ address }) => address)).toEqual([ROOT]);
});

test("Cancel removes nothing and stays on the PIN", async () => {
  await forgetPIN("common.cancel");

  expect(savedNames()).toEqual(["Ada", "Bea"]);
  expect(screen.getByText("pin.enter_pin")).toBeTruthy();
});

test("still opens the password sign-in when the account cannot be removed", async () => {
  jest
    .spyOn(SecureStore, "deleteItemAsync")
    .mockRejectedValueOnce(new Error("keychain"));
  await forgetPIN("common.continue");

  expect(savedNames()).toEqual(["Ada", "Bea"]);
  expect(screen.getByPlaceholderText(FORM_FIELD)).toBeTruthy();
});

// Its Seerr password goes with the account: one the keychain kept left the
// account among the users with nothing to sign in with.
test("an account that is only half removed can still sign in", async () => {
  const remove = SecureStore.deleteItemAsync;
  jest.spyOn(SecureStore, "deleteItemAsync").mockImplementation(async (key) => {
    if (/seerr/i.test(key)) throw new Error("keychain");
    return remove(key);
  });
  await forgetPIN("common.continue");

  expect(savedNames()).toEqual(["Ada", "Bea"]);
  expect(await getAccountCredential(SERVER, "user-2")).not.toBeNull();
});

describe("going back while the keychain has not answered", () => {
  /** Bea's removal waits on its first keychain call; ends it either way. */
  const waitingRemoval = async () => {
    const answer = Promise.withResolvers<void>();
    jest
      .spyOn(SecureStore, "deleteItemAsync")
      .mockReturnValueOnce(answer.promise);
    await forgetPIN("common.continue");
    await act(async () => {
      pressTVBack();
    });
    return answer;
  };

  test("the account's card opens no PIN pad", async () => {
    const answer = await waitingRemoval();
    await fireEvent.press(screen.getByText("Bea"));
    expect(screen.queryByText("pin.enter_pin")).toBeNull();

    await act(async () => answer.resolve());
    expect(screen.queryByText("Bea")).toBeNull();
    expect(screen.getByText("Ada")).toBeTruthy();
  });

  test("it answers again once the removal failed", async () => {
    const answer = await waitingRemoval();
    await act(async () => answer.reject(new Error("keychain")));

    await fireEvent.press(screen.getByText("Bea"));
    expect(screen.getByText("pin.enter_pin")).toBeTruthy();
  });

  test("another account still opens", async () => {
    const answer = await waitingRemoval();
    await fireEvent.press(screen.getByText("Ada"));
    expect(screen.getByText("pin.enter_pin")).toBeTruthy();
    await act(async () => answer.resolve());
  });
});

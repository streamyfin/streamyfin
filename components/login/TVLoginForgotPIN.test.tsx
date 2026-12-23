import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { Alert, Pressable, Text } from "react-native";
import { TVLogin } from "@/components/login/TVLogin";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  deleteAccountCredential,
  getAccountCredential,
  getPreviousServers,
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
const forgetPIN = async (answer: "common.cancel" | "common.continue") => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await render(<TVLogin />);
  await fireEvent.press(screen.getByText("saved server"));
  await fireEvent.press(screen.getByText("Bea"));
  await fireEvent.press(await screen.findByText("pin.forgot_pin"));
  const buttons = alert.mock.lastCall?.[2];
  await act(async () => {
    buttons?.find(({ text }) => text === answer)?.onPress?.();
  });
};

beforeEach(async () => {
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

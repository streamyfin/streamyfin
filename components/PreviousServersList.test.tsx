import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore, secureStoreValues } from "@/test-utils/secureStore";
import {
  getPreviousServers,
  removeServerFromList,
  type ServerCredential,
  saveAccountCredential,
} from "@/utils/secureCredentials";
import { PreviousServersList } from "./PreviousServersList";

// The shared double's hook reads nothing, and this list is all it reads.
jest.mock("react-native-mmkv", () => {
  const { useState } = jest.requireActual<typeof import("react")>("react");
  const { mmkvModule } = jest.requireActual("@/test-utils/mmkv");
  const store = mmkvModule.createMMKV();
  return {
    ...mmkvModule,
    useMMKVString: (key: string) => {
      const [value, setValue] = useState<string>(store.getString(key));
      return [
        value,
        (next: string) => {
          store.set(key, next);
          setValue(next);
        },
      ];
    },
  };
});
// The provider also ends the sessions on the server, which its own spec covers.
const mockRemoveSavedServer = jest.fn((serverUrl: string) =>
  removeServerFromList(serverUrl),
);
jest.mock("@/providers/JellyfinProvider", () => ({
  useJellyfin: () => ({
    removeSavedServer: mockRemoveSavedServer,
    removeSavedCredential: jest.fn(),
  }),
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: jest.fn(), hideModal: jest.fn() }),
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
// Sheets of their own, closed here.
jest.mock("./AccountsSheet", () => ({ AccountsSheet: () => null }));
jest.mock("./PasswordEntryModal", () => ({ PasswordEntryModal: () => null }));
jest.mock("./PINEntryModal", () => ({ PINEntryModal: () => null }));
jest.mock("./settings/CustomHeaderSheet", () => ({
  CustomHeaderSheet: () => null,
}));

const HOME = "https://home.example.com";
const WORK = "https://work.example.com";

const credential = (serverUrl: string, userId: string): ServerCredential => ({
  serverUrl,
  serverName: serverUrl,
  token: `token-${userId}`,
  userId,
  username: `user-${userId}`,
  savedAt: 1,
  securityType: "none",
});

const clearAll = async () => {
  await render(<PreviousServersList onServerSelect={jest.fn()} />);
  await fireEvent.press(screen.getByText("server.clear_button"));
  await act(async () => {});
};

beforeEach(async () => {
  clearMmkv();
  clearSecureStore();
  mockRemoveSavedServer.mockClear();
  await saveAccountCredential(credential(HOME, "ana"));
  await saveAccountCredential(credential(HOME, "ben"));
  await saveAccountCredential(credential(WORK, "ana"));
});

describe("Clear all in the server list", () => {
  // It emptied the list and nothing else: the tokens stayed in the keychain,
  // and their sessions on the servers.
  test("removes every server the way one is removed", async () => {
    expect(secureStoreValues.size).toBe(3);

    await clearAll();

    expect(mockRemoveSavedServer.mock.calls).toEqual([[HOME], [WORK]]);
    expect(getPreviousServers()).toEqual([]);
    expect(secureStoreValues.size).toBe(0);
    expect(screen.queryByText("server.clear_button")).toBeNull();
  });

  test("goes on after a server that cannot be removed, which stays", async () => {
    mockRemoveSavedServer.mockRejectedValueOnce(new Error("keychain"));

    await clearAll();

    expect(getPreviousServers().map((server) => server.address)).toEqual([
      HOME,
    ]);
    expect(secureStoreValues.size).toBe(2);
    expect(screen.getByText(HOME)).toBeTruthy();
  });
});

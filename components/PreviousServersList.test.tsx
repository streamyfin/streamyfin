import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import {
  getRecord,
  putRequest,
  resetStoreCache,
} from "@/providers/Downloads/store/store";
import { given, ID, request, SERVER } from "@/test-utils/downloadDoor";
import { clearMmkv } from "@/test-utils/mmkv";
import { addServerToList, getPreviousServers } from "@/utils/secureCredentials";
import { PreviousServersList } from "./PreviousServersList";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
// Over the same store as the list the screen removes from.
jest.mock("react-native-mmkv", () => {
  const { mmkvModule } = jest.requireActual("@/test-utils/mmkv");
  const mockStorage = mmkvModule.createMMKV();
  return {
    ...mmkvModule,
    useMMKVString: (key: string) => [
      mockStorage.getString(key),
      (value: string) => mockStorage.set(key, value),
    ],
  };
});
jest.mock("@/providers/JellyfinProvider", () => ({ useJellyfin: () => ({}) }));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({}),
}));
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("./AccountsSheet", () => ({ AccountsSheet: () => null }));
jest.mock("./PasswordEntryModal", () => ({ PasswordEntryModal: () => null }));
jest.mock("./PINEntryModal", () => ({ PINEntryModal: () => null }));
jest.mock("./settings/CustomHeaderSheet", () => ({
  CustomHeaderSheet: () => null,
}));

const OTHER_SERVER = "https://other.example.com";

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
});

// As removing them one by one does: their titles would wait for good for an account nobody has.
test("clearing the list gives up what is not finished on each server", async () => {
  addServerToList(SERVER);
  addServerToList(OTHER_SERVER);
  given("queued");
  given("queued", { itemId: "second" });
  putRequest(request("second", { serverUrl: OTHER_SERVER }));
  given("done", { itemId: "third" });
  await render(<PreviousServersList onServerSelect={() => {}} />);

  await fireEvent.press(screen.getByText("server.clear_button"));

  expect(getPreviousServers()).toEqual([]);
  expect(getRecord(ID)).toBeUndefined();
  expect(getRecord("second.src")).toBeUndefined();
  expect(getRecord("third.src")).toBeDefined();
});

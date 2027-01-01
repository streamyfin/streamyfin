import { act, fireEvent, render, screen } from "@testing-library/react-native";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { putRequest, resetStoreCache } from "@/providers/Downloads/store/store";
import { given, request } from "@/test-utils/downloadDoor";
import { clearMmkv } from "@/test-utils/mmkv";
import en from "@/translations/en.json";
import { userAtom } from "@/utils/atoms/api";
import { store } from "@/utils/store";
import { OtherAccountDownloads } from "./OtherAccountDownloads";

jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
// As the provider does: a refresh renders again whoever uses it.
jest.mock("@/providers/DownloadProvider", () => {
  const { useReducer } = jest.requireActual("react");
  return {
    useDownload: () => ({
      triggerRefresh: useReducer((count: number) => count + 1, 0)[1],
    }),
  };
});
// The user's answer to the sheet: the index of the button.
let mockAnswer = 0;
jest.mock("@/hooks/useActionSheet", () => ({
  useActionSheet: () => ({
    showActionSheetWithOptions: (
      _options: unknown,
      onSelect: (index: number) => void,
    ) => onSelect(mockAnswer),
  }),
}));

const givenOfOther = (itemId: string) => {
  given("queued", { itemId });
  putRequest(request(itemId, { userId: "user-2" }));
};
const pressDelete = () =>
  act(async () => {
    fireEvent.press(screen.getByText("Delete"));
  });

beforeAll(() =>
  i18next
    .use(initReactI18next)
    .init({ lng: "en", resources: { en: { translation: en } } }),
);

beforeEach(() => {
  clearMmkv();
  resetStoreCache();
  mockAnswer = 0;
  store.set(userAtom, { Id: "user-1" });
});

describe("the line of the titles of another account", () => {
  it("is not there without any", async () => {
    given("queued");
    await render(<OtherAccountDownloads />);
    expect(screen.toJSON()).toBeNull();
  });

  it.each([
    [["second"], "1 title is waiting for another account"],
    [["second", "third"], "2 titles are waiting for another account"],
  ])("says how many wait (%j)", async (items, line) => {
    for (const itemId of items) givenOfOther(itemId);
    await render(<OtherAccountDownloads />);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it("deletes them once the user has said yes", async () => {
    givenOfOther("second");
    await render(<OtherAccountDownloads />);

    mockAnswer = 1;
    await pressDelete();
    expect(screen.getByText("Delete")).toBeTruthy();

    mockAnswer = 0;
    await pressDelete();
    expect(screen.toJSON()).toBeNull();
  });
});

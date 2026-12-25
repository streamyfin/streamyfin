import { act, render } from "@testing-library/react-native";
import { Platform, Text } from "react-native";
import { GlobalModal } from "@/components/GlobalModal";
import {
  type GlobalModalContextType,
  GlobalModalProvider,
  useGlobalModal,
} from "@/providers/GlobalModalProvider";

const mockSheet = jest.fn();
jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModal: (props: object) => {
    mockSheet(props);
    return null;
  },
  BottomSheetBackdrop: () => null,
}));

let modal: GlobalModalContextType;
const Screen = () => {
  modal = useGlobalModal();
  return null;
};

const openSheetOn = async (OS: typeof Platform.OS) => {
  jest.replaceProperty(Platform, "OS", OS);
  await render(
    <GlobalModalProvider>
      <Screen />
      <GlobalModal />
    </GlobalModalProvider>,
  );
  await act(async () => modal.showModal(<Text>filters</Text>));
  return mockSheet.mock.lastCall[0];
};

afterEach(() => {
  jest.restoreAllMocks();
  mockSheet.mockClear();
});

describe("a bottom sheet", () => {
  it("lets VoiceOver reach what is inside it on iOS", async () => {
    expect(await openSheetOn("ios")).toHaveProperty("accessible", false);
  });

  it("keeps the library's default on Android", async () => {
    expect((await openSheetOn("android")).accessible).toBeUndefined();
  });
});

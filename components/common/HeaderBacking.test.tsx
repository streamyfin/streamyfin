import {
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { Text } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  HeaderBackButton,
  HeaderBacking,
  useHeaderBacking,
} from "./HeaderBacking";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
const mockBack = jest.fn();
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ back: mockBack }),
}));

const show = async () => {
  const { result } = await renderHook(() => useHeaderBacking());
  await render(
    <HeaderBacking backing={result.current}>
      <Text>Buttons</Text>
    </HeaderBacking>,
  );
};

test("Android puts a pill behind the header's buttons", async () => {
  stubReactNative({ OS: "android" });
  await show();
  expect(screen.getByText("Buttons")).toBeTruthy();
  expect(screen.getByTestId("header-backing")).toBeTruthy();
});

test("iOS has its own glass", async () => {
  stubReactNative({ OS: "ios" });
  await show();
  expect(screen.getByText("Buttons")).toBeTruthy();
  expect(screen.queryByTestId("header-backing")).toBeNull();
});

test("the back button goes back, and has no pill while the page loads", async () => {
  stubReactNative({ OS: "android" });
  await render(<HeaderBackButton />);
  expect(screen.queryByTestId("header-backing")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "common.back" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

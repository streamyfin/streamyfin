import { act, render, screen } from "@testing-library/react-native";
import { Keyboard, type KeyboardEvent, StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVPasswordEntryModal } from "./TVPasswordEntryModal";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
}));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));
// The index pulls in every TV component and its native modules; the sheet only
// needs the focus animation double.
jest.mock("@/components/tv", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));

const keyboardListeners = new Map<string, (event: KeyboardEvent) => unknown>();

const keyboardEvent = (height: number): KeyboardEvent => ({
  duration: 0,
  easing: "keyboard",
  endCoordinates: {
    screenX: 0,
    screenY: 540 - height,
    width: 960,
    height,
  },
});

const emitKeyboard = async (
  eventType: "keyboardDidShow" | "keyboardDidHide",
  height: number,
) => {
  await act(async () => {
    keyboardListeners.get(eventType)?.(keyboardEvent(height));
  });
};

const paddingBottomOf = () =>
  StyleSheet.flatten(
    screen.getByTestId("tv-password-keyboard-avoidance").props.style,
  )?.paddingBottom ?? 0;

const renderSheet = (visible: boolean) => (
  <TVPasswordEntryModal
    visible={visible}
    onClose={() => {}}
    onSubmit={async () => {}}
    username='someone'
  />
);

beforeEach(() => {
  stubReactNative({ OS: "android", isTV: true });
  keyboardListeners.clear();
  jest.useFakeTimers({ doNotFake: ["performance"] });
  jest
    .spyOn(Keyboard, "addListener")
    .mockImplementation((eventType, listener) => {
      keyboardListeners.set(
        eventType,
        listener as (event: KeyboardEvent) => unknown,
      );
      return { remove: jest.fn() };
    });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("moves the password sheet above the Android keyboard", async () => {
  await render(renderSheet(true));

  expect(paddingBottomOf()).toBe(0);

  await emitKeyboard("keyboardDidShow", 240);

  expect(paddingBottomOf()).toBe(240);

  await emitKeyboard("keyboardDidHide", 0);

  expect(paddingBottomOf()).toBe(0);
});

test("opens the password sheet above a keyboard that was already visible", async () => {
  const { rerender } = await render(renderSheet(false));

  await emitKeyboard("keyboardDidShow", 240);
  await act(async () => {
    rerender(renderSheet(true));
  });

  expect(paddingBottomOf()).toBe(240);
});

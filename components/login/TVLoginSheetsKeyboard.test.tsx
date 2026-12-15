import { act, render, screen } from "@testing-library/react-native";
import { Keyboard, type KeyboardEvent, StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVPasswordEntryModal } from "./TVPasswordEntryModal";
import { TVSaveAccountModal } from "./TVSaveAccountModal";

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
// The index pulls in every TV component and its native modules; these sheets
// only need the real option card and the focus animation double.
jest.mock("@/components/tv", () => ({
  TVOptionCard: jest.requireActual("@/components/tv/TVOptionCard").TVOptionCard,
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

const paddingBottomOf = (testID: string) =>
  StyleSheet.flatten(screen.getByTestId(testID).props.style)?.paddingBottom ??
  0;

const SHEETS = [
  {
    name: "save account",
    testID: "tv-save-account-keyboard-avoidance",
    sheet: (visible: boolean) => (
      <TVSaveAccountModal
        visible={visible}
        onClose={() => {}}
        onSave={() => {}}
        username='someone'
      />
    ),
  },
  {
    name: "password entry",
    testID: "tv-password-keyboard-avoidance",
    sheet: (visible: boolean) => (
      <TVPasswordEntryModal
        visible={visible}
        onClose={() => {}}
        onSubmit={async () => {}}
        username='someone'
      />
    ),
  },
] as const;

beforeEach(() => {
  stubReactNative({ OS: "android", isTV: true });
  keyboardListeners.clear();
  jest.useFakeTimers({ doNotFake: ["performance"] });
  jest.spyOn(Keyboard, "isVisible").mockReturnValue(false);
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

test.each(SHEETS)(
  "moves the $name sheet above the Android keyboard",
  async ({ testID, sheet }) => {
    await render(sheet(true));

    expect(paddingBottomOf(testID)).toBe(0);

    await emitKeyboard("keyboardDidShow", 240);

    expect(paddingBottomOf(testID)).toBe(240);

    await emitKeyboard("keyboardDidHide", 0);

    expect(paddingBottomOf(testID)).toBe(0);
  },
);

test.each(SHEETS)(
  "opens the $name sheet above a keyboard that was already visible",
  async ({ testID, sheet }) => {
    const { rerender } = await render(sheet(false));

    await emitKeyboard("keyboardDidShow", 240);
    await act(async () => {
      rerender(sheet(true));
    });

    expect(paddingBottomOf(testID)).toBe(240);
  },
);

import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";
import { armPressedOpener } from "@/utils/tvModalOpener";
import { useTVModalOpener } from "./useTVModalOpener";

// The shared mock only runs the callback on mount. A screen runs it each time it
// regains the focus, so the test captures it and runs it at that moment.
let onScreenFocus: () => undefined | (() => void);
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: typeof onScreenFocus) => {
    onScreenFocus = callback;
  },
}));

const originalOS = Platform.OS;

beforeEach(() => {
  Object.defineProperty(Platform, "OS", {
    value: "android",
    configurable: true,
  });
  jest.useFakeTimers();
});

afterEach(() => {
  Object.defineProperty(Platform, "OS", {
    value: originalOS,
    configurable: true,
  });
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("a press that pushes a modal restores the focus to its control", async () => {
  const { result } = await renderHook(() =>
    useTVModalOpener({ onPress: () => armPressedOpener() }),
  );

  await act(async () => result.current.onPress());
  await act(async () => {
    onScreenFocus();
  });
  expect(result.current.hasTVPreferredFocus).toBe(false);
  await act(async () => {
    jest.advanceTimersByTime(300);
  });

  expect(result.current.hasTVPreferredFocus).toBe(true);
});

test("a press that pushes no modal leaves the control alone when the screen refocuses", async () => {
  const onPress = jest.fn();
  const { result } = await renderHook(() => useTVModalOpener({ onPress }));

  await act(async () => result.current.onPress());
  await act(async () => {
    onScreenFocus();
  });

  await act(async () => {
    jest.advanceTimersByTime(300);
  });

  expect(onPress).toHaveBeenCalledTimes(1);
  expect(result.current.hasTVPreferredFocus).toBe(false);
});

test("keeps a preferred focus the control asked for", async () => {
  const { result } = await renderHook(() =>
    useTVModalOpener({ onPress: () => {}, hasTVPreferredFocus: true }),
  );

  expect(result.current.hasTVPreferredFocus).toBe(true);
});

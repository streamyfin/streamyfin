import { act, renderHook } from "@testing-library/react-native";
import { NavigationContext } from "expo-router/react-navigation";
import type { PropsWithChildren } from "react";
import { StatusBar } from "react-native";
import { useDarkClock } from "./useDarkClock";

const listeners: Record<string, () => void> = {};
let focused = true;
const navigation = {
  isFocused: () => focused,
  addListener: (event: string, listener: () => void) => {
    listeners[event] = listener;
    return () => delete listeners[event];
  },
};
const wrapper = ({ children }: PropsWithChildren) => (
  <NavigationContext.Provider value={navigation as never}>
    {children}
  </NavigationContext.Provider>
);

let styles: string[];
beforeEach(() => {
  focused = true;
  styles = [];
  jest
    .spyOn(StatusBar, "setBarStyle")
    .mockImplementation((style) => void styles.push(style));
});
afterEach(() => jest.restoreAllMocks());

test("the clock is dark while the screen is shown, and white after it", async () => {
  const { unmount } = await renderHook(() => useDarkClock(true), { wrapper });
  expect(styles).toEqual(["dark-content"]);
  await act(async () => listeners.blur());
  await act(async () => listeners.focus());
  await unmount();
  expect(styles).toEqual([
    "dark-content",
    "light-content",
    "dark-content",
    "light-content",
  ]);
  expect(listeners).toEqual({});
});

// Turning the phone can change what a page further back has behind its clock.
test("a page that went behind another one leaves that one's clock", async () => {
  const { rerender } = await renderHook(
    ({ isDark }: { isDark: boolean }) => useDarkClock(isDark),
    { wrapper, initialProps: { isDark: true } },
  );
  focused = false;
  await act(async () => listeners.blur());
  styles = [];
  await rerender({ isDark: false });
  expect(styles).toEqual([]);
});

test("a screen behind another one, or over a dark picture, leaves it alone", async () => {
  focused = false;
  const behind = await renderHook(() => useDarkClock(true), { wrapper });
  expect(styles).toEqual([]);
  await behind.unmount();
  expect(styles).toEqual([]);
  await renderHook(() => useDarkClock(false), { wrapper });
  expect(styles).toEqual([]);
});

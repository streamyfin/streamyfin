import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { useTVModalFocusRestore } from "./useTVModalFocusRestore";

// The shared mock only runs the callback on mount. A screen runs it each time it
// regains the focus, so the test captures it and runs it at that moment.
let onScreenFocus: () => undefined | (() => void);
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: typeof onScreenFocus) => {
    onScreenFocus = callback;
  },
}));
jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));

const opener = {} as never;
const originalOS = Platform.OS;
const setOS = (os: typeof Platform.OS) =>
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });

afterEach(() => {
  setOS(originalOS);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test("does nothing when the screen regains focus without a modal having opened", async () => {
  setOS("android");
  const { result } = await renderHook(() => useTVModalFocusRestore());

  await act(async () => {
    onScreenFocus();
  });

  expect(result.current.focusKey).toBe(0);
  expect(result.current.hasTVPreferredFocus).toBe(false);
  expect(requestTVFocus).not.toHaveBeenCalled();
});

test("Android remounts the opener with preferred focus once the screen is focused again", async () => {
  setOS("android");
  jest.spyOn(globalThis, "requestIdleCallback").mockImplementation((cb) => {
    cb({} as IdleDeadline);
    return 1;
  });
  const { result } = await renderHook(() => useTVModalFocusRestore());

  await act(async () => result.current.armFocusRestore());
  await act(async () => {
    onScreenFocus();
  });

  expect(result.current.focusKey).toBe(1);
  expect(result.current.hasTVPreferredFocus).toBe(true);
  expect(requestTVFocus).not.toHaveBeenCalled();
});

test("a blur before the idle task runs keeps the restore armed for the next focus", async () => {
  setOS("android");
  const idle = jest
    .spyOn(globalThis, "requestIdleCallback")
    .mockImplementation(() => 1);
  const cancel = jest
    .spyOn(globalThis, "cancelIdleCallback")
    .mockImplementation(() => {});
  const { result } = await renderHook(() => useTVModalFocusRestore());

  await act(async () => result.current.armFocusRestore());
  const blur = onScreenFocus();
  await act(async () => blur?.());
  expect(cancel).toHaveBeenCalledWith(1);

  idle.mockImplementation((cb) => {
    cb({} as IdleDeadline);
    return 2;
  });
  await act(async () => {
    onScreenFocus();
  });

  expect(result.current.focusKey).toBe(1);
});

test("tvOS asks the existing opener for the focus instead of remounting", async () => {
  setOS("ios");
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  const { result } = await renderHook(() => useTVModalFocusRestore());

  result.current.openerRef(opener);
  await act(async () => result.current.armFocusRestore());
  await act(async () => {
    onScreenFocus();
  });

  expect(requestTVFocus).toHaveBeenCalledWith(opener);
  expect(result.current.focusKey).toBe(0);
});

test("tvOS retries the restore on refocus when blur cancels the frame", async () => {
  setOS("ios");
  jest.useFakeTimers();
  const { result } = await renderHook(() => useTVModalFocusRestore());

  result.current.openerRef(opener);
  await act(async () => result.current.armFocusRestore());
  const blur = onScreenFocus();
  await act(async () => {
    blur?.();
    jest.advanceTimersToNextFrame();
  });
  expect(requestTVFocus).not.toHaveBeenCalled();

  await act(async () => {
    onScreenFocus();
    jest.advanceTimersToNextFrame();
  });
  expect(requestTVFocus).toHaveBeenCalledWith(opener);
});

test("keeps a ref the caller forwarded to the opener in step", async () => {
  const forwarded = { current: null as unknown };
  const { result } = await renderHook(() =>
    useTVModalFocusRestore(forwarded as never),
  );

  result.current.openerRef(opener);
  expect(forwarded.current).toBe(opener);

  result.current.openerRef(null);
  expect(forwarded.current).toBeNull();
});

test("a re-render never re-runs the screen-focus callback", async () => {
  setOS("android");
  const { result, rerender } = await renderHook(() => useTVModalFocusRestore());
  const callback = onScreenFocus;

  await act(async () => result.current.armFocusRestore());
  await rerender({});

  // A new callback would run again while the screen is still focused and remount
  // the opener as the modal mounts.
  expect(onScreenFocus).toBe(callback);
  expect(result.current.focusKey).toBe(0);
});

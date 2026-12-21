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

beforeEach(() => {
  jest.useFakeTimers();
});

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
    jest.runAllTimers();
  });

  expect(result.current.hasTVPreferredFocus).toBe(false);
  expect(requestTVFocus).not.toHaveBeenCalled();
});

test("Android asks for focus after every fade even when the opener starts preferred", async () => {
  setOS("android");
  const { result } = await renderHook(() =>
    useTVModalFocusRestore(undefined, true),
  );
  expect(result.current.hasTVPreferredFocus).toBe(true);

  const fadeMs = 150;
  for (let cycle = 0; cycle < 3; cycle++) {
    await act(async () => result.current.armFocusRestore());
    const blur = onScreenFocus();
    // Android only asks on a false-to-true change. JS focus can return
    // while react-native-screens is still fading out the previous route.
    await act(async () => jest.advanceTimersByTime(fadeMs));
    expect(result.current.hasTVPreferredFocus).toBe(false);

    await act(async () => jest.advanceTimersByTime(fadeMs));
    expect(result.current.hasTVPreferredFocus).toBe(true);
    blur?.();
  }
  expect(requestTVFocus).not.toHaveBeenCalled();
});

test("a blur during the fade cancels the restore and keeps it armed for the next focus", async () => {
  setOS("android");
  const { result } = await renderHook(() => useTVModalFocusRestore());

  await act(async () => result.current.armFocusRestore());
  const blur = onScreenFocus();
  await act(async () => {
    blur?.();
    jest.runAllTimers();
  });
  expect(result.current.hasTVPreferredFocus).toBe(false);

  await act(async () => {
    onScreenFocus();
    jest.runAllTimers();
  });

  expect(result.current.hasTVPreferredFocus).toBe(true);
});

test("tvOS asks the existing opener for focus on the next frame", async () => {
  setOS("ios");
  const { result } = await renderHook(() => useTVModalFocusRestore());

  result.current.openerRef(opener);
  await act(async () => result.current.armFocusRestore());
  await act(async () => {
    onScreenFocus();
    jest.advanceTimersToNextFrame();
  });

  expect(requestTVFocus).toHaveBeenCalledWith(opener);
  expect(result.current.hasTVPreferredFocus).toBe(false);
});

test("tvOS retries the restore on refocus when blur cancels the frame", async () => {
  setOS("ios");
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

  // A new callback would consume the restore as the modal mounts.
  expect(onScreenFocus).toBe(callback);
  expect(result.current.hasTVPreferredFocus).toBe(false);
});

import { act, renderHook } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { useScreenReaderEnabled } from "./useScreenReaderEnabled";

let resolveRead: (enabled: boolean) => void;
let changed: (enabled: boolean) => void;
const remove = jest.fn();

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockReturnValue(
    new Promise((resolve) => {
      resolveRead = resolve;
    }),
  );
  jest
    .spyOn(AccessibilityInfo, "addEventListener")
    .mockImplementation((_event, listener) => {
      changed = listener as typeof changed;
      return { remove } as unknown as ReturnType<
        typeof AccessibilityInfo.addEventListener
      >;
    });
});
afterEach(() => jest.restoreAllMocks());

describe("useScreenReaderEnabled", () => {
  test("follows the screen reader as it is turned on and off", async () => {
    const { result } = await renderHook(() => useScreenReaderEnabled());
    expect(result.current).toBe(false);

    await act(async () => resolveRead(true));
    expect(result.current).toBe(true);
    await act(async () => changed(false));
    expect(result.current).toBe(false);
  });

  test("keeps a change heard before the first read landed", async () => {
    const { result } = await renderHook(() => useScreenReaderEnabled());

    await act(async () => changed(true));
    await act(async () => resolveRead(false));

    expect(result.current).toBe(true);
  });

  test("stops listening once unmounted", async () => {
    const { unmount } = await renderHook(() => useScreenReaderEnabled());

    await unmount();

    expect(remove).toHaveBeenCalledTimes(1);
  });
});

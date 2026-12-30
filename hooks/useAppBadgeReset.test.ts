import { act, renderHook } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { useAppBadgeReset } from "./useAppBadgeReset";

const { getBadgeCountAsync, setBadgeCountAsync } = jest.mocked(Notifications);

beforeEach(() => {
  stubReactNative({ OS: "ios" });
  getBadgeCountAsync.mockResolvedValue(2);
});

test("takes the number off the icon as the app starts", async () => {
  await renderHook(() => useAppBadgeReset());
  expect(setBadgeCountAsync).toHaveBeenCalledWith(0);
});

test("takes a new one off when the app comes back", async () => {
  await renderHook(() => useAppBadgeReset());
  setBadgeCountAsync.mockClear();

  await act(() => emitAppState("background"));
  expect(setBadgeCountAsync).not.toHaveBeenCalled();

  await act(() => emitAppState("active"));
  expect(setBadgeCountAsync).toHaveBeenCalledWith(0);
});

// Android would dismiss every notification of the app.
test("does nothing on Android", async () => {
  stubReactNative({ OS: "android" });
  await renderHook(() => useAppBadgeReset());
  expect(setBadgeCountAsync).not.toHaveBeenCalled();
});

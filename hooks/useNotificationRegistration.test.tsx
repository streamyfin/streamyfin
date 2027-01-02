import { act, renderHook } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import {
  registerBackgroundFetchAsyncSessions,
  unregisterBackgroundFetchAsyncSessions,
} from "@/utils/background-tasks";
import { writeInfoLog } from "@/utils/log";
import { offerSettingsLinkOnce } from "@/utils/notificationPermissions";
import { useNotificationRegistration } from "./useNotificationRegistration";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const mockPush = jest.fn();
const mockNotifications = Notifications as unknown as Record<
  keyof typeof Notifications,
  jest.Mock
>;

jest.mock("expo-device", () => ({ isDevice: true }));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@/utils/background-tasks", () => ({
  registerBackgroundFetchAsyncSessions: jest.fn(async () => {}),
  unregisterBackgroundFetchAsyncSessions: jest.fn(async () => {}),
}));
jest.mock("@/utils/notificationPermissions", () => ({
  offerSettingsLinkOnce: jest.fn(async () => {}),
}));
jest.mock("@/utils/mmkv", () => ({
  storage: { getString: () => "true", set: jest.fn() },
}));

// Imported after the mocks so the atom is the stub above.
const { userAtom } = jest.requireMock("@/providers/JellyfinProvider");

let store: ReturnType<typeof createStore>;

const wrapper = ({ children }: { children: ReactNode }) => (
  <JotaiProvider store={store}>{children}</JotaiProvider>
);

const signIn = async (user: object | null) => {
  await act(async () => {
    store.set(userAtom, user);
  });
};

/** Lets the registration started by the last change run to its end. */
const settle = async () => {
  await act(async () => {});
};

const answerPermission = (status: string) =>
  mockNotifications.getPermissionsAsync.mockResolvedValue({ status });

/** Leaves the app and comes back to it, as a visit to the system settings does. */
const comeBack = async () => {
  await act(async () => {
    emitAppState("background");
    emitAppState("active");
  });
  await settle();
};

const setTV = (isTV: boolean) =>
  Object.defineProperty(Platform, "isTV", { value: isTV, configurable: true });

beforeEach(() => {
  store = createStore();
  stubReactNative({ OS: "ios" });
  jest.spyOn(console, "log").mockImplementation(() => {});
  mockNotifications.getPermissionsAsync.mockResolvedValue({
    status: "granted",
  });
  mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: "tok" });
  mockNotifications.addNotificationReceivedListener.mockReturnValue({
    remove: jest.fn(),
  });
  mockNotifications.addNotificationResponseReceivedListener.mockReturnValue({
    remove: jest.fn(),
  });
  mockNotifications.addPushTokenListener.mockReturnValue({
    remove: jest.fn(),
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

const admin = (Id: string) => ({ Id, Policy: { IsAdministrator: true } });

test("listens and registers once on mount", async () => {
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  expect(
    mockNotifications.addNotificationReceivedListener,
  ).toHaveBeenCalledTimes(1);
  expect(
    mockNotifications.addNotificationResponseReceivedListener,
  ).toHaveBeenCalledTimes(1);
  expect(mockNotifications.getPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
});

test("a new user object with the same Id re-runs nothing", async () => {
  await signIn({ Id: "u1" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  expect(result.current).toBe("tok");

  await signIn({ Id: "u1", Name: "refreshed" });
  await settle();

  expect(mockNotifications.getPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(offerSettingsLinkOnce).toHaveBeenCalledTimes(1);
  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  expect(
    mockNotifications.addNotificationReceivedListener,
  ).toHaveBeenCalledTimes(1);
  expect(
    mockNotifications.addNotificationResponseReceivedListener,
  ).toHaveBeenCalledTimes(1);
});

test("a new Id re-runs the registration but not the token fetch", async () => {
  await signIn({ Id: "u1" });
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  await signIn({ Id: "u2" });
  await settle();

  expect(mockNotifications.getPermissionsAsync).toHaveBeenCalledTimes(2);
  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  expect(
    mockNotifications.addNotificationReceivedListener,
  ).toHaveBeenCalledTimes(1);
});

test("the admin flag flipping re-runs the registration", async () => {
  await signIn({ Id: "u1" });
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();
  expect(registerBackgroundFetchAsyncSessions).not.toHaveBeenCalled();

  await signIn(admin("u1"));
  await settle();

  expect(mockNotifications.getPermissionsAsync).toHaveBeenCalledTimes(2);
  expect(registerBackgroundFetchAsyncSessions).toHaveBeenCalledTimes(1);
});

test("a failed token fetch is tried again on the next run", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockNotifications.getExpoPushTokenAsync.mockRejectedValueOnce(
    new Error("no network"),
  );
  await signIn({ Id: "u1" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  expect(result.current).toBeUndefined();

  await signIn({ Id: "u2" });
  await settle();

  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(2);
  expect(result.current).toBe("tok");
});

test("the token fetch is not started twice while one is in flight", async () => {
  let resolve: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  await signIn({ Id: "u1" });
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  await signIn({ Id: "u2" });
  await settle();
  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);

  await act(async () => resolve({ data: "tok" }));
});

test("a tapped notification opens its route through the latest router", async () => {
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await act(async () => {});
  const onResponse =
    mockNotifications.addNotificationResponseReceivedListener.mock.calls[0][0];

  onResponse({
    actionIdentifier: mockNotifications.DEFAULT_ACTION_IDENTIFIER,
    notification: {
      request: { content: { title: "t", data: { url: "/items/page?id=1" } } },
    },
  });

  expect(mockPush).toHaveBeenCalledTimes(1);
});

test("a non-admin account unregisters the sessions task", async () => {
  await signIn(admin("u1"));
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();
  expect(registerBackgroundFetchAsyncSessions).toHaveBeenCalledTimes(1);

  await signIn({ Id: "u2" });
  await settle();

  expect(unregisterBackgroundFetchAsyncSessions).toHaveBeenCalledTimes(1);
});

test("a rolled device token refreshes the expo token", async () => {
  mockNotifications.getExpoPushTokenAsync
    .mockResolvedValueOnce({ data: "tok" })
    .mockResolvedValueOnce({ data: "tok2" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  expect(result.current).toBe("tok");

  const listener = mockNotifications.addPushTokenListener.mock.calls[0][0];
  await act(async () => {
    listener({ type: "ios", data: "device-token-2" });
    await Promise.resolve();
  });
  await settle();

  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenLastCalledWith(
    expect.objectContaining({
      devicePushToken: { type: "ios", data: "device-token-2" },
    }),
  );
  expect(result.current).toBe("tok2");
});

// The native side resolves the app's own device token request and then emits
// the same token as an event, on iOS and on Android.
test("the token the app asked for is not fetched a second time", async () => {
  let resolveToken: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveToken = resolve;
      }),
  );
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  const listener = mockNotifications.addPushTokenListener.mock.calls[0][0];
  await act(async () => {
    listener({ type: "ios", data: "device-token" });
    resolveToken({ data: "tok" });
  });
  await settle();

  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  expect(result.current).toBe("tok");
});

// Android hands a new FCM token to the listener whatever the permission
// says, and an emulator has one too.
test("a device token arriving before any expo token fetches nothing", async () => {
  mockNotifications.getPermissionsAsync.mockResolvedValue({ status: "denied" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  const listener = mockNotifications.addPushTokenListener.mock.calls[0][0];
  await act(async () => {
    listener({ type: "android", data: "fcm-token" });
  });
  await settle();

  expect(mockNotifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  expect(result.current).toBeNull();
});

test("says that notifications are refused, once the phone has answered", async () => {
  let answer: (permission: { status: string }) => void = () => {};
  mockNotifications.getPermissionsAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  expect(result.current).toBeUndefined();

  await act(async () => answer({ status: "denied" }));

  expect(result.current).toBeNull();
});

// The caller has the server forget a device that refused: a permission that
// cannot be read must not do that to one that still shows its notifications.
test("a permission that cannot be read is not a refusal", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockNotifications.getPermissionsAsync.mockRejectedValue(new Error("no"));
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  expect(result.current).toBeUndefined();
});

test("a permission that could not be read is read again when the app comes back", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockNotifications.getPermissionsAsync.mockRejectedValueOnce(new Error("no"));
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  answerPermission("denied");
  await comeBack();

  expect(result.current).toBeNull();
});

test("notices a refusal made in the system settings when the app comes back", async () => {
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  expect(result.current).toBe("tok");

  mockNotifications.getPermissionsAsync
    .mockResolvedValueOnce({ status: "denied" })
    .mockRejectedValue(new Error("permission unavailable"));
  await comeBack();

  expect(result.current).toBeNull();
  expect(mockNotifications.getPermissionsAsync).toHaveBeenCalledTimes(2);
});

test("gets a token again once notifications are allowed again", async () => {
  answerPermission("denied");
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  answerPermission("granted");
  await comeBack();

  expect(result.current).toBe("tok");
});

test("coming back with the same permission fetches no other token", async () => {
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  await comeBack();

  expect(mockNotifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  expect(offerSettingsLinkOnce).toHaveBeenCalledTimes(1);
});

test("a token that arrives after a refusal is not kept", async () => {
  let resolveToken: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveToken = resolve;
    }),
  );
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  answerPermission("denied");
  await comeBack();
  await act(async () => resolveToken({ data: "tok" }));

  expect(result.current).toBeNull();
});

test("a refresh from before a refusal cannot replace the new token", async () => {
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  let finish: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const listener = mockNotifications.addPushTokenListener.mock.calls[0][0];
  listener({ type: "ios", data: "old-device-token" });
  answerPermission("denied");
  await comeBack();
  expect(result.current).toBeNull();

  answerPermission("granted");
  mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: "new" });
  await comeBack();
  expect(result.current).toBe("new");
  await act(async () => finish({ data: "old" }));
  expect(result.current).toBe("new");
});

test("an answer read for the previous account does not replace a newer one", async () => {
  let answerFirst: (permission: { status: string }) => void = () => {};
  mockNotifications.getPermissionsAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      answerFirst = resolve;
    }),
  );
  let resolveToken: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveToken = resolve;
    }),
  );
  await signIn({ Id: "u1" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await signIn({ Id: "u2" });
  await settle();

  await act(async () => answerFirst({ status: "denied" }));
  await act(async () => resolveToken({ data: "tok" }));

  expect(result.current).toBe("tok");
});

test("a token fetch that fails late does not undo the one that followed", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  let failFirst: (reason: Error) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((_, reject) => {
      failFirst = reject;
    }),
  );
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  answerPermission("denied");
  await comeBack();
  answerPermission("granted");
  await comeBack();
  expect(result.current).toBe("tok");

  await act(async () => failFirst(new Error("no network")));
  mockNotifications.getExpoPushTokenAsync.mockResolvedValueOnce({
    data: "tok2",
  });
  const listener = mockNotifications.addPushTokenListener.mock.calls[0][0];
  await act(async () => listener({ type: "ios", data: "device-token-2" }));
  await settle();

  expect(result.current).toBe("tok2");
});

test("a permission that cannot be read does not undo a refusal", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  let resolveToken: (token: { data: string }) => void = () => {};
  mockNotifications.getExpoPushTokenAsync.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveToken = resolve;
    }),
  );
  await signIn({ Id: "u1" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  answerPermission("denied");
  await comeBack();

  mockNotifications.getPermissionsAsync.mockRejectedValueOnce(new Error("no"));
  await signIn({ Id: "u2" });
  await settle();
  await act(async () => resolveToken({ data: "tok" }));

  expect(result.current).toBeNull();
});

test("a refusal made while the sessions task registers starts no token fetch", async () => {
  let registered: () => void = () => {};
  jest.mocked(registerBackgroundFetchAsyncSessions).mockReturnValueOnce(
    new Promise((resolve) => {
      registered = () => resolve(undefined as never);
    }),
  );
  await signIn(admin("a1"));
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();
  answerPermission("denied");
  await comeBack();
  await act(async () => registered());
  expect(mockNotifications.getExpoPushTokenAsync).not.toHaveBeenCalled();

  answerPermission("granted");
  await comeBack();

  expect(result.current).toBe("tok");
});

// A revoked permission must not keep the task polling sessions under the
// account that signed in after an admin.
test("a non-admin account unregisters the sessions task without notifications", async () => {
  mockNotifications.getPermissionsAsync.mockResolvedValue({ status: "denied" });
  await signIn({ Id: "u1" });
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  expect(unregisterBackgroundFetchAsyncSessions).toHaveBeenCalled();
  expect(registerBackgroundFetchAsyncSessions).not.toHaveBeenCalled();
});

// The task only sets the app badge, which shows nothing without the
// permission, and it would keep polling sessions in the background.
test("an admin without notifications unregisters the sessions task", async () => {
  mockNotifications.getPermissionsAsync.mockResolvedValue({ status: "denied" });
  await signIn(admin("a1"));
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();

  expect(unregisterBackgroundFetchAsyncSessions).toHaveBeenCalled();
  expect(registerBackgroundFetchAsyncSessions).not.toHaveBeenCalled();
});

test("does nothing on TV", async () => {
  setTV(true);
  await signIn({ Id: "u1" });
  const { result } = await renderHook(() => useNotificationRegistration(), {
    wrapper,
  });
  await settle();

  expect(result.current).toBeUndefined();
  expect(
    mockNotifications.addNotificationReceivedListener,
  ).not.toHaveBeenCalled();
  expect(
    mockNotifications.addNotificationResponseReceivedListener,
  ).not.toHaveBeenCalled();
  expect(mockNotifications.getPermissionsAsync).not.toHaveBeenCalled();
});

// Android lists the channels, by these names, in the settings of the app.
test("names the downloads channel in the user's language", async () => {
  Object.defineProperty(Platform, "OS", {
    value: "android",
    configurable: true,
  });
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();
  expect(
    jest
      .mocked(Notifications.setNotificationChannelAsync)
      .mock.calls.map(([, channel]) => channel?.name),
  ).toContain("home.downloads.downloads_title");
});

// The message of a log line leaves the phone with the next crash report, and
// whoever runs the server can put a film or a person in a title.
test("opening a notification keeps its title out of the log message", async () => {
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();
  const [onResponse] =
    mockNotifications.addNotificationResponseReceivedListener.mock.calls[0];
  const data = { type: "movie", id: "item-1" };

  await act(async () => {
    onResponse({
      actionIdentifier: mockNotifications.DEFAULT_ACTION_IDENTIFIER,
      notification: {
        request: { content: { title: "Alice added Big Buck Bunny", data } },
      },
    });
  });

  expect(mockPush).toHaveBeenCalledWith(
    "/(auth)/(tabs)/(home)/items/page?id=item-1",
  );
  expect(writeInfoLog).toHaveBeenCalledWith("Notification opened", data);
  for (const [message] of jest.mocked(writeInfoLog).mock.calls) {
    expect(message).not.toContain("Big Buck Bunny");
  }
});

// A notification posted by hand carries a route of its own, taken as it is.
test("opening a notification keeps its route out of the log message", async () => {
  await renderHook(() => useNotificationRegistration(), { wrapper });
  await settle();
  const [onResponse] =
    mockNotifications.addNotificationResponseReceivedListener.mock.calls[0];
  const url = "/(auth)/(tabs)/(search)?q=Big Buck Bunny";

  await act(async () => {
    onResponse({
      actionIdentifier: mockNotifications.DEFAULT_ACTION_IDENTIFIER,
      notification: { request: { content: { title: "Look", data: { url } } } },
    });
  });

  expect(mockPush).toHaveBeenCalledWith(url);
  for (const [message] of jest.mocked(writeInfoLog).mock.calls) {
    expect(message).not.toContain("Big Buck Bunny");
  }
});

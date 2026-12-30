import type { Api } from "@jellyfin/sdk";
import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert, AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { ServerMessageNotice } from "./ServerMessageNotice";

type Handler = (data: unknown) => void;
let mockHandlers: Record<string, Handler[]> = {};
// One function for every render, as the provider gives: a new one would restart the subscription on each account change.
const mockSubscribe = (type: string, handler: Handler) => {
  mockHandlers[type] = [...(mockHandlers[type] ?? []), handler];
  return () => {
    mockHandlers[type] = mockHandlers[type].filter((h) => h !== handler);
  };
};
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({ subscribe: mockSubscribe }),
}));

const serverSends = async (data: unknown) => {
  await act(async () => {
    for (const handler of mockHandlers.GeneralCommand ?? []) handler(data);
  });
};

const displayMessage = {
  Name: "DisplayMessage",
  Arguments: { Header: "Maintenance", Text: "Restart at 22:00" },
};

const message = (header: string) => ({
  Name: "DisplayMessage",
  Arguments: { Header: header, Text: header },
});

const store = getDefaultStore();
const signIn = (id: string | null) =>
  act(async () => store.set(userAtom, id ? ({ Id: id } as UserDto) : null));

const tapOk = async () => {
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2];
  await act(async () => buttons?.[0]?.onPress?.());
};

const setAppState = (state: string) =>
  Object.defineProperty(AppState, "currentState", {
    value: state,
    writable: true,
    configurable: true,
  });

beforeEach(() => {
  mockHandlers = {};
  store.set(userAtom, { Id: "user-1" });
  stubReactNative();
  setAppState("active");
  jest
    .spyOn(Alert, "alert")
    .mockReset()
    .mockImplementation(() => undefined);
});

afterEach(() => {
  jest.mocked(Alert.alert).mockRestore();
});

// The handler used to live in the JS player only, so a phone on the native player, or on no player, never showed it.
test("shows a message from the server with no player open", async () => {
  await render(<ServerMessageNotice />);

  await serverSends(displayMessage);

  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    "player.message_from_server",
    "Restart at 22:00",
    expect.any(Array),
    expect.any(Object),
  );
});

// The dashboard sends no header, and Jellyfin fills in its own: "Message from server: Message from Server".
test.each(["Message from Server", undefined])(
  "does not repeat itself in the title when the header is %p",
  async (header) => {
    await render(<ServerMessageNotice />);

    await serverSends({
      Name: "DisplayMessage",
      Arguments: { Header: header, Text: "Restart at 22:00" },
    });

    expect(jest.mocked(Alert.alert).mock.calls[0].slice(0, 2)).toEqual([
      "player.untitled_message_from_server",
      "Restart at 22:00",
    ]);
  },
);

test("ignores other general commands", async () => {
  await render(<ServerMessageNotice />);

  await serverSends({ Name: "GoHome" });

  expect(Alert.alert).not.toHaveBeenCalled();
});

// An Android alert asked for while the app is paused is dropped with no error.
test("waits for the app to come back before showing it", async () => {
  await render(<ServerMessageNotice />);
  setAppState("background");

  await serverSends(displayMessage);
  expect(Alert.alert).not.toHaveBeenCalled();

  setAppState("active");
  await act(async () => emitAppState("active"));
  expect(Alert.alert).toHaveBeenCalledTimes(1);

  await act(async () => emitAppState("active"));
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

test("keeps every message sent while the app was away, oldest first", async () => {
  await render(<ServerMessageNotice />);
  setAppState("background");

  await serverSends(message("first"));
  await serverSends(message("second"));
  setAppState("active");
  await act(async () => emitAppState("active"));

  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(jest.mocked(Alert.alert).mock.calls[0][1]).toBe("first");

  await tapOk();
  expect(Alert.alert).toHaveBeenCalledTimes(2);
  expect(jest.mocked(Alert.alert).mock.calls[1][1]).toBe("second");

  await tapOk();
  expect(Alert.alert).toHaveBeenCalledTimes(2);
});

test("shows one message at a time while the app is open", async () => {
  await render(<ServerMessageNotice />);

  await serverSends(message("first"));
  await serverSends(message("second"));
  expect(Alert.alert).toHaveBeenCalledTimes(1);

  await tapOk();
  expect(Alert.alert).toHaveBeenCalledTimes(2);
  expect(jest.mocked(Alert.alert).mock.calls[1][1]).toBe("second");
});

// On Android another alert can replace this one, and the queue must not get stuck.
test("shows a message again after another alert replaced it", async () => {
  await render(<ServerMessageNotice />);

  await serverSends(message("first"));
  const options = jest.mocked(Alert.alert).mock.calls[0][3];
  await act(async () => options?.onDismiss?.());
  await serverSends(message("second"));

  expect(Alert.alert).toHaveBeenCalledTimes(2);
  expect(jest.mocked(Alert.alert).mock.calls[1][1]).toBe("first");

  await tapOk();
  expect(jest.mocked(Alert.alert).mock.calls[2][1]).toBe("second");
});

// Android drops an alert asked for as the app pauses, before AppState says so, and neither callback ever comes.
test("asks again on Android for an alert the app left before answering", async () => {
  stubReactNative({ OS: "android" });
  await render(<ServerMessageNotice />);
  await serverSends(message("first"));
  await serverSends(message("second"));
  const replaced = jest.mocked(Alert.alert).mock.calls[0][3];

  await act(async () => emitAppState("active"));
  // The first one was on screen after all: the new one takes its place.
  await act(async () => replaced?.onDismiss?.());
  expect(jest.mocked(Alert.alert).mock.calls.map((call) => call[1])).toEqual([
    "first",
    "first",
  ]);

  await tapOk();
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[1]).toBe("second");
  await tapOk();
  expect(Alert.alert).toHaveBeenCalledTimes(3);
});

// iOS keeps the alert while the app is away, and would stack a second one on it.
test("leaves an open alert alone on iOS when the app comes back", async () => {
  await render(<ServerMessageNotice />);
  await serverSends(displayMessage);

  await act(async () => emitAppState("active"));

  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

test("drops a message held for an account that signed out", async () => {
  await render(<ServerMessageNotice />);
  setAppState("background");
  await serverSends(message("for user-1"));

  await signIn(null);
  setAppState("active");
  await act(async () => emitAppState("active"));
  await signIn("user-2");
  await act(async () => emitAppState("active"));
  expect(Alert.alert).not.toHaveBeenCalled();

  await serverSends(message("for user-2"));
  expect(jest.mocked(Alert.alert).mock.calls.map((call) => call[1])).toEqual([
    "for user-2",
  ]);
});

test("drops the messages behind an alert left open across a sign-out", async () => {
  await render(<ServerMessageNotice />);
  await serverSends(message("first"));
  await serverSends(message("second"));

  await signIn(null);
  await tapOk();
  expect(Alert.alert).toHaveBeenCalledTimes(1);

  await signIn("user-2");
  await serverSends(message("for user-2"));
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[1]).toBe("for user-2");
});

test("does not bring back a replaced message after a sign-out", async () => {
  await render(<ServerMessageNotice />);
  await serverSends(message("first"));
  const options = jest.mocked(Alert.alert).mock.calls[0][3];

  await signIn(null);
  await act(async () => options?.onDismiss?.());
  await act(async () => emitAppState("active"));

  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

// The home and the remote address swap the api on every network change, for the same account.
test("keeps a held message when only the server address changes", async () => {
  await render(<ServerMessageNotice />);
  setAppState("background");
  await serverSends(displayMessage);

  await act(async () =>
    store.set(apiAtom, { basePath: "http://home" } as unknown as Api),
  );
  setAppState("active");
  await act(async () => emitAppState("active"));

  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

test("shows nothing more once unmounted", async () => {
  const screen = await render(<ServerMessageNotice />);
  await serverSends(message("first"));
  await serverSends(message("second"));

  await screen.unmount();
  await tapOk();

  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

test("stops listening once unmounted", async () => {
  const screen = await render(<ServerMessageNotice />);
  await screen.unmount();

  await serverSends(displayMessage);

  expect(Alert.alert).not.toHaveBeenCalled();
});

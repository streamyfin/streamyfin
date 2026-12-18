import { act, render } from "@testing-library/react-native";
import { Alert, AppState } from "react-native";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import { ServerMessageNotice } from "./ServerMessageNotice";

type Handler = (data: unknown) => void;
let mockHandlers: Record<string, Handler[]> = {};
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    subscribe: (type: string, handler: Handler) => {
      mockHandlers[type] = [...(mockHandlers[type] ?? []), handler];
      return () => {
        mockHandlers[type] = mockHandlers[type].filter((h) => h !== handler);
      };
    },
  }),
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

test("stops listening once unmounted", async () => {
  const screen = await render(<ServerMessageNotice />);
  await screen.unmount();

  await serverSends(displayMessage);

  expect(Alert.alert).not.toHaveBeenCalled();
});

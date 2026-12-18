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

test("stops listening once unmounted", async () => {
  const screen = await render(<ServerMessageNotice />);
  await screen.unmount();

  await serverSends(displayMessage);

  expect(Alert.alert).not.toHaveBeenCalled();
});

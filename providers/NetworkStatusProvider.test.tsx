import NetInfo from "@react-native-community/netinfo";
import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Text } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { jellyfinProbe } from "@/utils/serverUrl/probes/jellyfin";
import {
  NetworkStatusProvider,
  useNetworkStatus,
} from "./NetworkStatusProvider";

const mockProbe = jest.mocked(jellyfinProbe);

let mockNetState = { isConnected: true };

const mockAddEventListener = NetInfo.addEventListener as jest.Mock;

jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest
    .requireActual("jotai")
    .atom({ basePath: "https://jellyfin.example.com" }),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const REMOTE_URL = "https://jellyfin.example.com";
const LOCAL_URL = "http://192.168.1.10:8096";

const ServerState = () => (
  <Text>{String(useNetworkStatus().serverConnected)}</Text>
);

const mount = async () => {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <NetworkStatusProvider>
        <ServerState />
      </NetworkStatusProvider>
    </QueryClientProvider>,
  );
  await act(async () => {});
};

describe("NetworkStatusProvider", () => {
  beforeEach(() => {
    getDefaultStore().set(apiAtom, { basePath: REMOTE_URL } as never);
    mockProbe.mockReset();
    mockProbe.mockResolvedValue({ status: "ok" });
    mockNetState = { isConnected: true };
    // Like the real library, a new subscriber is handed the current state at once.
    mockAddEventListener.mockReset();
    mockAddEventListener.mockImplementation(
      (handler: (state: { isConnected: boolean }) => void) => {
        handler(mockNetState);
        return () => undefined;
      },
    );
  });

  // The subscription already delivers the current state, so a separate
  // NetInfo.fetch() sent every probe twice.
  it("probes the server once when it subscribes while connected", async () => {
    await mount();

    expect(mockProbe).toHaveBeenCalledTimes(1);
  });

  it("reports the server unreachable while the device is offline", async () => {
    mockNetState = { isConnected: false };

    await mount();

    expect(mockProbe).not.toHaveBeenCalled();
    expect(screen.getByText("false")).toBeTruthy();
  });

  // #2090: at home, the app starts on the remote address and moves to the local
  // one. The remote probe gave up ten seconds later, and its failure replaced
  // the answer of the address in use.
  it("keeps the answer of the address in use when the one it left gives up", async () => {
    let giveUp = () => {};
    mockProbe.mockImplementation((address) =>
      address === LOCAL_URL
        ? Promise.resolve({ status: "ok" })
        : new Promise((resolve) => {
            giveUp = () => resolve({ status: "unreachable" } as never);
          }),
    );
    await mount();
    await act(async () => {
      getDefaultStore().set(apiAtom, { basePath: LOCAL_URL } as never);
    });
    expect(screen.getByText("true")).toBeTruthy();

    await act(async () => giveUp());

    expect(screen.getByText("true")).toBeTruthy();
  });

  it("stays unreachable when a probe answers after the device went offline", async () => {
    let answer = () => {};
    mockProbe.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ status: "ok" });
        }),
    );
    await mount();
    const changeNetwork = mockAddEventListener.mock.calls[0][0];
    await act(async () => changeNetwork({ isConnected: false }));

    await act(async () => answer());

    expect(screen.getByText("false")).toBeTruthy();
  });

  // NetInfo hands over its first state through a promise, which still calls a
  // listener removed since.
  it("takes no state from the listener of an address it left", async () => {
    let answer = () => {};
    mockProbe.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ status: "unreachable" } as never);
        }),
    );
    await mount();
    const removed = mockAddEventListener.mock.calls[0][0];
    await act(async () => {
      getDefaultStore().set(apiAtom, { basePath: LOCAL_URL } as never);
    });
    const answerLocal = answer;

    await act(async () => removed({ isConnected: true }));
    await act(async () => answerLocal());

    expect(mockProbe.mock.calls.map(([address]) => address)).toEqual([
      REMOTE_URL,
      LOCAL_URL,
    ]);
    expect(screen.getByText("false")).toBeTruthy();
  });
});

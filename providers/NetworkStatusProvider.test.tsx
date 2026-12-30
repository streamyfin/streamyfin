import NetInfo from "@react-native-community/netinfo";
import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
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

import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";

const REMOTE_URL = "https://jellyfin.example.com";
const LOCAL_URL = "http://192.168.1.10:8096";

const ServerState = () => (
  <Text>{String(useNetworkStatus().serverConnected)}</Text>
);

const mount = async (list?: ReactNode) => {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <NetworkStatusProvider>
        <ServerState />
        {list}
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

  // A plain refetch replaces the load under way and only asks for the pages the
  // list already has.
  it("asks again for the next page a list was loading when the server came back", async () => {
    mockProbe.mockResolvedValue({ status: "unreachable" } as never);
    const answers: (() => void)[] = [];
    let loadMore = () => {};
    const List = () => {
      const { data, fetchNextPage } = useInfiniteQuery({
        queryKey: ["list"],
        initialPageParam: 1,
        getNextPageParam: (_last, pages) => pages.length + 1,
        queryFn: ({ pageParam }) =>
          pageParam === 1
            ? "page 1"
            : new Promise<string>((resolve) => {
                answers.push(() => resolve(`page ${pageParam}`));
              }),
        gcTime: Number.POSITIVE_INFINITY,
      });
      loadMore = () => void fetchNextPage();
      return <Text>{data?.pages.join(", ") ?? "loading"}</Text>;
    };
    await mount(<List />);
    await act(async () => loadMore());
    expect(answers).toHaveLength(1);

    mockProbe.mockResolvedValue({ status: "ok" });
    const changeNetwork = mockAddEventListener.mock.calls[0][0];
    await act(async () => changeNetwork({ isConnected: true }));
    // The request sent before the server came back never gets its answer.
    expect(answers).toHaveLength(2);
    await act(async () => answers[1]());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText("page 1, page 2")).toBeTruthy();
  });

  it("refreshes what a list shows when the server comes back", async () => {
    mockProbe.mockResolvedValue({ status: "unreachable" } as never);
    let asked = 0;
    const List = () => {
      const { data, fetchNextPage } = useInfiniteQuery({
        queryKey: ["list"],
        initialPageParam: 1,
        getNextPageParam: (_last, pages) => pages.length + 1,
        queryFn: ({ pageParam }) => `page ${pageParam} (${++asked})`,
        gcTime: Number.POSITIVE_INFINITY,
      });
      loadMore = () => void fetchNextPage();
      return <Text>{data?.pages.join(", ") ?? "loading"}</Text>;
    };
    let loadMore = () => {};
    const tick = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await mount(<List />);
    await act(async () => loadMore());
    await tick();
    expect(screen.getByText("page 1 (1), page 2 (2)")).toBeTruthy();

    mockProbe.mockResolvedValue({ status: "ok" });
    const changeNetwork = mockAddEventListener.mock.calls[0][0];
    await act(async () => changeNetwork({ isConnected: true }));
    await tick();

    expect(screen.getByText("page 1 (3), page 2 (4)")).toBeTruthy();
  });
});

import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore, useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { Text } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { storage } from "@/utils/mmkv";
import type { LocalNetworkConfig } from "@/utils/secureCredentials";
import { ServerUrlProvider, useServerUrl } from "./ServerUrlProvider";

const mockSwitchServerUrl = jest.fn();

jest.mock("@/hooks/useWifiSSID", () => ({
  useWifiSSID: () => ({
    ssid: "Home",
    connectedToWifi: true,
    permissionStatus: "granted",
  }),
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest
    .requireActual("jotai")
    .atom({ basePath: "https://jellyfin.example.com" }),
  useJellyfin: () => ({ switchServerUrl: mockSwitchServerUrl }),
}));

const REMOTE_URL = "https://jellyfin.example.com";
const LOCAL_URL = "http://192.168.1.10:8096";

const store = getDefaultStore();
const apiOn = (basePath: string) => store.set(apiAtom, { basePath } as never);

/** A signed-in install whose server has this LAN config, on its home Wi-Fi. */
const atHomeWith = (localNetworkConfig: LocalNetworkConfig) => {
  storage.set("serverUrl", REMOTE_URL);
  storage.set(
    "previousServers",
    JSON.stringify([{ address: REMOTE_URL, accounts: [], localNetworkConfig }]),
  );
};

let client: QueryClient;
const Wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <ServerUrlProvider>{children}</ServerUrlProvider>
  </QueryClientProvider>
);

const UrlInUse = () => (
  <Text>{useServerUrl().isUsingLocalUrl ? "local" : "remote"}</Text>
);

/** Mounts the provider and lets the SSID debounce run out. */
const settle = async () => {
  await render(
    <Wrapper>
      <UrlInUse />
    </Wrapper>,
  );
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
};

describe("ServerUrlProvider", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearMmkv();
    client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      },
    });
    mockSwitchServerUrl.mockReset();
    // The real switch replaces the api, which is what the next evaluation reads.
    mockSwitchServerUrl.mockImplementation(apiOn);
    apiOn(REMOTE_URL);
  });

  afterEach(() => {
    client.clear();
    jest.useRealTimers();
  });

  test("switches to the local URL on a home Wi-Fi network", async () => {
    atHomeWith({
      enabled: true,
      localUrl: "http://192.168.1.10:8096",
      homeWifiSSIDs: ["Home"],
    });

    await settle();

    expect(mockSwitchServerUrl).toHaveBeenLastCalledWith(
      "http://192.168.1.10:8096",
    );
    expect(screen.getByText("local")).toBeTruthy();
  });

  // REACT-NATIVE-6C: installs already hold a local address saved without its
  // scheme. Switching to it made it the API base path, which nothing can
  // parse, and the app crashed at every launch on home Wi-Fi.
  test.each(["192.168.1.10", "192.168.1.10:8096", "localhost:8096"])(
    "stays on the remote URL when the stored local URL is %p",
    async (localUrl) => {
      atHomeWith({ enabled: true, localUrl, homeWifiSSIDs: ["Home"] });

      await settle();

      expect(mockSwitchServerUrl).not.toHaveBeenCalled();
      expect(screen.getByText("remote")).toBeTruthy();
    },
  );

  // A server saved under /emby moves to its root address while the app runs,
  // possibly on the local address, so the api does not change with it. The
  // address remembered from the last api change is then the dead one, and
  // going back to it away from home would fail every request.
  test("goes back to the remote address storage holds now", async () => {
    const legacyUrl = `${REMOTE_URL}/emby`;
    const away = {
      enabled: true,
      localUrl: "http://192.168.1.10:8096",
      homeWifiSSIDs: ["Elsewhere"],
    };
    storage.set("serverUrl", legacyUrl);
    storage.set(
      "previousServers",
      JSON.stringify([
        { address: legacyUrl, accounts: [], localNetworkConfig: away },
      ]),
    );
    let refresh = () => {};
    const Refresher = () => {
      refresh = useServerUrl().refreshUrlState;
      return null;
    };
    await render(
      <Wrapper>
        <Refresher />
      </Wrapper>,
    );
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    expect(mockSwitchServerUrl).toHaveBeenLastCalledWith(legacyUrl);

    storage.set("serverUrl", REMOTE_URL);
    storage.set(
      "previousServers",
      JSON.stringify([
        { address: REMOTE_URL, accounts: [], localNetworkConfig: away },
      ]),
    );
    await act(async () => refresh());

    expect(mockSwitchServerUrl).toHaveBeenLastCalledWith(REMOTE_URL);
  });

  test("stays on the remote URL away from home", async () => {
    atHomeWith({
      enabled: true,
      localUrl: "http://192.168.1.10:8096",
      homeWifiSSIDs: ["Elsewhere"],
    });

    await settle();

    expect(mockSwitchServerUrl).not.toHaveBeenCalled();
    expect(screen.getByText("remote")).toBeTruthy();
  });

  // Each switch builds a new api, which closes and reopens the WebSocket and
  // posts the capabilities again, for an address the api already has.
  test("keeps the api when it is already on the local URL", async () => {
    apiOn(LOCAL_URL);
    atHomeWith({
      enabled: true,
      localUrl: LOCAL_URL,
      homeWifiSSIDs: ["Home"],
    });

    await settle();

    expect(mockSwitchServerUrl).not.toHaveBeenCalled();
    expect(screen.getByText("local")).toBeTruthy();
  });

  // The api drops one trailing slash from its base path.
  test("keeps the api when storage holds the same URL with a trailing slash", async () => {
    storage.set("serverUrl", `${REMOTE_URL}/`);

    await settle();

    expect(mockSwitchServerUrl).not.toHaveBeenCalled();
  });

  test("leaves the local URL for the remote one when Wi-Fi is not home", async () => {
    apiOn(LOCAL_URL);
    atHomeWith({
      enabled: true,
      localUrl: LOCAL_URL,
      homeWifiSSIDs: ["Elsewhere"],
    });

    await settle();

    expect(mockSwitchServerUrl).toHaveBeenCalledTimes(1);
    expect(mockSwitchServerUrl).toHaveBeenLastCalledWith(REMOTE_URL);
    expect(screen.getByText("remote")).toBeTruthy();
  });

  // #2090: what the home asks as the app opens goes to the remote address, which
  // can take a minute to give up at home without a VPN.
  test("asks again on the local URL what still waits on the remote one", async () => {
    atHomeWith({ enabled: true, localUrl: LOCAL_URL, homeWifiSSIDs: ["Home"] });
    const asked: string[] = [];
    const Home = () => {
      const basePath = useAtomValue(apiAtom)?.basePath ?? "";
      const waiting = useQuery({
        queryKey: ["waiting"],
        queryFn: () => {
          asked.push(basePath);
          return basePath === LOCAL_URL
            ? "from the local URL"
            : new Promise<string>(() => {});
        },
      });
      useQuery({
        queryKey: ["answered"],
        queryFn: () => {
          asked.push("answered");
          return "answered";
        },
      });
      return <Text>{waiting.data ?? "loading"}</Text>;
    };
    await render(
      <Wrapper>
        <Home />
      </Wrapper>,
    );
    expect(screen.getByText("loading")).toBeTruthy();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
    });
    // The answer reaches the screen a tick after the cache.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });

    expect(screen.getByText("from the local URL")).toBeTruthy();
    // Nothing that was answered is asked twice.
    expect(asked).toEqual([REMOTE_URL, "answered", LOCAL_URL]);
  });

  test("asks again for the next page that still waits, not only the ones shown", async () => {
    atHomeWith({ enabled: true, localUrl: LOCAL_URL, homeWifiSSIDs: ["Home"] });
    let loadMore = () => {};
    const List = () => {
      const basePath = useAtomValue(apiAtom)?.basePath ?? "";
      const { data, fetchNextPage } = useInfiniteQuery({
        queryKey: ["list"],
        initialPageParam: 1,
        getNextPageParam: (_last, pages) => pages.length + 1,
        queryFn: ({ pageParam }) =>
          pageParam === 1 || basePath === LOCAL_URL
            ? `page ${pageParam}`
            : new Promise<string>(() => {}),
      });
      loadMore = () => void fetchNextPage();
      return <Text>{data?.pages.join(", ") ?? "loading"}</Text>;
    };
    await render(
      <Wrapper>
        <List />
      </Wrapper>,
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("page 1")).toBeTruthy();
    await act(async () => loadMore());

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });

    expect(screen.getByText("page 1, page 2")).toBeTruthy();
  });
});

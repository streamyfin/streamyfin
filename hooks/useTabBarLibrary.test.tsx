import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import type { TabBarLibrary } from "@/utils/library/tabBarLibrary";
import { useTabBarLibrary } from "./useTabBarLibrary";

let mockApi: ReturnType<typeof makeApi>;
let mockStored: TabBarLibrary | null = null;
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom(() => mockApi),
    userAtom: atom({ Id: "user-1", ServerId: "server-a" }),
  };
});
jest.mock("@/utils/atoms/settings", () => {
  const { atom } = jest.requireActual("jotai");
  return { effectiveSettingsAtom: atom(() => ({ tabBarLibrary: mockStored })) };
});

const MUSIC: TabBarLibrary = {
  Id: "music-1",
  Name: "Music",
  Type: "CollectionFolder",
  CollectionType: "music",
  ServerId: "server-a",
};

const viewRequests = () =>
  mockApi.mock.history.get.filter((request) =>
    request.url?.includes("/UserViews"),
  );

const renderLibrary = async (views: BaseItemDto[] | null) => {
  mockApi = makeApi();
  if (views) mockApi.mock.onGet(/\/UserViews/).reply(200, { Items: views });
  else mockApi.mock.onGet(/\/UserViews/).networkError();
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const store = createStore();
  const { result } = await renderHook(() => useTabBarLibrary(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>{children}</JotaiProvider>
      </QueryClientProvider>
    ),
  });
  return { result, client };
};

beforeEach(() => {
  mockStored = MUSIC;
  stubReactNative();
});
afterEach(() => stubReactNative());

describe("useTabBarLibrary", () => {
  test("asks the server nothing without a library chosen", async () => {
    mockStored = null;
    const { result } = await renderLibrary([MUSIC]);
    expect(result.current).toBeNull();
    expect(viewRequests()).toHaveLength(0);
  });

  test("keeps the tab when the server cannot be reached", async () => {
    const { result, client } = await renderLibrary(null);
    await waitFor(() =>
      expect(client.getQueryState(["user-views", "user-1"])?.status).toBe(
        "error",
      ),
    );
    expect(result.current).toEqual(MUSIC);
  });

  test("drops the tab once the server no longer lists the library", async () => {
    const { result } = await renderLibrary([]);
    await waitFor(() => expect(result.current).toBeNull());
  });

  test("a TV has no such tab", async () => {
    stubReactNative({ isTV: true });
    const { result } = await renderLibrary([MUSIC]);
    expect(result.current).toBeNull();
    expect(viewRequests()).toHaveLength(0);
  });
});

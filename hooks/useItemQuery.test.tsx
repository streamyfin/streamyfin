import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { useItemQuery } from "./useItemQuery";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/jellyfinProvider").makeJellyfinAtomsModule(),
);

const downloaded: BaseItemDto = { Id: "item-1", Name: "Downloaded movie" };
const online: BaseItemDto = { Id: "item-1", Name: "Online movie" };
const mockGetDownloadedItemById = jest.fn();
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ getDownloadedItemById: mockGetDownloadedItemById }),
}));

beforeEach(() => {
  mockGetDownloadedItemById.mockReturnValue({ item: downloaded });
});

const setup = async (items: BaseItemDto[], isOffline?: boolean) => {
  const api = makeApi({ Items: items });
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1", ServerId: "server-1" });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const hook = await renderHook(
    ({ offline }: { offline?: boolean }) => useItemQuery("item-1", offline),
    {
      initialProps: { offline: isOffline },
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <JotaiProvider store={store}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </JotaiProvider>
      ),
    },
  );
  return { ...hook, api, store, client };
};

test.each([{ items: [] }, { items: [online] }])(
  "reads the download even when the online result is cached: %j",
  async ({ items }) => {
    const { result, rerender, api } = await setup(items);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(items[0] ?? null);

    await rerender({ offline: true });

    await waitFor(() => expect(result.current.data).toEqual(downloaded));
    expect(mockGetDownloadedItemById).toHaveBeenCalledWith("item-1");
    expect(api.mock.history.get).toHaveLength(1);
  },
);

test("fetches online data after viewing a download", async () => {
  const { result, rerender, api } = await setup([online], true);
  await waitFor(() => expect(result.current.data).toEqual(downloaded));

  await rerender({ offline: false });

  await waitFor(() => expect(result.current.data).toEqual(online));
  expect(api.mock.history.get).toHaveLength(1);
});

test.each(["server", "user"])(
  "fetches fresh item data after switching %s",
  async (scope) => {
    const { result, store, api } = await setup([online]);
    await waitFor(() => expect(result.current.data).toEqual(online));
    const otherItem = { ...online, Name: "Other account's movie" };
    const otherApi = makeApi({ Items: [otherItem] });
    if (scope === "server") {
      otherApi.update({ basePath: "https://other.example.com" });
    } else {
      api.mock.resetHandlers();
      api.mock.onAny().reply(200, { Items: [otherItem] });
    }

    await act(async () => {
      if (scope === "server") {
        store.set(apiAtom, otherApi);
        store.set(userAtom, { Id: "user-1", ServerId: "server-2" });
      } else store.set(userAtom, { Id: "user-2", ServerId: "server-1" });
    });

    await waitFor(() => expect(result.current.data).toEqual(otherItem));
    const requests =
      scope === "server" ? otherApi.mock.history.get : api.mock.history.get;
    expect(requests.at(-1)?.url).toContain(
      `userId=${scope === "server" ? "user-1" : "user-2"}`,
    );
  },
);

test("keeps the item when the same server is reached at another address", async () => {
  const { result, store } = await setup([online]);
  await waitFor(() => expect(result.current.data).toEqual(online));
  const localApi = makeApi();
  localApi.update({ basePath: "http://192.0.2.10:8096" });
  localApi.mock.onAny().networkError();

  await act(async () => store.set(apiAtom, localApi));

  expect(result.current.data).toEqual(online);
});

test("omitted and false offline flags share the online cache", async () => {
  const { result, rerender, api } = await setup([online]);
  await waitFor(() => expect(result.current.data).toEqual(online));
  await rerender({ offline: false });
  expect(result.current.data).toEqual(online);
  expect(api.mock.history.get).toHaveLength(1);
});

test("item-prefix updates still reach online and downloaded results", async () => {
  const { result, rerender, client } = await setup([online]);
  await waitFor(() => expect(result.current.data).toEqual(online));
  await rerender({ offline: true });
  await waitFor(() => expect(result.current.data).toEqual(downloaded));

  await act(async () => {
    client.setQueriesData<BaseItemDto>(
      { queryKey: ["item", "item-1"] },
      (item) => (item ? { ...item, Name: "Updated movie" } : item),
    );
  });

  await waitFor(() => expect(result.current.data?.Name).toBe("Updated movie"));
  await rerender({ offline: false });
  expect(result.current.data?.Name).toBe("Updated movie");
});

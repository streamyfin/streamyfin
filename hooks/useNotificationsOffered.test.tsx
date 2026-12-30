import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import type React from "react";
import {
  type MyNotifications,
  myNotificationsKey,
} from "@/utils/notificationPreferences";
import { useNotificationsOffered } from "./useNotificationsOffered";

const mockGet = jest.fn();

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({
      basePath: "https://jellyfin.example.com",
      pluginGet: (...args: unknown[]) => mockGet(...args),
    }),
    userAtom: atom({ Id: "alice" }),
  };
});

const mine: MyNotifications = {
  pause: null,
  events: [],
  libraries: [],
  follow: { favorites: true, started: true },
  mutedShows: [],
};
const key = myNotificationsKey("https://jellyfin.example.com", "alice");

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

/** One visit to Settings, left once the row is known. */
const visit = async (offered: boolean) => {
  const view = await renderHook(() => useNotificationsOffered(), { wrapper });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await waitFor(() => expect(view.result.current).toBe(offered));
  await act(async () => view.unmount());
};

describe("whether the server offers the Notifications screen", () => {
  beforeEach(() => {
    mockGet.mockReset();
    client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY, retryDelay: 0 },
      },
    });
  });
  afterEach(() => client.clear());

  // #2277: every visit read all the choices, or got a 404 from an older plugin.
  it.each([
    ["a plugin with the route", () => Promise.resolve({ data: mine }), true],
    [
      "a plugin without it",
      () => Promise.reject({ response: { status: 404 } }),
      false,
    ],
  ])("is asked once over two visits, of %s", async (_case, answer, offered) => {
    mockGet.mockImplementation(answer);

    await visit(offered);
    await visit(offered);

    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("is asked again after a server that did not answer", async () => {
    mockGet.mockRejectedValue({ response: { status: 503 } });
    await visit(false);

    mockGet.mockResolvedValue({ data: mine });
    await visit(true);
  });

  it("hands the choices it read to the screen, over none it already has", async () => {
    mockGet.mockResolvedValue({ data: mine });
    await visit(true);
    expect(client.getQueryData(key)).toEqual(mine);

    client.clear();
    const changed = { ...mine, pause: { until: null } };
    client.setQueryData(key, changed);
    await visit(true);
    expect(client.getQueryData(key)).toEqual(changed);
  });
});

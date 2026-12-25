import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import type React from "react";
import { useQueryFilterOptions } from "./useQueryFilterOptions";

const mockGetQueryFiltersLegacy = jest.fn();

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ accessToken: "token" }),
    userAtom: atom({ Id: "user" }),
  };
});
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getFilterApi: () => ({
    getQueryFiltersLegacy: (...args: unknown[]) =>
      mockGetQueryFiltersLegacy(...args),
  }),
}));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    {children}
  </QueryClientProvider>
);

// The server sends them in no particular order.
test("lists genres and tags in the app's language order, from one request", async () => {
  mockGetQueryFiltersLegacy.mockResolvedValue({
    data: {
      Genres: ["Zorro", "Drama", "Action"],
      Tags: ["west", "Anime"],
      Years: [2021, 1999],
    },
  });

  const { result } = await renderHook(() => useQueryFilterOptions("library"), {
    wrapper,
  });

  await waitFor(() => expect(result.current.genres).not.toEqual([]));
  expect(result.current.genres).toEqual(["Action", "Drama", "Zorro"]);
  expect(result.current.tags).toEqual(["Anime", "west"]);
  // Years keep the server's order.
  expect(result.current.years).toEqual(["2021", "1999"]);
  expect(mockGetQueryFiltersLegacy).toHaveBeenCalledTimes(1);
});

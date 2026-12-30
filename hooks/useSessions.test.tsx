import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import type React from "react";
import { useSessions } from "./useSessions";

const mockGetSessions = jest.fn();

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ accessToken: "token" }),
    userAtom: atom({ Id: "admin", Policy: { IsAdministrator: true } }),
  };
});
jest.mock("@jellyfin/sdk/lib/utils/api/session-api", () => ({
  getSessionApi: () => ({
    getSessions: (...args: unknown[]) => mockGetSessions(...args),
  }),
}));

const playing = (name: string) => ({
  Id: name,
  NowPlayingItem: { Name: name },
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    {children}
  </QueryClientProvider>
);

// They were ordered Z to A.
test("lists what is playing from A to Z, idle sessions left out", async () => {
  mockGetSessions.mockResolvedValue({
    data: [
      playing("Zorro"),
      { Id: "idle" },
      playing("Avatar"),
      playing("Matrix"),
    ],
  });

  // No polling: an interval would keep the spec running.
  const { result } = await renderHook(
    () => useSessions({ refetchInterval: 0, activeWithinSeconds: 360 }),
    { wrapper },
  );

  await waitFor(() => expect(result.current.sessions).toBeDefined());
  expect(result.current.sessions?.map((s) => s.Id)).toEqual([
    "Avatar",
    "Matrix",
    "Zorro",
  ]);
});

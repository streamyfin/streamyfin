import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { retryFailed } from "@/utils/query/retryFailed";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
    },
  });
});

/** A request of the page, answered or not, and refreshed since or not. */
const request = async (
  name: string,
  { answered = true, refreshFails = false, enabled = true } = {},
) => {
  const server = { up: answered, asked: 0 };
  const observer = new QueryObserver(queryClient, {
    queryKey: ["page", name],
    queryFn: async () => {
      server.asked += 1;
      if (!server.up) throw new Error("down");
      return name;
    },
    enabled,
  });
  observer.subscribe(() => {});
  await flush();
  if (refreshFails) {
    server.up = false;
    await observer.refetch();
  }
  server.asked = 0;
  return server;
};

test("asks again for what failed, with or without an older answer", async () => {
  const loaded = await request("loaded");
  const missing = await request("never answered", { answered: false });
  // Such as the count behind a library's tab: 0 from before keeps it hidden.
  const outdated = await request("refresh failed", { refreshFails: true });
  const waiting = await request("waits for another", { enabled: false });

  retryFailed(queryClient, [["page"]]);
  await flush();

  expect(
    [loaded, missing, outdated, waiting].map(({ asked }) => asked),
  ).toEqual([0, 1, 1, 0]);
});

test("leaves the requests of other pages alone", async () => {
  const other = await request("never answered", { answered: false });

  retryFailed(queryClient, [["another page"]]);
  await flush();

  expect(other.asked).toBe(0);
});

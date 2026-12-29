import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render } from "@testing-library/react-native";
import { type ReactNode, useEffect } from "react";
import { useRefetchStaleOnReturn } from "./useRefetchStaleOnReturn";

const STALE_MS = 60_000;

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const setup = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const request = jest.fn(async (id: string) => id);
  const Row = ({ visible, id }: { visible: boolean; id: string }) => {
    const queryKey = ["row", id];
    useQuery({ queryKey, queryFn: () => request(id), staleTime: STALE_MS });
    useRefetchStaleOnReturn(visible, queryKey);
    return null;
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  return { client, request, Row, wrapper, wait };
};

test("asks only for the query on screen, not one it showed before", async () => {
  const { request, Row, wrapper, wait } = setup();
  const view = await render(<Row visible id='a' />, { wrapper });
  await view.rerender(<Row visible id='b' />);
  await wait(STALE_MS + 1);
  await view.rerender(<Row visible={false} id='b' />);
  request.mockClear();

  await view.rerender(<Row visible id='b' />);
  await wait(1);

  expect(request.mock.calls).toEqual([["b"]]);
});

test("joins a request still in flight instead of sending another", async () => {
  const { request, Row, wrapper, wait } = setup();
  request.mockReturnValue(new Promise(() => {}));
  const view = await render(<Row visible={false} id='a' />, { wrapper });

  await view.rerender(<Row visible id='a' />);
  await wait(1);

  expect(request).toHaveBeenCalledTimes(1);
});

// A navigator emits its focus event from an effect of its own, after those of
// its screens, and Home invalidates its queries on it.
test("sends one request when the focus event invalidates the same query", async () => {
  const { client, request, Row, wrapper, wait } = setup();
  const Navigator = ({ focused }: { focused: boolean }) => {
    useEffect(() => {
      if (focused) void client.invalidateQueries({ queryKey: ["row"] });
    }, [focused]);
    return <Row visible={focused} id='a' />;
  };
  const view = await render(<Navigator focused={false} />, { wrapper });
  await wait(STALE_MS + 1);
  request.mockClear();

  await view.rerender(<Navigator focused />);
  await wait(1);

  expect(request).toHaveBeenCalledTimes(1);
});

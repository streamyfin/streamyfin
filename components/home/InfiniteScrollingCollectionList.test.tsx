import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { InfiniteScrollingCollectionList } from "./InfiniteScrollingCollectionList";

jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

// CardRow is not under test here; render title, loading state, and item names
// so specs exercise the real query lifecycle and onLoaded tracking.
jest.mock("@/components/cards/CardRow", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    CardRow: ({
      title,
      loading,
      items = [],
    }: {
      title?: string;
      loading?: boolean;
      items?: BaseItemDto[];
    }) => (
      <View>
        {title ? <Text>{title}</Text> : null}
        {loading ? <Text>loading</Text> : null}
        {items.map((item) => (
          <Text key={item.Id}>{item.Name}</Text>
        ))}
      </View>
    ),
  };
});

const makeItem = (id: string, name: string): BaseItemDto => ({
  Id: id,
  Name: name,
  Type: "Movie",
});

const createClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

const flushQueryUpdates = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const renderWithClient = async (client: QueryClient, ui: ReactNode) => {
  const result = await render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return {
    ...result,
    rerenderWithClient: (nextUi: ReactNode) =>
      result.rerender(
        <QueryClientProvider client={client}>{nextUi}</QueryClientProvider>,
      ),
  };
};

describe("InfiniteScrollingCollectionList", () => {
  it("calls onLoaded once after an initial fetch and does not loop on unstable callback identity", async () => {
    const client = createClient();
    const onLoaded = jest.fn();
    const queryFn = jest.fn(async () => [makeItem("m1", "Movie One")]);

    const { rerenderWithClient } = await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "resumeItems"]}
        queryFn={queryFn}
        onLoaded={() => onLoaded()}
      />,
    );

    await screen.findByText("Movie One");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));

    // Re-render with a fresh inline callback identity (as Home does on state updates)
    await rerenderWithClient(
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "resumeItems"]}
        queryFn={queryFn}
        onLoaded={() => onLoaded()}
      />,
    );
    await flushQueryUpdates();

    expect(onLoaded).toHaveBeenCalledTimes(1);
  });

  it("calls onLoaded once on initial mount when query data is already cached", async () => {
    const client = createClient();
    client.setQueryData(["home", "cached"], {
      pages: [[makeItem("c1", "Cached Movie")]],
      pageParams: [0],
    });
    const onLoaded = jest.fn();
    const queryFn = jest.fn(async () => [makeItem("c1", "Cached Movie")]);

    await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Cached Row'
        queryKey={["home", "cached"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Cached Movie");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(queryFn).not.toHaveBeenCalled();
  });

  // Regression: changing queryKey on a mounted instance (e.g. defaultSections ->
  // customSections) previously left hasCalledOnLoaded=true so onLoaded never
  // fired for the new query.
  it("fires onLoaded again when queryKey changes to an uncached query", async () => {
    const client = createClient();
    const onLoaded = jest.fn();
    let resolveSecondFetch!: (items: BaseItemDto[]) => void;
    const secondFetch = new Promise<BaseItemDto[]>((resolve) => {
      resolveSecondFetch = resolve;
    });

    const queryFn = jest.fn(async ({ queryKey }) => {
      if (queryKey[1] === "default") {
        return [makeItem("d1", "Default Item")];
      }
      return secondFetch;
    });

    const { rerenderWithClient } = await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Section'
        queryKey={["home", "default"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Default Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));

    await rerenderWithClient(
      <InfiniteScrollingCollectionList
        title='Section'
        queryKey={["home", "custom", "0"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    // Should not fire while the new query is still fetching
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSecondFetch([makeItem("c1", "Custom Item")]);
    });

    await screen.findByText("Custom Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(2));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(2);
  });

  it("fires onLoaded again when queryKey changes to an already-cached query", async () => {
    const client = createClient();
    client.setQueryData(["home", "custom", "cached"], {
      pages: [[makeItem("c2", "Cached Custom Item")]],
      pageParams: [0],
    });
    const onLoaded = jest.fn();
    const queryFn = jest.fn(async () => [makeItem("d1", "Default Item")]);

    const { rerenderWithClient } = await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Section'
        queryKey={["home", "default"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Default Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));

    await rerenderWithClient(
      <InfiniteScrollingCollectionList
        title='Section'
        queryKey={["home", "custom", "cached"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Cached Custom Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(2));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(2);
  });

  // Regression: pull-to-refresh invalidates queries while isSuccess stays true
  // (stale cached data remains). Previously onLoaded never fired after refetch.
  it("fires onLoaded again after invalidateQueries completes a refetch without looping", async () => {
    const client = createClient();
    const onLoaded = jest.fn();
    let resolveRefetch!: (items: BaseItemDto[]) => void;
    let callCount = 0;

    const queryFn = jest.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return [makeItem("m1", "Initial Item")];
      }
      return new Promise<BaseItemDto[]>((resolve) => {
        resolveRefetch = resolve;
      });
    });

    await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "resumeItems"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Initial Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));

    // Trigger query invalidation (as pull-to-refresh does)
    let invalidatePromise!: Promise<void>;
    await act(async () => {
      invalidatePromise = client.invalidateQueries({ queryKey: ["home"] });
    });

    // Must not fire while the refetch is still in flight
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRefetch([makeItem("m2", "Refreshed Item")]);
      await invalidatePromise;
    });

    await screen.findByText("Refreshed Item");
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(2));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(2);
  });
});

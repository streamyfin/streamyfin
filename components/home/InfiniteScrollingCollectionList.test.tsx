import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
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
      onEndReached,
    }: {
      title?: string;
      loading?: boolean;
      items?: BaseItemDto[];
      onEndReached?: () => void;
    }) => (
      <View>
        {title ? <Text>{title}</Text> : null}
        {loading ? <Text>loading</Text> : null}
        {items.map((item) => (
          <Text key={item.Id}>{item.Name}</Text>
        ))}
        <Text onPress={onEndReached}>scroll to the end</Text>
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

/** The app comes back after more than the minute its data counts as fresh. */
const returnToApp = async () => {
  const away = Date.now() + 61_000;
  const now = jest.spyOn(Date, "now").mockImplementation(() => away);
  await act(async () => focusManager.onFocus());
  now.mockRestore();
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

  // Regression: mounting with stale cached data starts a background refetch that
  // suppresses the initial onLoaded call; if that refetch fails, TanStack Query
  // keeps data defined with status="error" (isSuccess=false, isRefetchError=true),
  // which previously left onLoaded uncalled and priority-2 sections gated.
  it("calls onLoaded once settled when stale cached data is present and the background refetch fails", async () => {
    const client = createClient();
    client.setQueryData(
      ["home", "stale"],
      {
        pages: [[makeItem("s1", "Stale Cached Movie")]],
        pageParams: [0],
      },
      { updatedAt: Date.now() - 120_000 },
    );

    const onLoaded = jest.fn();
    let rejectRefetch!: (error: Error) => void;
    const queryFn = jest.fn(
      () =>
        new Promise<BaseItemDto[]>((_, reject) => {
          rejectRefetch = reject;
        }),
    );

    await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "stale"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await screen.findByText("Stale Cached Movie");
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await flushQueryUpdates();
    // Suppressed while background refetch is in flight
    expect(onLoaded).not.toHaveBeenCalled();

    await act(async () => {
      rejectRefetch(new Error("Network error"));
    });

    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Stale Cached Movie")).toBeTruthy();
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(1);
  });

  it("fires onLoaded again when invalidateQueries refetches fail repeatedly with cached data", async () => {
    const client = createClient();
    const onLoaded = jest.fn();
    let callCount = 0;

    const queryFn = jest.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return [makeItem("m1", "Initial Item")];
      }
      throw new Error(`Refetch failure ${callCount}`);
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

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["home", "resumeItems"] });
    });

    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(2));

    // A second rejected refetch while data is still cached also notifies once settled
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["home", "resumeItems"] });
    });

    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(3));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(3);
  });

  // The socket is closed while the app is in the background, so nothing tells
  // the row what was watched on another device meanwhile.
  it("shows what changed while the app was in the background", async () => {
    const queryFn = jest
      .fn()
      .mockResolvedValueOnce([makeItem("m1", "Movie One")])
      .mockResolvedValue([makeItem("m2", "Movie Two")]);

    await renderWithClient(
      createClient(),
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "resumeItems"]}
        queryFn={queryFn}
      />,
    );
    await screen.findByText("Movie One");

    await returnToApp();

    await screen.findByText("Movie Two");
    expect(screen.queryByText("Movie One")).toBeNull();
  });

  describe("scrolled to its end during the refresh on return", () => {
    const refresh = {
      answer: (_items: BaseItemDto[]) => {},
      fail: (_error: Error) => {},
    };
    const openAndScroll = async () => {
      const queryFn = jest
        .fn()
        .mockResolvedValueOnce([makeItem("m1", "Movie One")])
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              refresh.answer = resolve;
              refresh.fail = reject;
            }),
        )
        .mockResolvedValue([makeItem("m3", "Movie Three")]);
      const view = await renderWithClient(
        createClient(),
        <InfiniteScrollingCollectionList
          title='Continue Watching'
          queryKey={["home", "resumeItems"]}
          queryFn={queryFn}
          pageSize={1}
        />,
      );
      await screen.findByText("Movie One");
      await returnToApp();
      await flushQueryUpdates();
      await act(async () =>
        fireEvent.press(screen.getByText("scroll to the end")),
      );
      const pages = () =>
        queryFn.mock.calls.map(([{ pageParam }]) => pageParam);
      return { ...view, pages };
    };

    it("loads the next page after it, not instead of it", async () => {
      const { pages } = await openAndScroll();
      await act(async () => refresh.answer([makeItem("m2", "Movie Two")]));

      await screen.findByText("Movie Three");
      expect(screen.getByText("Movie Two")).toBeTruthy();
      expect(screen.queryByText("Movie One")).toBeNull();
      expect(pages()).toEqual([0, 0, 1]);
    });

    it("loads the next page after one that failed too", async () => {
      const { pages } = await openAndScroll();
      await act(async () => refresh.fail(new Error("Network Error")));

      await screen.findByText("Movie Three");
      expect(screen.getByText("Movie One")).toBeTruthy();
      expect(pages()).toEqual([0, 0, 1]);
    });

    it("loads nothing more once it is gone", async () => {
      const { pages, unmount } = await openAndScroll();
      await unmount();
      await act(async () => refresh.answer([makeItem("m2", "Movie Two")]));
      await flushQueryUpdates();

      expect(pages()).toEqual([0, 0]);
    });
  });

  it("asks for nothing on return while offline", async () => {
    const queryFn = jest.fn().mockResolvedValue([makeItem("m1", "Movie One")]);
    const client = createClient();
    // As in the app: a first attempt is made offline too.
    client.setDefaultOptions({
      queries: {
        ...client.getDefaultOptions().queries,
        networkMode: "offlineFirst",
      },
    });
    await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Continue Watching'
        queryKey={["home", "resumeItems"]}
        queryFn={queryFn}
      />,
    );
    await screen.findByText("Movie One");

    onlineManager.setOnline(false);
    await returnToApp();
    onlineManager.setOnline(true);

    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  // A failed section still counts as loaded: onLoaded fires once the query
  // settles so Home's priority gating cannot deadlock on a broken section.
  it("calls onLoaded once settled when an initial uncached fetch fails", async () => {
    const client = createClient();
    const onLoaded = jest.fn();
    const queryFn = jest.fn(async () => {
      throw new Error("Initial load failed");
    });

    await renderWithClient(
      client,
      <InfiniteScrollingCollectionList
        title='Broken Section'
        queryKey={["home", "uncached-error"]}
        queryFn={queryFn}
        onLoaded={onLoaded}
      />,
    );

    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("loading")).toBeNull());
    await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1));
    await flushQueryUpdates();
    expect(onLoaded).toHaveBeenCalledTimes(1);
  });
});

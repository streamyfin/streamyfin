import { act, renderHook } from "@testing-library/react-native";
import { useSeerrAutoRequest } from "./useSeerrAutoRequest";

type Props = {
  enabled: boolean;
  isFocused: boolean;
  isFetchedAfterMount: boolean;
  isFetching: boolean;
  isError: boolean;
  offersRequest: boolean;
  onOpen?: jest.Mock;
};

const fresh: Props = {
  enabled: true,
  isFocused: true,
  isFetchedAfterMount: true,
  isFetching: false,
  isError: false,
  offersRequest: true,
};

let mockOnOpen: jest.Mock;
let mockRefetch: jest.Mock;
/** Promises the hook is still waiting on, oldest first, with their releases. */
let pendingRefetches: Array<{
  resolve: () => void;
  reject: (error: unknown) => void;
}>;

const renderAutoRequest = (props: Props) => {
  mockRefetch.mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        pendingRefetches.push({ resolve: () => resolve(), reject });
      }),
  );
  return renderHook(
    (p: Props) =>
      useSeerrAutoRequest({
        ...p,
        refetch: mockRefetch,
        onOpen: p.onOpen ?? mockOnOpen,
      }),
    { initialProps: props },
  );
};

/** Flushes the microtask a resolved refetch settles its awaiting flag with. */
const flush = () => act(async () => {});

beforeEach(() => {
  mockOnOpen = jest.fn();
  mockRefetch = jest.fn();
  pendingRefetches = [];
});

describe("useSeerrAutoRequest", () => {
  test("a cold load opens once, and later blur/focus cycles neither re-open nor refetch", async () => {
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFetchedAfterMount: false,
      isFetching: true,
    });
    expect(mockOnOpen).not.toHaveBeenCalled();

    // The details land: the picker opens once.
    await rerender({ ...fresh });
    expect(mockOnOpen).toHaveBeenCalledTimes(1);

    // Settled, the page is the person's own: a cast tap and back neither
    // re-opens the picker nor refetches behind their back.
    await rerender({ ...fresh, isFocused: false });
    await rerender({ ...fresh, isFocused: true });
    await flush();

    expect(mockOnOpen).toHaveBeenCalledTimes(1);
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  test("cached stale details wait for the fresh fetch to land", async () => {
    // The cache answers before the network does: nothing opens on it.
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFetchedAfterMount: false,
      isFetching: false,
    });
    expect(mockOnOpen).not.toHaveBeenCalled();

    await rerender({ ...fresh, isFetchedAfterMount: false, isFetching: true });
    expect(mockOnOpen).not.toHaveBeenCalled();

    await rerender({ ...fresh });
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("a series with nothing to request settles without opening and never refetches again", async () => {
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFetching: true,
      isFetchedAfterMount: false,
      offersRequest: false,
    });

    await rerender({ ...fresh, offersRequest: false });
    expect(mockOnOpen).not.toHaveBeenCalled();

    await rerender({ ...fresh, offersRequest: false, isFocused: false });
    await rerender({ ...fresh, offersRequest: false, isFocused: true });
    await flush();

    expect(mockRefetch).not.toHaveBeenCalled();
    expect(mockOnOpen).not.toHaveBeenCalled();
  });

  test("a failed fetch does not open and stays retryable on focus regain", async () => {
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isError: true,
    });
    expect(mockOnOpen).not.toHaveBeenCalled();

    // The error must not settle the page: after a blur, coming back refetches.
    await rerender({ ...fresh, isError: true, isFocused: false });
    await rerender({ ...fresh, isError: true, isFocused: true });
    await flush();
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(mockOnOpen).not.toHaveBeenCalled();

    // The retry answers: the details arrive fresh and the picker opens.
    await rerender({ ...fresh, isError: true });
    pendingRefetches.shift()?.resolve();
    await rerender({ ...fresh });
    await flush();
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("a movie or a plain page never opens and never refetches on focus regain", async () => {
    const { rerender } = await renderAutoRequest({ ...fresh, enabled: false });
    expect(mockOnOpen).not.toHaveBeenCalled();

    await rerender({ ...fresh, enabled: false, isFocused: false });
    await rerender({ ...fresh, enabled: false, isFocused: true });
    await flush();

    expect(mockRefetch).not.toHaveBeenCalled();
    expect(mockOnOpen).not.toHaveBeenCalled();
  });

  test("an unfocused arrival defers the picker to the focus refetch", async () => {
    // Details land while a cast page sits on top: nothing opens there.
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFocused: false,
    });
    expect(mockOnOpen).not.toHaveBeenCalled();

    // Back on the page, the details are asked again even though the cache
    // already holds some, and the picker waits for that answer — even one
    // that resolves within the same tick.
    await rerender({ ...fresh, isFocused: true });
    await flush();
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(mockOnOpen).not.toHaveBeenCalled();

    pendingRefetches.shift()?.resolve();
    await flush();
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("a blur mid-refetch discards the stale answer and refetches on the next focus", async () => {
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFocused: false,
    });
    await rerender({ ...fresh, isFocused: true });
    await flush();
    expect(mockRefetch).toHaveBeenCalledTimes(1);

    // Under a pushed screen before the answer lands: that answer is the
    // past, and settling on it would open the picker over the wrong page.
    await rerender({ ...fresh, isFocused: false });
    pendingRefetches.shift()?.resolve();
    await flush();
    expect(mockOnOpen).not.toHaveBeenCalled();

    // Back again: a fresh refetch, and only its answer opens the picker.
    await rerender({ ...fresh, isFocused: true });
    await flush();
    expect(mockRefetch).toHaveBeenCalledTimes(2);
    expect(mockOnOpen).not.toHaveBeenCalled();

    pendingRefetches.shift()?.resolve();
    await flush();
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  // Dismissing the season sheet without submitting rerenders the page with a
  // fresh `request` closure; the open must stay settled, or the sheet would
  // come straight back.
  test("a new onOpen identity after settling does not open again", async () => {
    const { rerender } = await renderAutoRequest({
      ...fresh,
      isFetchedAfterMount: false,
      isFetching: true,
    });
    await rerender({ ...fresh });
    expect(mockOnOpen).toHaveBeenCalledTimes(1);

    const replacementOnOpen = jest.fn();
    await rerender({ ...fresh, onOpen: replacementOnOpen });
    await flush();

    expect(replacementOnOpen).not.toHaveBeenCalled();
    expect(mockOnOpen).toHaveBeenCalledTimes(1);
  });

  test("a rejecting focus refetch escapes nothing, does not open, and stays retryable", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { rerender } = await renderAutoRequest({
        ...fresh,
        isFocused: false,
      });
      await rerender({ ...fresh, isFocused: true });
      await flush();
      expect(mockRefetch).toHaveBeenCalledTimes(1);

      // The query reports the failure through isError; the rejection itself
      // must not escape as an unhandled rejection.
      await rerender({ ...fresh, isFocused: true, isError: true });
      pendingRefetches.shift()?.reject(new Error("503"));
      await flush();
      await flush();

      expect(unhandled).toEqual([]);
      expect(mockOnOpen).not.toHaveBeenCalled();

      // Not settled: the next focus regain asks again, and that answer opens.
      await rerender({ ...fresh, isFocused: false, isError: true });
      await rerender({ ...fresh, isFocused: true, isError: true });
      await flush();
      expect(mockRefetch).toHaveBeenCalledTimes(2);

      await rerender({ ...fresh });
      pendingRefetches.shift()?.resolve();
      await flush();
      expect(mockOnOpen).toHaveBeenCalledTimes(1);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });
});

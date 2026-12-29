import { useEffect, useRef, useState } from "react";

type SeerrAutoRequestParams = {
  /** Only a series opened with `autoRequest` ever opens on its own. */
  enabled: boolean;
  /** Whether this screen is visible. The sheet must never open under a pushed screen. */
  isFocused: boolean;
  isFetchedAfterMount: boolean;
  isFetching: boolean;
  /** A failed fetch leaves the cached details in place; they prove nothing. */
  isError: boolean;
  /** Whether the fetched details still have seasons left to request. */
  offersRequest: boolean;
  refetch: () => unknown;
  onOpen: () => void;
};

/**
 * "Request more" from a library series means the request itself, not the
 * page: open the season picker the Request button opens, once per arrival,
 * on details fetched since the page became visible.
 *
 * The cache can hold details that predate Seerr's latest state and the picker
 * keeps the snapshot it opens with, so opening on stale data would strand it
 * on a series that cannot be requested. Freshness is read from the query's
 * own flags rather than timestamps: `isFetchedAfterMount` for the first
 * load, and an explicit `refetch()` when the page was remounted or refocused
 * behind a pushed screen. The hook settles once per mount — either by
 * opening the picker or by learning there is nothing to request — because
 * after that the person is on the page itself, where the Request button is
 * theirs to press. A settled page never refetches behind their back.
 */
export const useSeerrAutoRequest = ({
  enabled,
  isFocused,
  isFetchedAfterMount,
  isFetching,
  isError,
  offersRequest,
  refetch,
  onOpen,
}: SeerrAutoRequestParams) => {
  const settledRef = useRef(false);
  const wasUnfocusedRef = useRef(false);
  // A resolution can land after the state it answers is gone: the page
  // blurred or unmounted mid-refetch. The generation counts those endings,
  // and a stale refetch's finally finds itself outdated and leaves
  // awaitingFocusRefetch for the fresh one.
  const refetchGenerationRef = useRef(0);
  const [awaitingFocusRefetch, setAwaitingFocusRefetch] = useState(false);
  // The state above retriggers the evaluation; the gate itself is this ref.
  // On the commit focus returns, the evaluation effect runs in the same flush
  // as the focus effect, before the state could reach it — only a ref the
  // focus effect sets synchronously can hold it off there.
  const awaitingRefetchRef = useRef(false);

  // An unmounted page must never settle the awaiting flag again.
  useEffect(
    () => () => {
      refetchGenerationRef.current += 1;
    },
    [],
  );

  // The page stays mounted under a pushed screen, so a cast tap plus a slow
  // refetch would open the picker over the person page. On focus regain the
  // details are refetched and the picker may only open on what that fetch
  // brings back.
  useEffect(() => {
    if (!isFocused) {
      if (!settledRef.current) wasUnfocusedRef.current = true;
      refetchGenerationRef.current += 1;
      awaitingRefetchRef.current = false;
      setAwaitingFocusRefetch(false);
      return;
    }
    if (wasUnfocusedRef.current && enabled && !settledRef.current) {
      wasUnfocusedRef.current = false;
      const generation = ++refetchGenerationRef.current;
      awaitingRefetchRef.current = true;
      setAwaitingFocusRefetch(true);
      void Promise.resolve(refetch())
        // The query already surfaces the failure through isError; an
        // unhandled rejection here would re-report it as a stackless crash.
        .catch(() => {})
        .finally(() => {
          if (refetchGenerationRef.current === generation) {
            awaitingRefetchRef.current = false;
            setAwaitingFocusRefetch(false);
          }
        });
    }
  }, [enabled, isFocused, refetch]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(awaitingFocusRefetch): awaitingFocusRefetch wakes the effect, the ref is what holds it back
  useEffect(() => {
    if (
      settledRef.current ||
      !enabled ||
      !isFocused ||
      awaitingRefetchRef.current ||
      !isFetchedAfterMount ||
      isFetching ||
      isError
    )
      return;
    settledRef.current = true;
    // Settling is not opening: with nothing left to request the page is done
    // asking, and a later focus cycle neither refetches nor opens.
    if (offersRequest) onOpen();
  }, [
    enabled,
    isFocused,
    awaitingFocusRefetch,
    isFetchedAfterMount,
    isFetching,
    isError,
    offersRequest,
    onOpen,
  ]);
};
